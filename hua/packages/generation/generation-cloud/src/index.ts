/** 云端媒体网关 caller（`TaskCaller`）定义、内存态假网关与 Cordis 插件入口（CLD-CLIENT §2、§3.5、§8）。 */

import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import {
  createFakeCloudAccess,
  readCloudHttpError,
  type AccountBinding,
  type CloudMediaInputRequestBody,
  type CloudMediaTaskRequestBody,
  type CloudOperation,
} from '@hua/account'
import { FakeConnectionsService, HUA_CLOUD_CONNECTION_FORMAT } from '@hua/connections'
import {
  CloudAmountSchema,
  CloudPositiveAmountSchema,
  GatewayErrorCodeSchema,
  GatewayMediaTaskStatusSchema,
  type GatewayErrorCode,
  type GatewayMediaTaskStatus,
} from '@hua/contracts'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import type { TaskCaller } from '@hua/gen-tasks'
import { submittedParams, type CloudMediaInputPreparer, type ConnectionRoute, type PreparedCloudMediaInput } from '@hua/generation'
import { createFakeCloudGenerationRouteResolver } from '@hua/generation-route'
import { isUuidV7, UUID_V7_PATTERN, uuidv7 } from '@hua/ids'
import {
  assertNotCancelled,
  ProviderCallerError,
  type HttpTransport,
  type ProviderCallContext,
  type ProviderOutput,
  type ProviderPoll,
  type ProviderStart,
  type ProviderTask,
} from '@hua/provider-callers'
import { z } from 'zod'
import { createCloudQuoter } from './quote.ts'

export { createCloudQuoter, type CloudQuoterOptions } from './quote.ts'

/** 云端网关媒体 caller 注册使用的格式标识。 */
export const HUA_CLOUD_GENERATION_FORMAT = HUA_CLOUD_CONNECTION_FORMAT

const DEFAULT_CANCEL_POLL_INTERVAL_MS = 250

export type { CloudMediaInputPreparer, PreparedCloudMediaInput } from '@hua/generation'

/** `CloudGatewayMediaCaller` 构造配置。 */
export interface CloudGatewayMediaCallerOptions {
  /** Clock used to reject expired upload tickets before streaming any bytes. */
  readonly now?: () => number
  readonly prepareInput?: CloudMediaInputPreparer
  readonly cancelPollIntervalMs?: number
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
  /** 已按任务与槽位持久化的输入 ID 钩子（对应 `gen_tasks` v6 的 `cloud_inputs_json`）。 */
  readonly onInputsPrepared?: (submissionToken: string, inputIds: readonly string[]) => void
}

const wireMediaInputSchema = z.object({
  input_id: z.string().regex(UUID_V7_PATTERN),
  put_url: z.url({ protocol: /^https$/ }),
  expires_at: z.iso.datetime(),
})

const wireMediaOutputSchema = z.object({
  mime: z.string().min(1),
  bytes: CloudPositiveAmountSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  expires_at: z.iso.datetime(),
  download_url: z.url({ protocol: /^https$/ }).optional(),
})

const wireMediaBillingSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('held'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: z.null(),
    usage: z.null(),
  }),
  z.object({
    state: z.literal('settled'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: CloudAmountSchema,
    usage: z.union([
      z.object({ images: CloudAmountSchema }),
      z.object({ milliseconds: CloudAmountSchema }),
    ]),
  }),
  z.object({
    state: z.literal('released'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: z.literal('0'),
    usage: z.null(),
  }),
])

const wireMediaTaskSchema = z.object({
  id: z.string().regex(UUID_V7_PATTERN),
  client_task_id: z.string().regex(UUID_V7_PATTERN),
  kind: z.enum(['image', 'video']),
  model: z.string().min(1),
  status: GatewayMediaTaskStatusSchema,
  billing: wireMediaBillingSchema,
  error_code: GatewayErrorCodeSchema.optional(),
  outputs: z.array(wireMediaOutputSchema),
})

type WireMediaTask = z.infer<typeof wireMediaTaskSchema>

async function uploadInput(
  context: ProviderCallContext, origin: string,
  task: Pick<CloudMediaInputRequestBody, 'client_task_id' | 'kind' | 'model'>,
  { slot, mime, bytes, sha256, body }: PreparedCloudMediaInput, now: () => number,
): Promise<string> {
  const signal = context.signal
  try {
    assertNotCancelled(signal)
    const response = await context.transport.request(`${origin}/v1/media/inputs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...task, slot, mime, bytes, sha256 }),
      ...(signal && { signal }),
    })
    if (!response.ok) await throwGatewayCallerError(response)
    const ticket = wireMediaInputSchema.parse(await response.json())
    assertNotCancelled(signal)
    if (Date.parse(ticket.expires_at) <= now()) {
      throw new ProviderCallerError('Cloud media upload expired', 'HUA_GEN_PROVIDER_FAILED')
    }
    const init: RequestInit & { duplex?: 'half' } = {
      method: 'PUT', headers: { 'Content-Type': mime, 'Content-Length': bytes }, redirect: 'error',
      ...(body instanceof Uint8Array ? { body: new Blob([Uint8Array.from(body)]) } : { body, duplex: 'half' }),
      ...(signal && { signal }),
    }
    const uploaded = await context.transport.request(ticket.put_url, init)
    if (!uploaded.ok) {
      throw new ProviderCallerError('Cloud media input upload failed', 'HUA_GEN_PROVIDER_FAILED', { statusCode: uploaded.status })
    }
    return ticket.input_id
  } finally {
    // 预签名失败或路由在 PUT 前失效时，释放尚未接管的原件文件流。
    if (!(body instanceof Uint8Array) && !body.locked) await body.cancel()
  }
}

function checkSnapshot(snapshot: WireMediaTask, task: ProviderTask, token: string): void {
  if (snapshot.client_task_id !== token || snapshot.kind !== inferMediaTaskKind(task) || snapshot.model !== task.model) {
    throw new ProviderCallerError('Unmatched cloud media receipt', 'HUA_GEN_PROVIDER_RETRYABLE', {
      providerCode: 'HUA_GW_OUTCOME_UNKNOWN',
    })
  }
}

function inferMediaTaskKind(task: ProviderTask): 'image' | 'video' {
  const modelKey = String(task.model)
  if (modelKey.startsWith('video/')) return 'video'
  if (modelKey.startsWith('image/')) return 'image'
  throw new ProviderCallerError('Hua Cloud media gateway supports image and video models only', 'HUA_GEN_UNSUPPORTED')
}

function resolveGatewayBaseUrl(context: ProviderCallContext): string {
  if (context.source !== 'cloud' || !context.baseUrl) {
    throw new ProviderCallerError('Cloud media caller requires a pinned cloud route', 'HUA_GEN_CONNECTION_MISSING')
  }
  let url: URL
  try {
    url = new URL(context.baseUrl)
  } catch (error) {
    throw new ProviderCallerError('Invalid cloud gateway baseUrl', 'HUA_GEN_INVALID_CONFIG', { cause: error })
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.search || url.hash) {
    throw new ProviderCallerError('Invalid cloud gateway baseUrl', 'HUA_GEN_INVALID_CONFIG')
  }
  return url.origin
}

function mapGatewayCodeToCallerCode(code: string, status: number, retryable: boolean) {
  if (code === 'HUA_GW_UPSTREAM_REJECTED') return 'HUA_GEN_CONTENT_REJECTED' as const
  if (code === 'HUA_GW_INVALID_REQUEST' || code === 'HUA_GW_INPUT_TOO_LARGE') return 'HUA_GEN_INVALID_CONFIG' as const
  if (code === 'HUA_GW_AUTH_REQUIRED') return 'HUA_GEN_CONNECTION_MISSING' as const
  if (retryable || status === 429 || status === 503 || code === 'HUA_GW_RATE_LIMITED'
    || code === 'HUA_GW_ADMISSION_UNAVAILABLE' || code === 'HUA_GW_NO_CHANNEL' || code === 'HUA_GW_OUTCOME_UNKNOWN') {
    return 'HUA_GEN_PROVIDER_RETRYABLE' as const
  }
  return 'HUA_GEN_PROVIDER_FAILED' as const
}

async function throwGatewayCallerError(response: Response): Promise<never> {
  const err = await readCloudHttpError(response, { gateway: true })
  throw new ProviderCallerError(
    err.code,
    mapGatewayCodeToCallerCode(err.code, err.status, err.retryable),
    {
      statusCode: err.status,
      providerCode: err.code,
      ...(err.retryAfterMs === undefined ? {} : { retryAfterMs: err.retryAfterMs }),
    },
  )
}

function mapOutputs(outputs: WireMediaTask['outputs']): readonly ProviderOutput[] {
  return outputs.map((output, index): ProviderOutput => ({
    slot: index === 0 ? 'default' : `output_${index}`,
    mimeType: output.mime,
    bytes: Number(output.bytes),
    sha256: output.sha256,
    expiresAt: Date.parse(output.expires_at),
    ...(output.download_url === undefined ? {} : { url: output.download_url }),
  }))
}

function mapUsage(billing: WireMediaTask['billing']): Readonly<Record<string, number>> | undefined {
  if (billing.state !== 'settled') return undefined
  const charged = Number(billing.charged_amount)
  if ('images' in billing.usage) {
    return { images: Number(billing.usage.images), actualAmount: charged }
  }
  return { durationSeconds: Number(billing.usage.milliseconds) / 1000, actualAmount: charged }
}

function mapSnapshotToStart(snapshot: WireMediaTask): ProviderStart {
  const usage = mapUsage(snapshot.billing)
  if (snapshot.status === 'succeeded') {
    return {
      status: 'succeeded',
      providerTaskId: snapshot.id,
      outputs: mapOutputs(snapshot.outputs),
      ...(usage === undefined ? {} : { usage }),
    }
  }
  if (snapshot.status === 'cancelled') {
    return {
      status: 'cancelled',
      providerTaskId: snapshot.id,
    }
  }
  if (snapshot.status === 'failed') {
    return {
      status: 'failed',
      providerTaskId: snapshot.id,
      ...(snapshot.error_code === undefined ? {} : { errorCode: snapshot.error_code }),
    }
  }
  return {
    status: 'running',
    providerTaskId: snapshot.id,
    reconciling: snapshot.status === 'reconciling',
  }
}

function mapSnapshotToPoll(snapshot: WireMediaTask): ProviderPoll {
  const usage = mapUsage(snapshot.billing)
  if (snapshot.status === 'succeeded') {
    return {
      status: 'succeeded',
      providerTaskId: snapshot.id,
      outputs: mapOutputs(snapshot.outputs),
      ...(usage === undefined ? {} : { usage }),
    }
  }
  if (snapshot.status === 'cancelled') {
    return {
      status: 'cancelled',
      providerTaskId: snapshot.id,
    }
  }
  if (snapshot.status === 'failed') {
    return {
      status: 'failed',
      providerTaskId: snapshot.id,
      ...(snapshot.error_code === undefined ? {} : { errorCode: snapshot.error_code }),
    }
  }
  return {
    status: 'running',
    providerTaskId: snapshot.id,
    reconciling: snapshot.status === 'reconciling',
  }
}

/** 等待指定毫秒；取消时抛出 `signal.reason`，而不是定时器自己的 `AbortError`。 */
async function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, signal === undefined ? {} : { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  }
}

/**
 * 仅支持 Hua AI 网关协议的媒体生成 caller（实现 `start`、`queryByToken`、`poll`、`cancel`）。
 */
export class CloudGatewayMediaCaller implements TaskCaller {
  readonly format = HUA_CLOUD_GENERATION_FORMAT
  readonly key = '*' as const
  private readonly now: () => number
  private readonly prepareInput: CloudGatewayMediaCallerOptions['prepareInput']
  private readonly cancelPollIntervalMs: number
  private readonly onBillingChanged: CloudGatewayMediaCallerOptions['onBillingChanged']
  private readonly onInputsPrepared: CloudGatewayMediaCallerOptions['onInputsPrepared']

  constructor(options: CloudGatewayMediaCallerOptions = {}) {
    this.now = options.now ?? Date.now
    this.prepareInput = options.prepareInput
    this.cancelPollIntervalMs = Math.max(1, options.cancelPollIntervalMs ?? DEFAULT_CANCEL_POLL_INTERVAL_MS)
    this.onBillingChanged = options.onBillingChanged
    this.onInputsPrepared = options.onInputsPrepared
  }

  async start(task: ProviderTask, context: ProviderCallContext & Pick<ConnectionRoute, 'cloudInputs'>): Promise<ProviderStart> {
    assertNotCancelled(context.signal)
    const origin = resolveGatewayBaseUrl(context)
    const submissionToken = context.submissionToken
    if (!submissionToken || !isUuidV7(submissionToken)) {
      throw new ProviderCallerError('Cloud media start requires a UUIDv7 submissionToken', 'HUA_GEN_INVALID_CONFIG')
    }
    const kind = inferMediaTaskKind(task)
    const model = String(task.model)

    const inputs = context.cloudInputs
    const inputIds: string[] = []
    if (inputs && 'inputIds' in inputs) {
      if (inputs.inputIds.length !== task.media.length || !inputs.inputIds.every(id => isUuidV7(id))) {
        throw new ProviderCallerError('Invalid stored cloud inputs', 'HUA_GEN_INVALID_CONFIG')
      }
      inputIds.push(...inputs.inputIds)
    } else if (task.media.length) {
      const prepare = inputs?.prepareInput ?? this.prepareInput
      if (!prepare) {
        throw new ProviderCallerError('Cloud media inputs require a local media input preparer', 'HUA_GEN_INVALID_CONFIG')
      }
      for (const [index, item] of task.media.entries()) {
        assertNotCancelled(context.signal)
        const local = await prepare(item, index, context.signal)
        inputIds.push(await uploadInput(context, origin, { client_task_id: submissionToken, kind, model }, local, this.now))
      }
      assertNotCancelled(context.signal)
      const persist = inputs?.onInputsPrepared ?? this.onInputsPrepared
      persist?.(submissionToken, inputIds)
    }

    // 有些模型把本地素材 ID 放在顶层配置。网关只接受上传后的 ID。
    const { inputIds: _localIds, __cloudInputIds: _legacyIds, ...cleanParams } = submittedParams(task.config)
    assertNotCancelled(context.signal)
    const submitRes = await context.transport.request(`${origin}/v1/media/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': submissionToken,
      },
      body: JSON.stringify({
        client_task_id: submissionToken,
        kind,
        model,
        params: cleanParams,
        inputs: inputIds,
      }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    if (!submitRes.ok) await throwGatewayCallerError(submitRes)
    const snapshot = wireMediaTaskSchema.parse(await submitRes.json())
    checkSnapshot(snapshot, task, submissionToken)
    this.notifyBilling(snapshot)
    return mapSnapshotToStart(snapshot)
  }

  async queryByToken(task: ProviderTask, context: ProviderCallContext & { readonly submissionToken: string }): Promise<ProviderStart | undefined> {
    assertNotCancelled(context.signal)
    const origin = resolveGatewayBaseUrl(context)
    if (!isUuidV7(context.submissionToken)) {
      throw new ProviderCallerError('Cloud media queryByToken requires a UUIDv7 submissionToken', 'HUA_GEN_INVALID_CONFIG')
    }
    const response = await context.transport.request(
      `${origin}/v1/media/tasks/by-key/${encodeURIComponent(context.submissionToken)}`,
      {
        method: 'GET',
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
    )
    if (response.status === 404) return undefined
    if (!response.ok) await throwGatewayCallerError(response)
    const snapshot = wireMediaTaskSchema.parse(await response.json())
    checkSnapshot(snapshot, task, context.submissionToken)
    this.notifyBilling(snapshot)
    return mapSnapshotToStart(snapshot)
  }

  async poll(_task: ProviderTask, context: ProviderCallContext): Promise<ProviderPoll> {
    assertNotCancelled(context.signal)
    const origin = resolveGatewayBaseUrl(context)
    if (!context.providerTaskId || !isUuidV7(context.providerTaskId)) {
      throw new ProviderCallerError('Cloud media poll requires a UUIDv7 providerTaskId', 'HUA_GEN_INVALID_CONFIG')
    }
    const snapshot = await this.fetchSnapshot(origin, context.providerTaskId, context)
    this.notifyBilling(snapshot)
    return mapSnapshotToPoll(snapshot)
  }

  async cancel(_task: ProviderTask, context: ProviderCallContext): Promise<void> {
    assertNotCancelled(context.signal)
    const origin = resolveGatewayBaseUrl(context)
    const providerTaskId = context.providerTaskId
    if (!providerTaskId || !isUuidV7(providerTaskId)) {
      throw new ProviderCallerError('Cloud media cancel requires a UUIDv7 providerTaskId', 'HUA_GEN_INVALID_CONFIG')
    }
    const response = await context.transport.request(
      `${origin}/v1/media/tasks/${encodeURIComponent(providerTaskId)}/cancel`,
      {
        method: 'POST',
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
    )
    if (!response.ok) await throwGatewayCallerError(response)
    let snapshot = wireMediaTaskSchema.parse(await response.json())
    this.notifyBilling(snapshot)

    // 202 indicates cancellation is pending gateway confirmation; keep querying until terminal.
    while (snapshot.status !== 'cancelled') {
      if (snapshot.status === 'succeeded') {
        throw new ProviderCallerError('Media delivery completed before cancellation settled', 'HUA_GEN_PROVIDER_FAILED', {
          statusCode: 409,
          providerCode: 'HUA_GW_KEY_CONFLICT',
        })
      }
      if (snapshot.status === 'failed') {
        throw new ProviderCallerError(snapshot.error_code ?? 'HUA_GW_OUTCOME_UNKNOWN', 'HUA_GEN_PROVIDER_FAILED')
      }
      await waitAbortable(this.cancelPollIntervalMs, context.signal)
      snapshot = await this.fetchSnapshot(origin, providerTaskId, context)
      this.notifyBilling(snapshot)
    }
  }

  private async fetchSnapshot(origin: string, providerTaskId: string, context: ProviderCallContext): Promise<WireMediaTask> {
    const response = await context.transport.request(
      `${origin}/v1/media/tasks/${encodeURIComponent(providerTaskId)}`,
      {
        method: 'GET',
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
    )
    if (!response.ok) await throwGatewayCallerError(response)
    return wireMediaTaskSchema.parse(await response.json())
  }

  private notifyBilling(snapshot: WireMediaTask): void {
    this.onBillingChanged?.({
      operation: 'media',
      reference: snapshot.id,
      status: snapshot.billing.state,
    })
  }
}

interface StoredFakeMediaInput {
  readonly inputId: string
  readonly accountId: string
  readonly clientTaskId: string
  readonly kind: 'image' | 'video'
  readonly model: string
  readonly slot: string
  readonly mime: string
  readonly bytes: string
  readonly sha256: string
  readonly fingerprint: string
  readonly expiresAt: number
  uploaded: boolean
}

interface StoredFakeMediaTask {
  readonly accountId: string
  readonly fingerprint: string
  cancelRequested: boolean
  snapshot: WireMediaTask
}

function canonicalDigest(value: unknown): string {
  const normalized = JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
  })
  return createHash('sha256').update(normalized).digest('hex')
}

function gatewayFailureResponse(code: GatewayErrorCode, status: number, details?: Record<string, unknown>): Response {
  return Response.json({ code, message: code, retryable: status === 429 || status === 503, ...(details ? { details } : {}) }, { status })
}

/**
 * 内存态云端媒体生成网关 fake：对齐 `cloud/openapi/gateway.json` 的预签名上传、单次冻结、
 * 同键重放/异参 409、跨账号 404 按键查回、`202` 取消待确认与交付抢先语义。
 */
export class FakeCloudMediaGateway {
  readonly uploadOrigin = 'https://upload.hua.example.test'
  readonly downloadOrigin = 'https://download.hua.example.test'
  readonly freezes: { readonly accountId: string; readonly taskId: string; readonly clientTaskId: string }[] = []
  /** 若为 `true`，收到 `POST /media/tasks/:id/cancel` 时自动在下一轮查询前完成取消；设为 `false` 可手动测试 202 竞争。 */
  autoConfirmCancel = false
  nextSubmitError: { readonly code: GatewayErrorCode; readonly status: number } | null = null

  private readonly inputs = new Map<string, StoredFakeMediaInput>()
  private readonly tasks = new Map<string, StoredFakeMediaTask>()

  constructor(private readonly now: () => number = Date.now) {}

  /** 模拟对象存储预签名 `PUT` 上传并校验字节数与 SHA-256（且断言不携带认证头）。 */
  readonly uploadTransport: HttpTransport = {
    request: async (input, init) => {
      const req = new Request(input, init)
      if (req.headers.has('Authorization') || req.headers.has('Cookie')) {
        return new Response('Unexpected credentials on object-storage upload', { status: 400 })
      }
      const match = /^\/inputs\/([^/]+)$/.exec(new URL(req.url).pathname)
      const slot = match?.[1] ? this.inputs.get(match[1]) : undefined
      if (!slot || slot.expiresAt <= this.now()) {
        return new Response('Expired upload URL', { status: 410 })
      }
      const buffer = Buffer.from(await req.arrayBuffer())
      const actualSha = createHash('sha256').update(buffer).digest('hex')
      if (String(buffer.byteLength) !== slot.bytes || actualSha !== slot.sha256) {
        return new Response('Digest mismatch', { status: 400 })
      }
      slot.uploaded = true
      return new Response(null, { status: 200 })
    },
  }

  /** 处理通过 `CloudAccess.request` 发来的媒体网关操作。 */
  respond(binding: Pick<AccountBinding, 'accountId'>, operation: CloudOperation, signal: AbortSignal): Promise<Response> {
    return new Promise(resolve => { resolve(this.handle(binding, operation, signal)) })
  }

  private handle(binding: Pick<AccountBinding, 'accountId'>, operation: CloudOperation, signal: AbortSignal): Response {
    signal.throwIfAborted()
    const accountId = String(binding.accountId)
    switch (operation.name) {
      case 'prepareMediaInput':
        return this.handlePrepareInput(accountId, operation.body)
      case 'submitMediaTask':
        return this.handleSubmitTask(accountId, operation.idempotencyKey, operation.body)
      case 'getMediaTaskByKey': {
        const found = this.findByClientKey(accountId, operation.clientTaskId)
        return found ? this.serializeSnapshot(found, 200) : gatewayFailureResponse('HUA_GW_NOT_FOUND', 404)
      }
      case 'getMediaTask': {
        const found = this.tasks.get(operation.taskId)
        if (!found || found.accountId !== accountId) return gatewayFailureResponse('HUA_GW_NOT_FOUND', 404)
        return this.serializeSnapshot(found, 200)
      }
      case 'cancelMediaTask': {
        const found = this.tasks.get(operation.taskId)
        if (!found || found.accountId !== accountId) return gatewayFailureResponse('HUA_GW_NOT_FOUND', 404)
        if (found.snapshot.billing.state === 'held') {
          found.cancelRequested = true
          if (this.autoConfirmCancel) {
            this.settleCancelled(operation.taskId)
            return this.serializeSnapshot(found, 200)
          }
          return this.serializeSnapshot(found, 202)
        }
        return this.serializeSnapshot(found, 200)
      }
      default:
        return gatewayFailureResponse('HUA_GW_INVALID_REQUEST', 400)
    }
  }

  /** 将在途任务推进到特定中间状态（如 `reconciling` 或 `transferring`）。 */
  setInFlightStatus(taskId: string, status: Extract<GatewayMediaTaskStatus, 'held' | 'submitting' | 'running' | 'transferring' | 'reconciling'>): void {
    const entry = this.tasks.get(taskId)
    if (!entry) throw new Error(`Unknown fake media task ${taskId}`)
    entry.snapshot = { ...entry.snapshot, status }
  }

  /** 模拟网关确认取消并释放冻结额度。 */
  settleCancelled(taskId: string): void {
    const entry = this.tasks.get(taskId)
    if (!entry || entry.snapshot.billing.state !== 'held') throw new Error(`Expected active task ${taskId}`)
    entry.snapshot = {
      ...entry.snapshot,
      status: 'cancelled',
      billing: {
        ...entry.snapshot.billing,
        state: 'released',
        charged_amount: '0',
        usage: null,
      },
    }
  }

  /** 模拟网关生成失败并释放冻结额度。 */
  settleFailed(taskId: string, errorCode: GatewayErrorCode = 'HUA_GW_UPSTREAM_REJECTED'): void {
    const entry = this.tasks.get(taskId)
    if (!entry || entry.snapshot.billing.state !== 'held') throw new Error(`Expected active task ${taskId}`)
    entry.snapshot = {
      ...entry.snapshot,
      status: 'failed',
      error_code: errorCode,
      billing: {
        ...entry.snapshot.billing,
        state: 'released',
        charged_amount: '0',
        usage: null,
      },
    }
  }

  /** 模拟网关成功交付产物并按实结算额度（支持与 202 取消请求竞争）。 */
  settleSucceeded(
    taskId: string,
    output: { readonly mime?: string; readonly bytes?: number; readonly sha256?: string; readonly ttlMs?: number } = {},
  ): void {
    const entry = this.tasks.get(taskId)
    if (!entry || entry.snapshot.billing.state !== 'held') throw new Error(`Expected active task ${taskId}`)
    const isImage = entry.snapshot.kind === 'image'
    const expiresAt = new Date(this.now() + (output.ttlMs ?? 72 * 3_600_000)).toISOString()
    entry.snapshot = {
      ...entry.snapshot,
      status: 'succeeded',
      billing: {
        ...entry.snapshot.billing,
        state: 'settled',
        charged_amount: isImage ? '100' : '500',
        usage: isImage ? { images: '1' } : { milliseconds: '5000' },
      },
      outputs: [{
        mime: output.mime ?? (isImage ? 'image/png' : 'video/mp4'),
        bytes: String(output.bytes ?? 1024),
        sha256: output.sha256 ?? 'a'.repeat(64),
        expires_at: expiresAt,
      }],
    }
  }

  /** 读取一条网关任务是否已收到取消请求。 */
  isCancelRequested(taskId: string): boolean {
    return this.tasks.get(taskId)?.cancelRequested ?? false
  }

  private findByClientKey(accountId: string, clientTaskId: string): StoredFakeMediaTask | undefined {
    return [...this.tasks.values()].find(item =>
      item.accountId === accountId && item.snapshot.client_task_id === clientTaskId)
  }

  private serializeSnapshot(task: StoredFakeMediaTask, status: number): Response {
    const now = this.now()
    const outputs = task.snapshot.outputs.map((item, idx) => (
      Date.parse(item.expires_at) <= now
        ? item
        : { ...item, download_url: `${this.downloadOrigin}/${task.snapshot.id}/${idx}` }
    ))
    return Response.json({ ...task.snapshot, outputs }, { status })
  }

  private handlePrepareInput(accountId: string, body: CloudMediaInputRequestBody): Response {
    if (this.findByClientKey(accountId, body.client_task_id)) {
      return gatewayFailureResponse('HUA_GW_KEY_CONFLICT', 409)
    }
    const fingerprint = canonicalDigest(body)
    const existing = [...this.inputs.values()].find(item =>
      item.accountId === accountId && item.clientTaskId === body.client_task_id && item.slot === body.slot)
    if (existing && existing.fingerprint !== fingerprint) {
      return gatewayFailureResponse('HUA_GW_KEY_CONFLICT', 409)
    }
    const inputId = existing?.inputId ?? uuidv7(this.now())
    const expiresAt = this.now() + 60_000
    this.inputs.set(inputId, {
      inputId,
      accountId,
      clientTaskId: body.client_task_id,
      kind: body.kind,
      model: body.model,
      slot: body.slot,
      mime: body.mime,
      bytes: body.bytes,
      sha256: body.sha256,
      fingerprint,
      expiresAt,
      uploaded: existing?.uploaded ?? false,
    })
    return Response.json({
      input_id: inputId,
      put_url: `${this.uploadOrigin}/inputs/${inputId}`,
      expires_at: new Date(expiresAt).toISOString(),
    })
  }

  private handleSubmitTask(accountId: string, idempotencyKey: string, body: CloudMediaTaskRequestBody): Response {
    if (body.client_task_id !== idempotencyKey) {
      return gatewayFailureResponse('HUA_GW_INVALID_REQUEST', 400)
    }
    const fingerprint = canonicalDigest(body)
    const existing = this.findByClientKey(accountId, idempotencyKey)
    if (existing) {
      return existing.fingerprint === fingerprint
        ? this.serializeSnapshot(existing, 202)
        : gatewayFailureResponse('HUA_GW_KEY_CONFLICT', 409)
    }
    if (this.nextSubmitError) {
      const err = this.nextSubmitError
      this.nextSubmitError = null
      return gatewayFailureResponse(err.code, err.status)
    }
    for (const inputId of body.inputs) {
      const slot = this.inputs.get(inputId)
      if (!slot?.uploaded || slot.accountId !== accountId || slot.clientTaskId !== idempotencyKey
        || slot.kind !== body.kind || slot.model !== body.model) {
        return gatewayFailureResponse('HUA_GW_INVALID_REQUEST', 400)
      }
      if (slot.expiresAt <= this.now()) {
        return gatewayFailureResponse('HUA_GW_EXPIRED', 410)
      }
    }
    const taskId = uuidv7(this.now())
    const snapshot: WireMediaTask = {
      id: taskId,
      client_task_id: idempotencyKey,
      kind: body.kind,
      model: body.model,
      status: 'running',
      billing: {
        state: 'held',
        held_amount: body.kind === 'image' ? '100' : '500',
        price_version: '1',
        charged_amount: null,
        usage: null,
      },
      outputs: [],
    }
    const record: StoredFakeMediaTask = {
      accountId,
      fingerprint,
      cancelRequested: false,
      snapshot,
    }
    this.tasks.set(taskId, record)
    this.freezes.push({ accountId, taskId, clientTaskId: idempotencyKey })
    return this.serializeSnapshot(record, 202)
  }
}

/**
 * 创建一套自包含的内存态 `FakeCloudMediaGateway`、`CloudAccess`、只读连接池、受限路由解析器与 `CloudGatewayMediaCaller`。
 * @param options - 可选模型列表、输入准备器、取消轮询间隔与时钟。
 * @returns 可直接与 `FakeCloudTaskRecovery` 或 `GenTasksService` 联调的完整内存夹具。
 */
export function createFakeCloudMediaSetup(options: {
  readonly gatewayBaseUrl?: string
  readonly imageModels?: readonly string[]
  readonly videoModels?: readonly string[]
  readonly prepareInput?: CloudMediaInputPreparer
  readonly cancelPollIntervalMs?: number
  readonly now?: () => number
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
  readonly onInputsPrepared?: (submissionToken: string, inputIds: readonly string[]) => void
} = {}) {
  const gatewayBaseUrl = options.gatewayBaseUrl ?? 'https://gw.hua.example.test'
  const gateway = new FakeCloudMediaGateway(options.now)
  const holder: { account?: ReturnType<typeof createFakeCloudAccess> } = {}
  const account = createFakeCloudAccess(async (operation, signal) => {
    if (!holder.account) throw new Error('Cloud account fake not initialized')
    const binding = holder.account.current()
    if (!binding) return gatewayFailureResponse('HUA_GW_AUTH_REQUIRED', 401)
    return gateway.respond(binding, operation, signal)
  })
  holder.account = account

  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({
    kind: 'image',
    gatewayBaseUrl,
    models: options.imageModels ?? ['image/openai/gpt-image-1'],
  })
  connections.registerCloudConnection({
    kind: 'video',
    gatewayBaseUrl,
    models: options.videoModels ?? ['video/google/veo-2'],
  })
  connections.setSourceFor('image', 'cloud')
  connections.setSourceFor('video', 'cloud')

  const routeResolver = createFakeCloudGenerationRouteResolver({
    connections,
    account,
    trustedGatewayOrigin: gatewayBaseUrl,
    trustedUploadOrigins: [gateway.uploadOrigin],
    uploadTransport: gateway.uploadTransport,
  })

  const caller = new CloudGatewayMediaCaller({
    now: options.now ?? Date.now,
    cancelPollIntervalMs: options.cancelPollIntervalMs ?? 5,
    ...(options.prepareInput === undefined ? {} : { prepareInput: options.prepareInput }),
    ...(options.onBillingChanged === undefined ? {} : { onBillingChanged: options.onBillingChanged }),
    ...(options.onInputsPrepared === undefined ? {} : { onInputsPrepared: options.onInputsPrepared }),
  })

  return {
    gatewayBaseUrl,
    gateway,
    account,
    connections,
    routeResolver,
    caller,
  }
}

/** Cordis 插件名称。 */
export const name = 'hua-generation-cloud'
/** 依赖 `generation` 服务注册通配 caller。 */
export const inject = ['generation']

/**
 * 在 Host 注册 `hua-cloud/*` 媒体生成 caller。账号与权益服务可用时另注册云端询价。
 * @param ctx - Host 上下文。
 */
export function apply(ctx: Context): void {
  const caller = new CloudGatewayMediaCaller({
    onBillingChanged: event => { ctx.emit('hua/cloud/billing-changed', event) },
  })
  ctx.effect(
    () => ctx.generation.registerCaller(HUA_CLOUD_GENERATION_FORMAT, caller.key, caller),
    'hua-generation-cloud.caller',
  )
  ctx.inject(['huaAccount', 'entitlements'], (child) => {
    child.effect(
      () => child.generation.registerCloudQuoter(createCloudQuoter({
        account: child.huaAccount, entitlements: child.entitlements,
      })),
      'hua-generation-cloud.quoter',
    )
  })
}

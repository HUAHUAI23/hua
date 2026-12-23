/** Host `hua-cloud` LLM adapter definition, billing lookup and Cordis plugin entry (CLD-CLIENT §2、§3.4). */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  attributionHeaders,
  LlmAdapter,
  LlmError,
  resolveRetryPolicy,
  type AppIdentity,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type PreparedAdapterCall,
  type ProviderRequestId,
  type ResolvedRetryPolicy,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import {
  AccountError,
  createFakeCloudAccess,
  readCloudHttpError,
  type AccountBinding,
  type CloudAccess,
  type CloudChatRequestBody,
} from '@hua/account'
import { FakeConnectionsService, type ConnectionsService } from '@hua/connections'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { uuidv7 } from '@hua/ids'
import {
  createFakeCloudChatBundle,
  FakeCloudChatGateway,
  HUA_CLOUD_LLM_PROVIDER,
  parseCloudChatCallFromWire,
  parseCloudChatSse,
  serializeCloudChatMessages,
  type CloudChatCallSnapshot,
  type CloudLlmCatalogModel,
  type FakeChatStreamScenario,
} from './protocol.ts'

export {
  createFakeCloudChatBundle,
  FakeCloudChatGateway,
  HUA_CLOUD_LLM_PROVIDER,
  parseCloudChatCallFromWire,
  parseCloudChatSse,
  serializeCloudChatMessages,
  type CloudChatCallSnapshot,
  type CloudLlmCatalogModel,
  type FakeChatStreamScenario,
}

/** Hua Desktop 归因标识，不含上游底座品牌字样。 */
export const HUA_CLOUD_APP_IDENTITY: AppIdentity = Object.freeze({
  product: 'hua-desktop',
  version: '0.2.3-alpha.4',
  url: 'https://github.com/HUAHUAI23/hua',
})

/** 禁用会重新发起整轮付费对话调用的外层自动重试策略。 */
export const NO_PAID_CALL_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy({
  mode: 'normal',
  maxRetries: 0,
}, 'hua-llm-cloud.retry')

const DEFAULT_MAX_TOKENS = 4096

/** 记录在 Host 内存中的最近一次对话调用键，按账号隔离，供断流后按键查账。 */
export interface TrackedCloudChatCall {
  readonly idempotencyKey: string
  readonly model: string
  readonly callId?: string
}

/** `CloudLlmAdapter` 所需的 Host 依赖。 */
export interface CloudLlmAdapterOptions {
  readonly account: CloudAccess
  readonly connections: Pick<ConnectionsService, 'sourceFor' | 'select'>
  readonly listCatalogModels?: () => readonly CloudLlmCatalogModel[]
  readonly createIdempotencyKey?: () => string
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
  readonly appIdentity?: AppIdentity
}

function toLlmError(error: unknown, callId?: string): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof AccountError) {
    return LlmError.fromFailure({
      code: error.code,
      message: error.code,
    }, { cause: error })
  }
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'HUA_GW_OUTCOME_UNKNOWN'
  const status = error instanceof Error && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined
  return LlmError.fromFailure({
    code,
    message: code,
    ...(status === undefined ? {} : { status }),
    ...(callId === undefined ? {} : { requestId: brandString<ProviderRequestId>(callId) }),
  }, { cause: error })
}

/**
 * Hua 云端 LLM Adapter：固定 `hua-cloud` 路由，每次请求生成新的 UUIDv7 幂等键，
 * 并在中断或错误帧后通过原键免费查询账务状态，绝不重放正文。
 */
export class CloudLlmAdapter extends LlmAdapter {
  private readonly account: CloudAccess
  private readonly connections: Pick<ConnectionsService, 'sourceFor' | 'select'>
  private readonly readCatalog: () => readonly CloudLlmCatalogModel[]
  private readonly createKey: () => string
  private readonly onBillingChanged: CloudLlmAdapterOptions['onBillingChanged']
  private readonly appIdentity: AppIdentity
  private trackedOwner: string | null = null
  private readonly trackedByKey = new Map<string, TrackedCloudChatCall>()
  private lastIdempotencyKey: string | null = null

  constructor(options: CloudLlmAdapterOptions) {
    super()
    this.account = options.account
    this.connections = options.connections
    this.readCatalog = options.listCatalogModels ?? (() => [])
    this.createKey = options.createIdempotencyKey ?? (() => uuidv7())
    this.onBillingChanged = options.onBillingChanged
    this.appIdentity = options.appIdentity ?? HUA_CLOUD_APP_IDENTITY
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Hua Cloud' }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return NO_PAID_CALL_RETRY_POLICY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    if (provider !== HUA_CLOUD_LLM_PROVIDER) return Promise.resolve([])
    return Promise.resolve(this.readCatalog().map((entry): LlmModelInfo => ({
      provider: HUA_CLOUD_LLM_PROVIDER,
      id: entry.id,
      name: entry.name,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      inputModalities: entry.supportsImages ? ['text', 'image'] : ['text'],
    })))
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    signal?.throwIfAborted()
    const found = this.readCatalog().find(entry => entry.id === model)
    return Promise.resolve({
      provider,
      id: model,
      name: found?.name ?? model,
      ...(found?.description === undefined ? {} : { description: found.description }),
      inputModalities: found?.supportsImages ? ['text', 'image'] : ['text'],
      ...(found?.contextWindow === undefined ? {} : { context: { contextWindow: found.contextWindow } }),
      defaultMaxTokens: found?.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    })
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    signal?.throwIfAborted()
    if (provider !== HUA_CLOUD_LLM_PROVIDER || this.connections.sourceFor('llm') !== 'cloud') {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const selection = this.connections.select({ kind: 'llm', model, source: 'cloud' })
    const binding = this.requireOnlineBinding()
    const resolved = await this.resolveModel(provider, model, signal)
    return {
      model: resolved,
      stream: options => this.streamPinned(options, binding, selection.models),
    }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.provider !== HUA_CLOUD_LLM_PROVIDER || this.connections.sourceFor('llm') !== 'cloud') {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const selection = this.connections.select({ kind: 'llm', model: options.model, source: 'cloud' })
    const binding = this.requireOnlineBinding()
    return this.streamPinned(options, binding, selection.models)
  }

  /** 读取当前登录账号最近一次发起的对话幂等键（账号切换后自动清空）。 */
  latestCallKey(): string | null {
    this.syncTrackedAccount(this.account.current())
    return this.lastIdempotencyKey
  }

  /** 读取当前登录账号指定幂等键的内存跟踪元数据。 */
  trackedCall(idempotencyKey: string): TrackedCloudChatCall | undefined {
    this.syncTrackedAccount(this.account.current())
    return this.trackedByKey.get(idempotencyKey)
  }

  /**
   * 按原调用幂等键免费查询 `GET /v1/chat/calls/:key`，核对未收到首帧或中途断流的账务状态。
   * @param idempotencyKey - 发起 `stream` 时生成的 UUIDv7 键。
   * @param signal - 取消信号。
   * @returns 脱敏调用账务快照。
   */
  async inspectCall(idempotencyKey: string, signal: AbortSignal): Promise<CloudChatCallSnapshot> {
    signal.throwIfAborted()
    const binding = this.requireOnlineBinding()
    const response = await this.account.request(binding, { name: 'getChatCall', idempotencyKey }, signal)
    if (!response.ok) {
      throw await readCloudHttpError(response, { gateway: true })
    }
    const snapshot = parseCloudChatCallFromWire(await response.json())
    this.onBillingChanged?.({
      operation: 'chat',
      reference: snapshot.id,
      status: snapshot.billing.state,
    })
    return snapshot
  }

  private requireOnlineBinding(): AccountBinding {
    const binding = this.account.current()
    if (!binding) {
      throw LlmError.fromFailure({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN', message: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    }
    this.syncTrackedAccount(binding)
    return binding
  }

  private syncTrackedAccount(binding: AccountBinding | null): void {
    const owner = binding ? `${binding.environment}|${String(binding.accountId)}` : null
    if (owner !== this.trackedOwner) {
      this.trackedOwner = owner
      this.trackedByKey.clear()
      this.lastIdempotencyKey = null
    }
  }

  private async *streamPinned(
    options: GenerateOptions,
    pinnedBinding: AccountBinding,
    allowedModels: readonly string[],
  ): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    if (this.account.current() !== pinnedBinding) {
      throw LlmError.fromFailure({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN', message: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    }
    if (this.connections.sourceFor('llm') !== 'cloud' || !allowedModels.includes(options.model)) {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const idempotencyKey = this.createKey()
    this.syncTrackedAccount(pinnedBinding)
    this.lastIdempotencyKey = idempotencyKey
    this.trackedByKey.set(idempotencyKey, { idempotencyKey, model: options.model })

    const body: CloudChatRequestBody = {
      model: options.model,
      messages: serializeCloudChatMessages(options.system, options.messages),
      stream: true,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.tools === undefined || options.tools.length === 0
        ? {}
        : {
            tools: options.tools.map(tool => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
          }),
    }

    let response: Response
    try {
      response = await this.account.request(
        pinnedBinding,
        {
          name: 'streamChat',
          idempotencyKey,
          attributionHeaders: attributionHeaders(this.appIdentity),
          body,
        },
        options.signal ?? new AbortController().signal,
      )
    } catch (error) {
      options.signal?.throwIfAborted()
      throw toLlmError(error)
    }

    const callId = response.headers.get('X-Hua-Call-Id') ?? undefined
    if (callId !== undefined) {
      this.trackedByKey.set(idempotencyKey, { idempotencyKey, model: options.model, callId })
    }
    if (!response.ok) {
      const cloudErr = await readCloudHttpError(response, { gateway: true })
      throw toLlmError(cloudErr, cloudErr.details?.id ?? callId)
    }
    if (!response.body) {
      throw toLlmError(new Error('Missing SSE stream body'), callId)
    }

    try {
      yield* parseCloudChatSse(response.body, callId, options.signal)
      this.onBillingChanged?.({
        operation: 'chat',
        reference: callId ?? idempotencyKey,
        status: 'settled',
      })
    } catch (error) {
      options.signal?.throwIfAborted()
      throw toLlmError(error, callId)
    }
  }
}

/** 构造一套自包含的内存态 `CloudLlmAdapter`、账号会话、连接池与假网关，供契约测试与 mock 模式复用。 */
export function createFakeCloudLlmSetup(options: {
  readonly models?: readonly CloudLlmCatalogModel[]
  readonly gatewayBaseUrl?: string
  readonly now?: () => number
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
} = {}) {
  const models: readonly CloudLlmCatalogModel[] = options.models ?? [
    { id: 'hua-chat-v1', name: 'Hua Chat v1', contextWindow: 128_000, defaultMaxTokens: 4096 },
  ]
  const gatewayBaseUrl = options.gatewayBaseUrl ?? 'https://gw.hua.example.test'
  const bundle = createFakeCloudChatBundle(options.now)
  const holder: { account?: ReturnType<typeof createFakeCloudAccess> } = {}
  const account = createFakeCloudAccess((operation, signal) => {
    if (!holder.account) throw new Error('Account fake not initialized')
    return bundle.respondFor(holder.account)(operation, signal)
  })
  holder.account = account
  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({
    kind: 'llm',
    gatewayBaseUrl,
    models: models.map(item => item.id),
  })
  connections.setSourceFor('llm', 'cloud')
  const adapter = new CloudLlmAdapter({
    account,
    connections,
    listCatalogModels: () => models,
    ...(options.onBillingChanged === undefined ? {} : { onBillingChanged: options.onBillingChanged }),
  })
  return {
    account,
    connections,
    gateway: bundle.gateway,
    adapter,
  }
}

/** Cordis 插件名称。 */
export const name = 'hua-llm-cloud'
/** 依赖 `llm`、`huaAccount` 与 `connections` 服务。 */
export const inject = ['llm', 'huaAccount', 'connections']

/**
 * 在 Host 注册 `hua-cloud` 对话 adapter；mock 模式下自动使用内存 fake，禁止访问真实网关。
 * @param ctx - Host 上下文。
 */
export function apply(ctx: Context): void {
  const adapter = process.env.HUA_MODEL_MODE === 'real'
    ? new CloudLlmAdapter({
        account: ctx.huaAccount,
        connections: ctx.connections,
        onBillingChanged: event => { ctx.emit('hua/cloud/billing-changed', event) },
      })
    : createFakeCloudLlmSetup({
        onBillingChanged: event => { ctx.emit('hua/cloud/billing-changed', event) },
      }).adapter
  ctx.effect(() => ctx.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], adapter), 'hua-llm-cloud.adapter')
}

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { deviceInfoSchema } from '../../api/src/auth/contracts.ts'
import { PricingError } from '../../api/src/pricing/quote.ts'
import { GatewayHttpError } from '../src/admission/errors.ts'
import { mediaSpec, type MediaBilling } from '../src/billing/limits.ts'
import type { GatewayKind, PriceSpec, Reservation, Usage } from '../src/contracts/cloud-api.ts'
import { errors, gatewaySchemas, uuid, type ChatCall, type ErrorCode, type MediaTask } from '../src/contracts/http.ts'
import { FakeCloudApi } from './fake-cloud-api.ts'

type Upload = z.infer<typeof gatewaySchemas.MediaInputRequest>
type Submission = z.infer<typeof gatewaySchemas.MediaTaskRequest>
type Input = Pick<Upload, 'kind' | 'model' | 'slot'> & {
  accountId: string; key: string; hash: string; verified: boolean; expires: number
}
type Task = {
  accountId: string; hash: string; holdId: string; snapshot: MediaTask; cancelRequested: boolean
}

function failure(code: ErrorCode, details?: object) {
  return Response.json({ code, message: code, retryable: false, details }, { status: errors[code] })
}

function digest(request: object) {
  const normalized = JSON.stringify(request, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  return createHash('sha256').update(normalized).digest('hex')
}

function held(reservation: Reservation) {
  return {
    state: 'held', held_amount: String(reservation.H), price_version: String(reservation.priceVersion),
    charged_amount: null, usage: null,
  } as const
}

/** In-memory HTTP peer. Reads never simulate provider progress or issue a new submission. */
export class FakeGateway {
  chatOutcome: 'succeeded' | 'interrupted' | 'reconciling' | 'upstreamError' = 'succeeded'
  /** Accepted values of the parameters that affect the price, for every media model. */
  spec: MediaBilling['spec'] = {}
  private readonly calls = new Map<string, { hash: string; snapshot: ChatCall }>()
  private readonly tasks = new Map<string, Task>()
  private readonly inputs = new Map<string, Input>()
  private writes = Promise.resolve()
  readonly submissions: string[] = []

  constructor(readonly api: FakeCloudApi, private readonly retryWindowMs: number) {}

  private fresh(key: string) {
    const issued = Number.parseInt(key.slice(0, 13).replace('-', ''), 16)
    return issued <= this.now && this.now - issued < this.retryWindowMs
  }

  private get now() { return this.api.now.getTime() }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return this.handle(request)
    // Serialize first admission and idempotent replays like the gateway's unique key constraint.
    const result = this.writes.then(() => this.handle(request))
    this.writes = result.then(() => {}, () => {})
    return result
  }

  private async handle(request: Request): Promise<Response> {
    const { headers, method } = request
    const token = /^Bearer (\S+)$/.exec(headers.get('Authorization') ?? '')?.[1]
    const device = headers.get('X-Hua-Device-Id')
    if (!token || !device || !uuid.safeParse(device).success) return failure('HUA_GW_AUTH_REQUIRED')
    const identity = await this.api.authenticate(token, device).catch(() => null)
    if (!identity) return failure('HUA_GW_AUTH_REQUIRED')
    if (!deviceInfoSchema.shape.platform.safeParse(headers.get('X-Client-Platform')).success ||
        !deviceInfoSchema.shape.client_version.safeParse(headers.get('X-Client-Version')).success) {
      return failure('HUA_GW_INVALID_REQUEST')
    }
    const { accountId } = identity
    const path = new URL(request.url).pathname
    const key = headers.get('Idempotency-Key')
    const body = method === 'POST' ? await request.json().catch(() => null) : null
    if (method === 'POST' && path === '/v1/chat/completions') {
      const chat = gatewaySchemas.ChatRequest.safeParse(body)
      if (!chat.success || !key || !uuid.safeParse(key).success) return failure('HUA_GW_INVALID_REQUEST')
      return this.stream(accountId, key, chat.data)
    }
    const call = /^\/v1\/chat\/calls\/([^/]+)$/.exec(path)
    if (method === 'GET' && call) {
      if (!uuid.safeParse(call[1]).success) return failure('HUA_GW_INVALID_REQUEST')
      const entry = this.calls.get(accountId + '/' + call[1])
      return entry ? Response.json(entry.snapshot) : failure('HUA_GW_NOT_FOUND')
    }
    if (method === 'POST' && path === '/v1/media/inputs') {
      const upload = gatewaySchemas.MediaInputRequest.safeParse(body)
      if (!upload.success) return failure('HUA_GW_INVALID_REQUEST')
      return this.prepare(accountId, upload.data)
    }
    if (method === 'POST' && path === '/v1/media/tasks') {
      const task = gatewaySchemas.MediaTaskRequest.safeParse(body)
      if (!task.success || task.data.client_task_id !== key) return failure('HUA_GW_INVALID_REQUEST')
      return this.submit(accountId, task.data)
    }
    const lookup = method === 'GET' && /^\/v1\/media\/tasks\/by-key\/([^/]+)$/.exec(path)
    const cancel = method === 'POST' && /^\/v1\/media\/tasks\/([^/]+)\/cancel$/.exec(path)
    const poll = method === 'GET' && /^\/v1\/media\/tasks\/([^/]+)$/.exec(path)
    const match = lookup || cancel || poll
    if (!match) return failure('HUA_GW_NOT_FOUND')
    const id = uuid.safeParse(match[1])
    if (!id.success) return failure('HUA_GW_INVALID_REQUEST')
    const task = lookup ? this.byKey(accountId, id.data) : this.tasks.get(id.data)
    if (!task || task.accountId !== accountId) return failure('HUA_GW_NOT_FOUND')
    if (cancel && task.snapshot.billing.state === 'held') {
      task.cancelRequested = true
      return this.read(task, 202)
    }
    return this.read(task)
  }

  private async stream(accountId: string, key: string, request: z.infer<typeof gatewaySchemas.ChatRequest>) {
    const index = accountId + '/' + key
    const hash = digest(request)
    const previous = this.calls.get(index)
    if (previous) {
      if (previous.hash !== hash) return failure('HUA_GW_KEY_CONFLICT')
      const { id, status } = previous.snapshot
      return failure('HUA_GW_STREAM_NOT_REPLAYABLE', { id, status })
    }
    if (!this.fresh(key)) return failure('HUA_GW_INVALID_REQUEST')
    const id = Bun.randomUUIDv7('hex', this.now)
    const limits = { input_tokens: 3n, output_tokens: BigInt(request.max_tokens) }
    const hold = await this.reserve(accountId, id, 'llm', request.model, limits)
    if (hold instanceof Response) return hold
    this.submissions.push(id)
    const outcome = this.chatOutcome
    const status = outcome === 'upstreamError' ? 'reconciling' : outcome
    const snapshot: ChatCall = { id, status, billing: held(hold) }
    this.calls.set(index, { hash, snapshot })
    if (status === 'reconciling') {
      snapshot.error_code = 'HUA_GW_OUTCOME_UNKNOWN'
    } else {
      const usage = { input_tokens: 3n, cached_tokens: 1n, output_tokens: 1n }
      const result = await this.api.transact(tx => this.api.settle(tx, hold.holdId, usage, 'fake'))
      snapshot.billing = { ...snapshot.billing, state: 'settled', charged_amount: String(result.C),
        usage: { input_tokens: '3', cached_tokens: '1', output_tokens: '1' } }
    }
    const base = { id, object: 'chat.completion.chunk', created: Math.floor(this.now / 1000), model: request.model } as const
    const frames: z.infer<typeof gatewaySchemas.ChatEvent>[] = [
      { ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: '[redacted]' }, finish_reason: null }] },
    ]
    if (status === 'succeeded') {
      frames.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      frames.push({ ...base, choices: [],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })
    } else if (outcome === 'upstreamError') {
      frames.push({ code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: false, call_id: id })
    }
    const events = frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n')
    if (status === 'succeeded') events.push('data: [DONE]\n\n')
    return new Response(events.join(''), { headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': id } })
  }

  private byKey(accountId: string, key: string) {
    return [...this.tasks.values()].find(task => task.accountId === accountId && task.snapshot.client_task_id === key)
  }

  private read(task: Task, status = 200) {
    const outputs = task.snapshot.outputs.map(output => Date.parse(output.expires_at) <= this.now
      ? output : { ...output, download_url: 'https://download.invalid/' + task.snapshot.id })
    return Response.json({ ...task.snapshot, outputs }, { status })
  }

  private async prepare(accountId: string, upload: Upload) {
    const { client_task_id: key, slot, kind, model } = upload
    if (!await this.api.authorize(accountId, kind, model).catch(() => null)) return failure('HUA_GW_NOT_ENTITLED')
    const existing = [...this.inputs].find(([, entry]) =>
      entry.accountId === accountId && entry.key === key && entry.slot === slot)
    const hash = digest(upload)
    if (this.byKey(accountId, key) || (existing && existing[1].hash !== hash)) return failure('HUA_GW_KEY_CONFLICT')
    const id = existing?.[0] ?? Bun.randomUUIDv7('hex', this.now)
    const expires = this.now + 60_000
    this.inputs.set(id, { accountId, key, slot, kind, model, hash, expires, verified: existing?.[1].verified ?? false })
    return Response.json({ input_id: id, put_url: 'https://upload.invalid/' + id, expires_at: new Date(expires).toISOString() })
  }

  /** Simulate object-store verification of an upload without a real PUT. */
  verifyInput(id: string) {
    const input = this.inputs.get(id)
    if (!input || input.expires <= this.now) throw new Error('Missing or expired input')
    input.verified = true
  }

  private async reserve(accountId: string, id: string, kind: GatewayKind, model: string, limits: Usage, spec?: PriceSpec) {
    const access = await this.api.authorize(accountId, kind, model).catch(() => null)
    if (!access) return failure('HUA_GW_NOT_ENTITLED')
    const ref = { kind: kind === 'llm' ? 'llm' : 'media', id } as const
    try {
      return await this.api.transact(tx => this.api.reserve(tx, accountId, ref, access.entitlementVersion,
        { taskKind: kind, model, provider: 'fake', ...(spec && { spec }) }, limits))
    } catch (error) {
      if (error instanceof Error && error.message === 'Insufficient credits') return failure('HUA_GW_INSUFFICIENT_CREDITS')
      if (error instanceof PricingError && error.code === 'HUA_PRICING_MISSING') return failure('HUA_GW_PRICE_UNAVAILABLE')
      throw error
    }
  }

  private async submit(accountId: string, request: Submission) {
    const { client_task_id, kind, model } = request
    const hash = digest(request)
    const previous = this.byKey(accountId, client_task_id)
    if (previous) return previous.hash === hash ? this.read(previous, 202) : failure('HUA_GW_KEY_CONFLICT')
    if (!this.fresh(client_task_id)) return failure('HUA_GW_INVALID_REQUEST')
    for (const id of request.inputs) {
      const input = this.inputs.get(id)
      if (!input?.verified || input.accountId !== accountId || input.key !== client_task_id ||
          input.kind !== kind || input.model !== model) return failure('HUA_GW_INVALID_REQUEST')
      if (input.expires <= this.now) return failure('HUA_GW_EXPIRED')
    }
    const id = Bun.randomUUIDv7('hex', this.now)
    const limits = kind === 'image' ? { images: 1n } : { milliseconds: 5000n }
    let spec: PriceSpec | undefined
    try {
      spec = mediaSpec(request, this)
    } catch (error) {
      if (error instanceof GatewayHttpError) return failure(error.code)
      throw error
    }
    const hold = await this.reserve(accountId, id, kind, model, limits, spec)
    if (hold instanceof Response) return hold
    const snapshot: MediaTask = { id, client_task_id, kind, model, status: 'running', billing: held(hold), outputs: [] }
    this.tasks.set(id, { accountId, hash, holdId: hold.holdId, snapshot, cancelRequested: false })
    this.submissions.push(id)
    return Response.json(snapshot, { status: 202 })
  }

  /** Simulate the provider delivering one image or a five-second clip, or confirming cancellation. */
  async finish(id: string, outcome: 'succeeded' | 'cancelled') {
    const task = this.tasks.get(id)
    if (!task || task.snapshot.billing.state !== 'held') throw new Error('Expected an active task')
    const { snapshot, holdId } = task
    if (outcome === 'cancelled') {
      if (!task.cancelRequested) throw new Error('Missing cancellation request')
      await this.api.transact(tx => this.api.release(tx, holdId, 'cancelled_unbilled'))
      snapshot.billing = { ...snapshot.billing, state: 'released', charged_amount: '0', usage: null }
    } else {
      const image = snapshot.kind === 'image'
      const usage = image ? { images: 1n } : { milliseconds: 5000n }
      const result = await this.api.transact(tx => this.api.settle(tx, holdId, usage, 'fake'))
      snapshot.billing = { ...snapshot.billing, state: 'settled', charged_amount: String(result.C),
        usage: image ? { images: '1' } : { milliseconds: '5000' } }
      snapshot.outputs = [{
        mime: image ? 'image/png' : 'video/mp4', bytes: '1024', sha256: 'a'.repeat(64),
        expires_at: new Date(this.now + 72 * 3600_000).toISOString(),
      }]
    }
    snapshot.status = outcome
  }
}

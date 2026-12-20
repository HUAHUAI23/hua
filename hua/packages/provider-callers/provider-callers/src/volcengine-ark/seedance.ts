/** Ark video generation over the connection selected for one submission. */

import type { ModelKey } from '@hua/contracts'
import type { ModelCaller, ProviderCallContext, ProviderOutput, ProviderPoll, ProviderStart, ProviderTask } from '../index.ts'
import { arkFailureCode, readArkFailureCode } from './http.ts'

type FailureCode = ReturnType<typeof arkFailureCode> | 'HUA_GEN_PROVIDER_RETRYABLE' | 'HUA_GEN_INVALID_CONFIG' | 'HUA_GEN_UNSUPPORTED'

/** Host services shared across calls. Credentials belong to the per-request transport. */
export interface SeedanceCallerOptions {
  /** Pass GenerationError from @hua/generation so TSK recognizes permanent failures without a reverse dependency. */
  readonly GenerationError: new (message: string, code: FailureCode) => Error & { readonly code: string }
  /** Resolve a local object to an Ark-readable URL without sending its internal ID. */
  readonly resolveMedia?: (media: ProviderTask['media'][number], signal?: AbortSignal) => Promise<string> | string
}

const taskPath = '/contents/generations/tasks'
const downloadLifetimeSeconds = 24 * 60 * 60

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.username && !url.password
}

function taskId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value)
}

function terminalFailure(status: unknown): status is 'failed' | 'expired' | 'cancelled' {
  return status === 'failed' || status === 'expired' || status === 'cancelled'
}

function output(url: string, updatedAt: unknown): ProviderOutput {
  // Ark's execution_expires_after limits task execution, not the download window.
  const signedExpiry = new URL(url).searchParams.get('x-expires')
  const seconds = signedExpiry && /^\d+$/.test(signedExpiry)
    ? Number(signedExpiry)
    : typeof updatedAt === 'number' ? updatedAt + downloadLifetimeSeconds : undefined
  if (seconds === undefined || !Number.isSafeInteger(seconds * 1000)) return { url }
  return { url, expiresAt: seconds * 1000 }
}

function usageOf(response: Record<string, unknown>): Record<string, number> {
  const usage: Record<string, number> = {}
  if (record(response.usage)) {
    for (const field of ['completion_tokens', 'total_tokens']) {
      const value = response.usage[field]
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) usage[field] = value
    }
  }
  const duration = response.duration
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) usage.durationSeconds = duration
  return usage
}

/** One catalog Seedance model. Ark queries require the provider task ID and have no submission-token lookup window. */
export class VolcengineArkSeedanceCaller implements ModelCaller {
  readonly format = 'volcengine-ark'
  readonly supportsSubmissionTokenLookup = false
  readonly #model: string

  constructor(readonly key: ModelKey, private readonly options: SeedanceCallerOptions) {
    const model = /^video\/volcengine\/(doubao-seedance-[a-z0-9-]+)$/.exec(key)?.[1]
    if (!model) throw new options.GenerationError('Expected an Ark Seedance model', 'HUA_GEN_UNSUPPORTED')
    this.#model = model
  }

  #checkTask(task: ProviderTask, context: ProviderCallContext): void {
    context.signal?.throwIfAborted()
    if (task.mode !== 'async' || task.model !== this.key) {
      throw new this.options.GenerationError('Expected a matching asynchronous video task', 'HUA_GEN_UNSUPPORTED')
    }
  }

  async #media(input: ProviderTask['media'][number], signal?: AbortSignal) {
    const { kind, role } = input
    const { resolveMedia, GenerationError } = this.options
    if (!resolveMedia || !((kind === 'image' && (role === 'first_frame' || role === 'last_frame'))
      || (role === 'reference' && ['image', 'video', 'audio'].includes(kind)))) {
      throw new GenerationError('Unsupported Seedance media input', 'HUA_GEN_UNSUPPORTED')
    }
    let url: string
    try {
      url = await resolveMedia(input, signal)
    } catch {
      signal?.throwIfAborted()
      throw new GenerationError('Seedance input resolution failed', 'HUA_GEN_INVALID_CONFIG')
    }
    if (!url.startsWith(`data:${kind}/`) && !httpsUrl(url)) {
      throw new GenerationError('Invalid Seedance media URL', 'HUA_GEN_INVALID_CONFIG')
    }
    const type = `${kind}_url`
    return { type, [type]: { url }, role: role === 'reference' ? `reference_${kind}` : role }
  }

  async #request(context: ProviderCallContext, method: 'POST' | 'GET' | 'DELETE', body?: string): Promise<Record<string, unknown>> {
    const { baseUrl, providerTaskId, signal } = context
    const { GenerationError } = this.options
    signal?.throwIfAborted()
    if (!httpsUrl(baseUrl) || /[?#]/.test(baseUrl)) {
      throw new GenerationError('Missing or invalid Ark endpoint', 'HUA_GEN_INVALID_CONFIG')
    }
    if (method !== 'POST' && !taskId(providerTaskId)) {
      throw new GenerationError('Missing or invalid Ark task ID', 'HUA_GEN_INVALID_CONFIG')
    }
    const url = baseUrl.replace(/\/+$/, '') + taskPath + (method === 'POST' ? '' : `/${providerTaskId}`)
    const headers = new Headers(context.headers)
    headers.set('Content-Type', 'application/json')
    let response: Response
    try {
      response = await context.transport.request(url, {
        method, headers, redirect: 'error', ...(signal && { signal }), ...(body && { body }),
      })
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') throw error
      throw new GenerationError('Ark request interrupted', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    signal?.throwIfAborted()
    if (!response.ok) {
      const { status } = response
      const retryable = status === 408 || status === 429 || status >= 500
      if (retryable) await response.body?.cancel().catch(() => undefined)
      const code = retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : await readArkFailureCode(response, signal)
      throw new GenerationError(`Ark returned HTTP ${status}`, code)
    }
    if (method === 'DELETE' && response.status === 204) return {}
    let data: unknown
    try {
      data = await response.json()
    } catch {
      signal?.throwIfAborted()
      throw new GenerationError('Unreadable Ark response', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    signal?.throwIfAborted()
    if (!record(data)) throw new GenerationError('Missing Ark response', 'HUA_GEN_PROVIDER_RETRYABLE')
    // A failed task carries its own error in a successful GET. Other error envelopes reject the request.
    if (data.error && !(method === 'GET' && terminalFailure(data.status))) {
      throw new GenerationError('Ark rejected the request', arkFailureCode(record(data.error) ? data.error.code : undefined))
    }
    return data
  }

  async start(task: ProviderTask, context: ProviderCallContext): Promise<ProviderStart> {
    this.#checkTask(task, context)
    const params = task.config.params
    if (!record(params) || typeof params.prompt !== 'string' || !params.prompt.trim()) {
      throw new this.options.GenerationError('Missing Seedance prompt', 'HUA_GEN_INVALID_CONFIG')
    }
    const media = await Promise.all(task.media.map(input => this.#media(input, context.signal)))
    const body = JSON.stringify({
      model: this.#model,
      content: [{ type: 'text', text: params.prompt }, ...media],
      duration: params.durationSeconds,
      ratio: params.ratio,
      resolution: params.resolution,
      return_last_frame: params.returnLastFrame,
      generate_audio: params.generateAudio,
      camera_fixed: params.cameraFixed,
      service_tier: params.serviceTier,
      watermark: params.watermark,
      output_format: params.outputFormat,
      omni_reference_task_type: task.media.some(input => input.role === 'reference') ? params.omniReferenceTaskType : undefined,
      tools: params.webSearch && media.length === 0 ? [{ type: 'web_search' }] : undefined,
    })
    const { id } = await this.#request(context, 'POST', body)
    // Without a receipt the paid submission may have succeeded. Let TSK settle it as unknown.
    if (!taskId(id)) throw new this.options.GenerationError('Missing Ark submission receipt', 'HUA_GEN_PROVIDER_RETRYABLE')
    return { status: 'running', providerTaskId: id }
  }

  async #query(context: ProviderCallContext) {
    const data = await this.#request(context, 'GET')
    if (!taskId(data.id) || data.id !== context.providerTaskId) {
      throw new this.options.GenerationError('Mismatched Ark task ID', 'HUA_GEN_PROVIDER_FAILED')
    }
    return { providerTaskId: data.id, data }
  }

  async cancel(task: ProviderTask, context: ProviderCallContext): Promise<void> {
    this.#checkTask(task, context)
    const { data } = await this.#query(context)
    if (data.status === 'cancelled') return
    // DELETE removes finished records and returns the same empty object as a queued cancellation.
    if (data.status !== 'queued') {
      throw new this.options.GenerationError('Only queued Ark tasks can be cancelled', 'HUA_GEN_UNSUPPORTED')
    }
    await this.#request(context, 'DELETE')
    const confirmation = await this.#query(context)
    if (confirmation.data.status !== 'cancelled') {
      throw new this.options.GenerationError('Ark cancellation unconfirmed', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
  }

  async poll(task: ProviderTask, context: ProviderCallContext): Promise<ProviderPoll> {
    this.#checkTask(task, context)
    const { providerTaskId, data } = await this.#query(context)
    const { status, content } = data
    if (status === 'queued' || status === 'running') return { status, providerTaskId }
    if (terminalFailure(status)) {
      const errorCode = arkFailureCode(record(data.error) ? data.error.code : undefined)
      return { providerTaskId, status: 'failed', errorCode, errorMessage: `Ark task ${status}` }
    }
    if (status !== 'succeeded' || !record(content) || !httpsUrl(content.video_url)) {
      throw new this.options.GenerationError('Invalid Ark video result', 'HUA_GEN_PROVIDER_FAILED')
    }
    const outputs = [output(content.video_url, data.updated_at)]
    if (httpsUrl(content.last_frame_url)) outputs.push(output(content.last_frame_url, data.updated_at))
    const usage = usageOf(data)
    return { providerTaskId, status, outputs, ...(Object.keys(usage).length && { usage }) }
  }
}

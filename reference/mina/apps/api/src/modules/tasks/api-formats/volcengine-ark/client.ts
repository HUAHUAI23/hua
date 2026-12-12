import { API_FORMAT_OFFICIAL_BASE_URLS, endpointUrl, type ProviderEndpointOperation, type ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { ProviderRequestNotSentError } from '../../providers/provider'
import { readResponseBytes, requestDeadline } from '../../../../lib/http/abortable-response'
import { apiEnv } from '../../../../config/env'
import type { CredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import { createVolcengineProviderError } from './errors'

export const VOLCENGINE_OFFICIAL_ARK_BASE_URL = API_FORMAT_OFFICIAL_BASE_URLS['volcengine-ark']

export interface VolcengineClientConfig {
  timeoutMs?: number
  apiBaseUrl?: string
  apiKey?: string
  /** Per-operation paths of a relay whose paths differ from Ark's, on the same host. */
  endpoints?: ProviderEndpoints
  /** Set for a user-named endpoint: routes the call through DNS-pinned HTTPS instead of fetch. */
  transport?: CredentialHttpTransport
  /** The paths requests take below the address: Ark's own, or 蘑菇云's video task API. */
  format?: 'volcengine-ark' | 'mogu-volcengine'
}

export interface ArkApiResponse<T = unknown> {
  created?: number
  data?: T
  error?: {
    code?: string
    message?: string
    type?: string
  }
  model?: string
  usage?: {
    completion_tokens?: number
    prompt_tokens?: number
    token_count?: number
    total_tokens?: number
  }
}

export type VolcengineVideoTaskStatus = 'queued' | 'running' | 'cancelled' | 'succeeded' | 'failed' | 'expired'

export interface VolcengineVideoTaskResponse {
  duration?: number
  ratio?: string
  resolution?: string
  content?: {
    last_frame_url?: string
    video_url?: string
  }
  error?: {
    code?: string
    message?: string
  }
  id: string
  status: VolcengineVideoTaskStatus
  usage?: {
    completion_tokens?: number
    total_tokens?: number
  }
}

/** Long enough to carry a relay's error sentence, short enough that an HTML page never becomes a task error. */
const MAX_ERROR_BODY_CHARS = 300

/** Above the transport's own 1-2 MB defaults: prompts can carry data URLs and images can answer in base64. */
const MAX_TRANSPORT_BYTES = 16 * 1024 * 1024

interface HttpAnswer {
  ok: boolean
  status: number
  body: string
  /** Kept for the request id an upstream names its answer by. */
  requestId?: string
}

const answerRequestId = (headers: Headers): string | undefined =>
  headers.get('x-request-id') ?? headers.get('x-tt-logid') ?? headers.get('request-id') ?? undefined

interface VolcengineErrorEnvelope {
  code?: unknown
  /** 蘑菇云 names its failures by `type` (`insufficient_balance`, `model_not_allowed`). */
  type?: unknown
  message?: unknown
}

const objectFromJson = (body: string): Record<string, unknown> | undefined => {
  if (!body.trim()) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(body) as unknown
  } catch {
    return undefined
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
}

/**
 * Ark nests failures under `error`, while the relay also answers some of them in the Volcengine
 * shape with `code` and `message` at the top level. A successful body is only inspected for the
 * nested form, so a payload field named `message` cannot turn a 200 into a failure.
 */
const errorEnvelope = (payload: Record<string, unknown> | undefined, ok: boolean): VolcengineErrorEnvelope | undefined => {
  const nested = payload?.error
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) return nested as VolcengineErrorEnvelope
  return !ok && payload ? (payload as VolcengineErrorEnvelope) : undefined
}

const errorCode = (value: unknown): number | string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const errorMessage = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const summarizedBody = (body: string): string | undefined => {
  const text = body.trim().replace(/\s+/g, ' ')
  return text ? text.slice(0, MAX_ERROR_BODY_CHARS) : undefined
}

/** An error answer that says to ask again later rather than that the task failed. */
const TRANSIENT_TASK_ERROR = /rate[_ -]?limit|too[_ -]many|timeout|timed[_ -]out|busy|overload|temporar|unavailable|try[_ -]again|稍后|繁忙|超时/i

/**
 * Why a queried task ended without a video, when it did: a `failed` or `expired` status, or an
 * error the upstream answered in place of a status. An error that only asks to come back later is
 * thrown, so polling retries it as it would any passing failure.
 */
export const videoTaskFailure = (
  response: { status?: VolcengineVideoTaskStatus | (string & {}); error?: VolcengineVideoTaskResponse['error'] },
  fallbackPrefix: string,
): { code: string; message: string; providerStatus: string } | undefined => {
  const status: string | undefined = response.status
  if (status === 'queued' || status === 'running' || status === 'succeeded' || status === 'cancelled') return undefined
  const code = errorCode(response.error?.code ?? (response.error as VolcengineErrorEnvelope | undefined)?.type)
  const message = errorMessage(response.error?.message)
  if (status !== 'failed' && status !== 'expired') {
    if (!response.error) return undefined
    if (TRANSIENT_TASK_ERROR.test(`${code ?? ''} ${message ?? ''}`)) {
      throw createVolcengineProviderError(message ?? 'The provider asked to query the task again later.', {
        ...(code !== undefined ? { code } : {}), statusCode: 200,
      })
    }
  }
  const providerStatus = status === 'failed' || status === 'expired' ? status : 'failed'
  return {
    code: code !== undefined ? String(code) : `VOLCENGINE_${providerStatus.toUpperCase()}`,
    message: message ?? `${fallbackPrefix} task ${providerStatus}.`,
    providerStatus,
  }
}

export class VolcengineProviderClient {
  private readonly timeoutMs: number
  private readonly apiBaseUrl: string
  private readonly apiKey: string | undefined
  private readonly endpoints: ProviderEndpoints
  private readonly transport: CredentialHttpTransport | undefined
  private readonly format: 'volcengine-ark' | 'mogu-volcengine'

  constructor(config: VolcengineClientConfig = {}) {
    this.timeoutMs = config.timeoutMs ?? apiEnv.providerRequestTimeoutSeconds * 1000
    this.apiBaseUrl = (config.apiBaseUrl ?? VOLCENGINE_OFFICIAL_ARK_BASE_URL).replace(/\/+$/, '')
    this.apiKey = config.apiKey
    this.endpoints = config.endpoints ?? {}
    this.transport = config.transport
    this.format = config.format ?? 'volcengine-ark'
  }

  async generateImages<T>(model: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<ArkApiResponse<T>> {
    return this.request<ArkApiResponse<T>>(this.url('imageGeneration', { model }), {
      body: JSON.stringify(body),
      method: 'POST', ...(signal ? { signal } : {}),
    })
  }

  async createVideoTask(model: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ id: string }> {
    return this.request<{ id: string }>(this.url('videoCreate', { model }), {
      body: JSON.stringify(body),
      method: 'POST', ...(signal ? { signal } : {}),
    })
  }

  /**
   * A task's state, failed ones included: Ark answers a failed task with HTTP 200, its `status` and
   * an `error` naming why (`OutputVideoSensitiveContentDetected`), and 蘑菇云 does the same with
   * codes of its own. That answer is the task's verdict, so it reaches the caller instead of being
   * thrown as a failed request, which polling would retry until it gave up.
   */
  async getVideoTask(taskId: string, model: string, signal?: AbortSignal): Promise<VolcengineVideoTaskResponse> {
    return this.request<VolcengineVideoTaskResponse>(this.url('videoQuery', { model, id: taskId }), {
      method: 'GET', ...(signal ? { signal } : {}),
    }, { taskAnswer: true })
  }

  private url(operation: ProviderEndpointOperation, values: { model: string; id?: string }): string {
    return endpointUrl(this.format, operation, this.apiBaseUrl, this.endpoints, values)
  }

  private async request<T>(url: string, init: RequestInit, options: { taskAnswer?: boolean } = {}): Promise<T> {
    const apiKey = this.apiKey
    if (!apiKey) {
      throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    }

    const headers = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...Object.fromEntries(new Headers(init.headers ?? {}).entries()),
    }
    init.signal?.throwIfAborted()
    const response = await this.send(url, init, headers)
    // Not every answer is JSON: a relay in front of Ark rejects credentials with plain text and
    // unknown routes with an HTML page, so parsing unconditionally would replace the real failure
    // with a JSON syntax error and drop the status code the retry and credential paths depend on.
    const body = response.body
    const payload = objectFromJson(body)
    const failure = errorEnvelope(payload, response.ok)
    if (response.ok && failure && payload && options.taskAnswer) return payload as T
    if (!response.ok || failure) {
      const code = errorCode(failure?.code ?? failure?.type)
      throw createVolcengineProviderError(
        errorMessage(failure?.message) ?? summarizedBody(body) ?? `Volcengine API request failed: ${response.status}`,
        {
          ...(code !== undefined ? { code } : {}),
          statusCode: response.status,
          ...(response.requestId ? { requestId: response.requestId } : {}),
        },
      )
    }
    if (!payload) {
      throw createVolcengineProviderError(
        `Volcengine API returned a non-JSON response: ${summarizedBody(body) ?? 'empty body'}`,
        { statusCode: response.status },
      )
    }
    return payload as T
  }

  /**
   * Bounded on purpose: provider calls run inline on the scheduler tick, so a connection that never
   * answers would freeze task starts, polling and live status delivery for the whole process. A
   * timeout surfaces as a transport error, which the task retry path already owns.
   */
  private async send(url: string, init: RequestInit, headers: Record<string, string>): Promise<HttpAnswer> {
    if (typeof init.body === 'string' && Buffer.byteLength(init.body) > MAX_TRANSPORT_BYTES) {
      throw new ProviderRequestNotSentError('PROVIDER_REQUEST_TOO_LARGE')
    }
    if (!this.transport) {
      const deadline = requestDeadline(this.timeoutMs, init.signal ?? undefined)
      try {
        deadline.signal.throwIfAborted()
        const response = await fetch(url, { ...init, headers, signal: deadline.signal })
        const bytes = await readResponseBytes(response, MAX_TRANSPORT_BYTES, deadline.signal)
        const requestId = answerRequestId(response.headers)
        return { ok: response.ok, status: response.status, body: new TextDecoder().decode(bytes), ...(requestId ? { requestId } : {}) }
      } finally { deadline.dispose() }
    }
    const response = await this.transport.request({
      url,
      method: init.method === 'POST' ? 'POST' : 'GET',
      headers,
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
      timeoutMs: this.timeoutMs,
      ...(init.signal ? { signal: init.signal } : {}),
      maxRequestBytes: MAX_TRANSPORT_BYTES,
      maxResponseBytes: MAX_TRANSPORT_BYTES,
    })
    const requestId = answerRequestId(new Headers(response.headers))
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      body: new TextDecoder().decode(response.body),
      ...(requestId ? { requestId } : {}),
    }
  }
}

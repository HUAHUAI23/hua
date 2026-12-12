import { API_FORMAT_OFFICIAL_BASE_URLS, endpointUrl, type MediaApiFormat, type ProviderEndpointOperation, type ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { ProviderRequestNotSentError } from '../../providers/provider'
import { readResponseBytes, requestDeadline } from '../../../../lib/http/abortable-response'
import { apiEnv } from '../../../../config/env'
import type { CredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import { createOpenAiProviderError, openAiErrorCode } from './errors'

export const OPENAI_OFFICIAL_API_BASE_URL = API_FORMAT_OFFICIAL_BASE_URLS['openai-images']

export interface OpenAiClientConfig {
  timeoutMs?: number
  apiBaseUrl?: string
  apiKey?: string
  /** Upstream model id → key, for relays that issue one key per model. */
  modelApiKeys?: Readonly<Record<string, string>>
  /** Per-operation paths of a relay whose paths differ from OpenAI's, on the same host. */
  endpoints?: ProviderEndpoints
  /** Set for a user-named endpoint: routes the call through DNS-pinned HTTPS instead of fetch. */
  transport?: CredentialHttpTransport
  /** A relay that copies the Images API under a format of its own; its operations keep OpenAI's paths. */
  format?: MediaApiFormat
  /** How several edit inputs are named: OpenAI takes `image[]`, some relays repeat `image`. */
  multipleImageField?: 'image' | 'image[]'
}

export interface OpenAiGeneratedImage {
  b64_json?: string | undefined
  revised_prompt?: string | undefined
  /** Not sent by GPT Image models; some relays answer with a hosted URL instead of base64. */
  url?: string | undefined
}

export interface OpenAiImagesResponse {
  background?: 'transparent' | 'opaque'
  created?: number
  data?: OpenAiGeneratedImage[]
  model?: string
  output_format?: 'png' | 'webp' | 'jpeg' | 'gif' | 'svg'
  quality?: string
  size?: string
  usage?: {
    input_tokens?: number
    input_tokens_details?: { image_tokens?: number; text_tokens?: number }
    output_tokens?: number
    output_tokens_details?: { image_tokens?: number; text_tokens?: number }
    total_tokens?: number
  }
  svg_usage?: {
    input_tokens?: number
    output_tokens?: number
    reasoning_tokens?: number
    total_tokens?: number
    model?: string
  }
}

export interface OpenAiImagesAnswer {
  payload: OpenAiImagesResponse
  /** `x-request-id`, the handle OpenAI support asks for. */
  requestId?: string
}

export interface OpenAiImageFile {
  bytes: Uint8Array
  filename: string
  mimeType: string
}

/** Long enough to carry a relay's error sentence, short enough that an HTML page never becomes a task error. */
const MAX_ERROR_BODY_CHARS = 300

/** Edits carry the input images themselves; this bounds one request, not one file. */
export const OPENAI_MAX_REQUEST_BYTES = 64 * 1024 * 1024

/** Base64 of one 4K PNG runs to ~20 MB, so the ceiling scales with the images asked for. */
const RESPONSE_BYTES_PER_IMAGE = 32 * 1024 * 1024

interface HttpAnswer {
  body: string
  ok: boolean
  requestId?: string
  status: number
}

const objectFromJson = (body: string): Record<string, unknown> | undefined => {
  if (!body.trim()) return undefined
  try {
    const parsed = JSON.parse(body) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const summarizedBody = (body: string): string | undefined => {
  const text = body.trim().replace(/\s+/g, ' ')
  return text ? text.slice(0, MAX_ERROR_BODY_CHARS) : undefined
}

/**
 * Speaks the OpenAI Images API. Works unchanged against a relay that serves the same paths under
 * its own base URL; the relay's model names are resolved by the caller before reaching here.
 */
export class OpenAiProviderClient {
  private readonly timeoutMs: number
  private readonly apiBaseUrl: string
  private readonly apiKey: string | undefined
  private readonly modelApiKeys: Readonly<Record<string, string>>
  private readonly endpoints: ProviderEndpoints
  private readonly transport: CredentialHttpTransport | undefined
  private readonly format: MediaApiFormat
  private readonly multipleImageField: 'image' | 'image[]'

  constructor(config: OpenAiClientConfig = {}) {
    this.format = config.format ?? 'openai-images'
    this.multipleImageField = config.multipleImageField ?? 'image[]'
    this.timeoutMs = config.timeoutMs ?? apiEnv.providerRequestTimeoutSeconds * 1000
    this.apiBaseUrl = (config.apiBaseUrl ?? OPENAI_OFFICIAL_API_BASE_URL).replace(/\/+$/, '')
    this.apiKey = config.apiKey
    this.modelApiKeys = config.modelApiKeys ?? {}
    this.endpoints = config.endpoints ?? {}
    this.transport = config.transport
  }

  async generateImages(body: Record<string, unknown> & { model: string; n: number }, signal?: AbortSignal): Promise<OpenAiImagesAnswer> {
    return this.request('imageGeneration', body.model, body.n, {
      body: new TextEncoder().encode(JSON.stringify(body)),
      contentType: 'application/json',
    }, signal)
  }

  /** Multipart, as the edit endpoint requires; one file goes out as `image`, several as `image[]` (or as the relay names them). */
  async editImages(
    fields: Record<string, string> & { model: string; n: string },
    images: readonly OpenAiImageFile[],
    signal?: AbortSignal,
  ): Promise<OpenAiImagesAnswer> {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    const fieldName = images.length === 1 ? 'image' : this.multipleImageField
    for (const image of images) {
      form.append(fieldName, new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mimeType }), image.filename)
    }
    const encoded = new Response(form)
    // Read before the body: once it is consumed Bun no longer reports the generated boundary, and a
    // multipart type without one is unparseable upstream.
    const contentType = encoded.headers.get('content-type')
    if (!contentType?.includes('boundary=')) throw new Error('Multipart encoding produced no boundary.')
    return this.request('imageEdit', fields.model, Number(fields.n), {
      body: new Uint8Array(await encoded.arrayBuffer()),
      contentType,
    }, signal)
  }

  private async request(
    operation: ProviderEndpointOperation,
    model: string,
    imageCount: number,
    payload: { body: Uint8Array; contentType: string },
    signal?: AbortSignal,
  ): Promise<OpenAiImagesAnswer> {
    const apiKey = this.modelApiKeys[model] ?? this.apiKey
    if (!apiKey) {
      throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    }
    if (payload.body.byteLength > OPENAI_MAX_REQUEST_BYTES) {
      throw new ProviderRequestNotSentError('PROVIDER_REQUEST_TOO_LARGE')
    }
    signal?.throwIfAborted()
    const url = endpointUrl(this.format, operation, this.apiBaseUrl, this.endpoints, { model })
    const response = await this.send(url, payload, {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': payload.contentType,
    }, Math.max(1, imageCount) * RESPONSE_BYTES_PER_IMAGE, signal)
    // A relay rejects keys with plain text and unknown routes with HTML; parsing unconditionally
    // would trade the real status for a JSON syntax error.
    const parsed = objectFromJson(response.body)
    const failure = parsed?.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)
      ? parsed.error as { code?: unknown; message?: unknown; type?: unknown; moderation_details?: { moderation_stage?: unknown } }
      : undefined
    if (!response.ok || failure) {
      const code = openAiErrorCode(failure)
      const message = typeof failure?.message === 'string' && failure.message.trim() ? failure.message.trim() : undefined
      throw createOpenAiProviderError(
        message ?? summarizedBody(response.body) ?? `OpenAI API request failed: ${response.status}`,
        { ...(code ? { code } : {}), statusCode: response.status },
      )
    }
    if (!parsed) {
      throw createOpenAiProviderError(
        `OpenAI API returned a non-JSON response: ${summarizedBody(response.body) ?? 'empty body'}`,
        { statusCode: response.status },
      )
    }
    return { payload: parsed as OpenAiImagesResponse, ...(response.requestId ? { requestId: response.requestId } : {}) }
  }

  /** Bounded for the same reason as the other provider clients: calls run inline on the scheduler tick. */
  private async send(
    url: string,
    payload: { body: Uint8Array },
    headers: Record<string, string>,
    maxResponseBytes: number,
    signal?: AbortSignal,
  ): Promise<HttpAnswer> {
    if (!this.transport) {
      const deadline = requestDeadline(this.timeoutMs, signal)
      try {
        deadline.signal.throwIfAborted()
        const response = await fetch(url, { method: 'POST', body: payload.body as Uint8Array<ArrayBuffer>, headers, signal: deadline.signal })
        const bytes = await readResponseBytes(response, maxResponseBytes, deadline.signal)
        const requestId = response.headers.get('x-request-id') ?? undefined
        return { ok: response.ok, status: response.status, body: new TextDecoder().decode(bytes), ...(requestId ? { requestId } : {}) }
      } finally { deadline.dispose() }
    }
    const response = await this.transport.request({
      url,
      method: 'POST',
      headers,
      body: payload.body,
      timeoutMs: this.timeoutMs,
      ...(signal ? { signal } : {}),
      maxRequestBytes: OPENAI_MAX_REQUEST_BYTES,
      maxResponseBytes,
    })
    const requestId = response.headers['x-request-id']
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      body: new TextDecoder().decode(response.body),
      ...(requestId ? { requestId } : {}),
    }
  }
}

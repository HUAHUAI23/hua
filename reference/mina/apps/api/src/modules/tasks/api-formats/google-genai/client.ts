import { API_FORMAT_OFFICIAL_BASE_URLS, endpointUrl, type ProviderEndpointOperation, type ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { ProviderRequestNotSentError } from '../../providers/provider'
import { readResponseBytes, requestDeadline } from '../../../../lib/http/abortable-response'
import { apiEnv } from '../../../../config/env'
import type { CredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import { createGoogleProviderError } from './errors'

export const GOOGLE_OFFICIAL_API_BASE_URL = API_FORMAT_OFFICIAL_BASE_URLS['google-genai']

export interface GoogleClientConfig {
  /** Set for a user-named endpoint: routes the call through DNS-pinned HTTPS instead of fetch. */
  transport?: CredentialHttpTransport
  timeoutMs?: number
  apiBaseUrl?: string
  apiKey?: string
  /** Per-operation paths of a relay whose paths differ from the Gemini API's, on the same host. */
  endpoints?: ProviderEndpoints
}

export interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: {
          data: string
          mimeType: string
        }
        text?: string
        thought?: boolean
        thoughtSignature?: string
      }>
    }
    finishReason?: string
    groundingMetadata?: Record<string, unknown>
  }>
  error?: {
    code: number
    message: string
    status: string
  }
  usageMetadata?: {
    candidatesTokenCount?: number
    promptTokenCount?: number
    totalTokenCount?: number
  }
}

export interface GoogleVideoOperation {
  done?: boolean
  error?: {
    code?: number
    message?: string
    status?: string
  }
  name: string
  response?: {
    generateVideoResponse?: {
      generatedSamples?: Array<{
        video?: {
          mimeType?: string
          uri?: string
        }
      }>
    }
  }
}

/** Above the transport's own 1-2 MB defaults: prompts can carry data URLs and images answer inline. */
const MAX_TRANSPORT_BYTES = 16 * 1024 * 1024

export class GoogleProviderClient {
  private readonly timeoutMs: number
  private readonly apiBaseUrl: string
  private readonly apiKey: string | undefined
  private readonly endpoints: ProviderEndpoints
  private readonly transport: CredentialHttpTransport | undefined

  constructor(config: GoogleClientConfig = {}) {
    this.timeoutMs = config.timeoutMs ?? apiEnv.providerRequestTimeoutSeconds * 1000
    this.apiBaseUrl = (config.apiBaseUrl ?? GOOGLE_OFFICIAL_API_BASE_URL).replace(/\/+$/, '')
    this.apiKey = config.apiKey
    this.endpoints = config.endpoints ?? {}
    this.transport = config.transport
  }

  async generateImage(model: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<GeminiApiResponse> {
    return this.request<GeminiApiResponse>(this.url('imageGeneration', { model }), {
      body: JSON.stringify(payload),
      method: 'POST', ...(signal ? { signal } : {}),
    })
  }

  async createVideo(model: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<GoogleVideoOperation> {
    return this.request<GoogleVideoOperation>(this.url('videoCreate', { model }), {
      body: JSON.stringify(payload),
      method: 'POST', ...(signal ? { signal } : {}),
    })
  }

  /** `model` fills a relay's query address that names the model; the official one does not. */
  async getVideoOperation(operationName: string, signal?: AbortSignal, model?: string): Promise<GoogleVideoOperation> {
    return this.request<GoogleVideoOperation>(this.url('videoQuery', { id: operationName.replace(/^\//, ''), ...(model ? { model } : {}) }), {
      method: 'GET', ...(signal ? { signal } : {}),
    })
  }

  private url(operation: ProviderEndpointOperation, values: { model?: string; id?: string }): string {
    return endpointUrl('google-genai', operation, this.apiBaseUrl, this.endpoints, values)
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    if (!this.apiKey) {
      throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    }

    const headers = {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.apiKey,
      ...Object.fromEntries(new Headers(init.headers ?? {}).entries()),
    }
    init.signal?.throwIfAborted()
    const response = await this.send(url, init, headers)

    let payload: (T & { error?: { code?: number; message?: string } }) | undefined
    try {
      payload = JSON.parse(response.body) as T & { error?: { code?: number; message?: string } }
    } catch {
      payload = undefined
    }
    if (!response.ok || payload?.error) {
      const summary = response.body.trim().replace(/\s+/g, ' ').slice(0, 300)
      throw createGoogleProviderError(
        payload?.error?.message ?? (summary || `Google API request failed: ${response.status}`),
        {
          ...(payload?.error?.code !== undefined ? { code: payload.error.code } : {}),
          statusCode: response.status,
        },
      )
    }
    if (!payload) {
      throw createGoogleProviderError(`Google API returned a non-JSON response: ${response.body.trim().slice(0, 300) || 'empty body'}`, {
        statusCode: response.status,
      })
    }
    return payload
  }

  /** See the Volcengine client: an unbounded provider call would stall the whole scheduler tick. */
  private async send(url: string, init: RequestInit, headers: Record<string, string>): Promise<{ ok: boolean; status: number; body: string }> {
    if (typeof init.body === 'string' && Buffer.byteLength(init.body) > MAX_TRANSPORT_BYTES) {
      throw new ProviderRequestNotSentError('PROVIDER_REQUEST_TOO_LARGE')
    }
    if (!this.transport) {
      const deadline = requestDeadline(this.timeoutMs, init.signal ?? undefined)
      try {
        deadline.signal.throwIfAborted()
        const response = await fetch(url, { ...init, headers, signal: deadline.signal })
        const bytes = await readResponseBytes(response, MAX_TRANSPORT_BYTES, deadline.signal)
        return { ok: response.ok, status: response.status, body: new TextDecoder().decode(bytes) }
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
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      body: new TextDecoder().decode(response.body),
    }
  }
}

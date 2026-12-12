/** Sends custom-endpoint requests through DNS-pinned HTTPS with strict response limits. */
import { request as httpsRequest } from 'node:https'
import { ModelCallError } from '../../lib/ai/model-errors'
import { trafficMeter, type TrafficMeter } from '../../lib/http/traffic-meter'
import type { LookupFunction } from 'node:net'

import { credentialError } from './credential-errors'
import { resolveCredentialEndpoint, type CredentialDnsResolver, type ResolvedCredentialEndpoint } from './credential-endpoint'

export interface SafeCredentialRequest {
  url: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: Uint8Array | string
  timeoutMs?: number
  connectTimeoutMs?: number
  maxRequestBytes?: number
  maxResponseBytes?: number
  signal?: AbortSignal
}

export interface SafeCredentialResponse {
  status: number
  headers: Record<string, string>
  body: Uint8Array
}

export interface CredentialHttpTransport {
  request(input: SafeCredentialRequest): Promise<SafeCredentialResponse>
  requestStream?(input: SafeCredentialRequest): Promise<Response>
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_REQUEST_LIMIT = 1024 * 1024
const DEFAULT_RESPONSE_LIMIT = 2 * 1024 * 1024

/**
 * A model call carries its attachments inline: the chat attachment reader hands the SDK raw image
 * bytes, which every OpenAI-compatible request then base64-encodes into the JSON body. The 1 MB
 * default is sized for configuration-shaped calls and rejects an ordinary photo before it is even
 * sent, so a user-named endpoint would fail at exactly the attachments the platform endpoint — plain
 * fetch, no ceiling — accepts. This admits what the reader already admitted upstream (8 MB per part,
 * a handful of visuals per turn) while keeping one request bounded.
 */
export const MAX_MODEL_REQUEST_BYTES = 32 * 1024 * 1024

/** Honor both DNS callback shapes; modern Node/Bun request all addresses for family fallback. */
export const createPinnedCredentialLookup = (addresses: ResolvedCredentialEndpoint['addresses']): LookupFunction =>
  (_hostname, options, callback) => {
    const family = options.family === 4 || options.family === 6 ? options.family : 0
    const candidates = family ? addresses.filter(address => address.family === family) : addresses
    const first = candidates[0]
    if (!first) {
      callback(Object.assign(new Error('No validated address for the requested family.'), { code: 'ENOTFOUND' }), [])
    } else if (options.all) {
      callback(null, candidates)
    } else {
      callback(null, first.address, first.family)
    }
  }
const FORBIDDEN_FORWARDED_HEADERS = [
  'connection',
  'content-length',
  'host',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const

const safeForwardHeaders = (input?: ConstructorParameters<typeof Headers>[0]): Record<string, string> => {
  const headers = new Headers(input)
  for (const name of FORBIDDEN_FORWARDED_HEADERS) headers.delete(name)
  return Object.fromEntries(headers.entries())
}

/** Named so a rejected attachment reads as a size problem in logs, not as a dead endpoint. */
const requestTooLargeError = (): Error => Object.assign(
  new Error('Credential request body exceeds the configured limit.'),
  { code: 'AI_REQUEST_TOO_LARGE' },
)

/** Coded so a relay or gateway hanging up reads as that in a task's record, not as a bare failure. */
const connectionClosedError = (message: string): Error => Object.assign(new Error(message), { code: 'AI_PROVIDER_CONNECTION_CLOSED' })

const requestAbortError = (signal?: AbortSignal): Error => signal?.reason instanceof Error
  ? signal.reason
  : new Error('Credential request was aborted.')

const resolveBeforeDeadline = <T>(
  operation: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> => new Promise((resolve, reject) => {
  let settled = false
  const finish = (callback: () => void) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    callback()
  }
  const abort = () => finish(() => reject(requestAbortError(signal)))
  const timer = setTimeout(
    () => finish(() => reject(Object.assign(new Error('Credential request timed out.'), { code: 'AI_PROVIDER_TIMEOUT' }))),
    timeoutMs,
  )
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  operation.then(
    (value) => finish(() => resolve(value)),
    (error: unknown) => finish(() => reject(error)),
  )
})

/**
 * The pinned transport sends through `node:https`, beside the instrumented global `fetch`, so it
 * meters its own request bodies under the same `outbound <host>` keys: model and media calls on
 * custom endpoints and relay connections show up in the traffic summary like plain-fetch ones.
 */
export class HttpsCredentialHttpTransport implements CredentialHttpTransport {
  constructor(
    private readonly resolver?: CredentialDnsResolver,
    private readonly sendRequest: typeof httpsRequest = httpsRequest,
    private readonly meter: TrafficMeter = trafficMeter,
  ) {}

  async request(input: SafeCredentialRequest): Promise<SafeCredentialResponse> {
    const response = await this.requestStream(input)
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()),
      body: new Uint8Array(await response.arrayBuffer()) }
  }

  /** Resolve at headers and deliver body chunks immediately; DNS pinning and byte/deadline guards remain active until EOF. */
  async requestStream(input: SafeCredentialRequest): Promise<Response> {
    const timeoutMs = Math.max(1, input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const startedAt = Date.now()
    const connectTimeoutMs = Math.min(timeoutMs, Math.max(1, input.connectTimeoutMs ?? 30_000))
    const endpoint = await resolveBeforeDeadline(resolveCredentialEndpoint(input.url, this.resolver), connectTimeoutMs, input.signal)
      .catch(error => {
        if (!input.signal?.aborted && error?.code === 'AI_PROVIDER_TIMEOUT') throw new ModelCallError('AI_PROVIDER_TIMEOUT', {
          phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent', elapsedMs: Date.now() - startedAt,
        })
        throw error
      })
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt))
    const body = typeof input.body === 'string' ? Buffer.from(input.body) : Buffer.from(input.body ?? [])
    if (body.byteLength > (input.maxRequestBytes ?? DEFAULT_REQUEST_LIMIT)) {
      throw requestTooLargeError()
    }
    const headers = safeForwardHeaders(input.headers)
    const pinnedLookup = createPinnedCredentialLookup(endpoint.addresses)

    return new Promise<Response>((resolve, reject) => {
      let settled = false
      let receivedResponse = false
      // How far the answer got, for a deadline that expires mid-way (see `ProviderResponseProgress`).
      let headersAfterMs: number | undefined
      let received = 0
      let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined
      let deadline: ReturnType<typeof setTimeout> | undefined
      let connectDeadline: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        clearTimeout(deadline)
        clearTimeout(connectDeadline)
        input.signal?.removeEventListener('abort', abort)
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        // Settle directly: some transports close without forwarding an error event.
        reject(error)
        bodyController?.error(error)
        request.destroy(error)
      }
      const request = this.sendRequest(endpoint.url, {
        method: input.method ?? 'GET',
        headers: { ...headers, ...(body.byteLength > 0 ? { 'content-length': String(body.byteLength) } : {}) },
        lookup: pinnedLookup,
        servername: endpoint.url.hostname.replace(/^\[|\]$/g, ''),
      }, (response) => {
        receivedResponse = true
        headersAfterMs = Date.now() - startedAt
        clearTimeout(connectDeadline)
        response.on('error', fail)
        response.on('aborted', () => fail(connectionClosedError('Credential response network connection was interrupted.')))
        response.on('close', () => {
          if (!response.complete) fail(connectionClosedError('Credential response network connection closed before completion.'))
        })
        const status = response.statusCode ?? 502
        if (status < 200 || status > 599) { fail(new Error('Credential provider returned an invalid HTTP status.')); return }
        if (status >= 300 && status < 400) {
          fail(credentialError.endpointRejected('redirect'))
          return
        }
        const bodyStream = new ReadableStream<Uint8Array>({
          start(controller) { bodyController = controller },
          pull() { response.resume?.() },
          cancel() {
            if (settled) return
            settled = true
            cleanup()
            request.destroy()
          },
        }, { highWaterMark: 64 * 1024, size: chunk => chunk?.byteLength ?? 0 })
        const responseHeaders = Object.fromEntries(Object.entries(response.headers).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, Array.isArray(value) ? value.join(', ') : String(value)]]))
        const hasBody = ![204, 205, 304].includes(status)
        try { resolve(new Response(hasBody ? bodyStream : null, { status, headers: responseHeaders })) }
        catch { fail(new Error('Credential provider returned an invalid HTTP response.')); return }
        const limit = input.maxResponseBytes ?? DEFAULT_RESPONSE_LIMIT
        response.on('data', (chunk: Buffer) => {
          if (settled) return
          received += chunk.byteLength
          if (received > limit) {
            fail(new Error('Credential response body exceeds the configured limit.'))
            return
          }
          if (hasBody) {
            bodyController!.enqueue(new Uint8Array(chunk))
            if ((bodyController!.desiredSize ?? 0) <= 0) response.pause?.()
          }
        })
        response.on('end', () => {
          if (settled) return
          settled = true
          cleanup()
          bodyController!.close()
        })
      })
      const timeout = () => fail(Object.assign(new Error('Credential request timed out.'), {
        code: 'AI_PROVIDER_TIMEOUT',
        responseProgress: { ...(headersAfterMs !== undefined ? { headersAfterMs } : {}), bytesReceived: received },
      }))
      const abort = () => fail(requestAbortError(input.signal))
      request.on('error', fail)
      request.once('close', () => {
        // Keep the deadline until the response has settled, including buffered SSE.
        if (!receivedResponse) fail(connectionClosedError('Credential network request closed before receiving a response.'))
      })
      deadline = setTimeout(timeout, remainingMs)
      connectDeadline = setTimeout(() => fail(new ModelCallError('AI_PROVIDER_TIMEOUT', {
        phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent', elapsedMs: Date.now() - startedAt,
      })), Math.max(1, connectTimeoutMs - (Date.now() - startedAt)))
      request.once('socket', socket => {
        if (request.reusedSocket) clearTimeout(connectDeadline)
        else socket.once('secureConnect', () => clearTimeout(connectDeadline))
      })
      request.setTimeout(remainingMs, timeout)
      if (input.signal?.aborted) { abort(); return }
      input.signal?.addEventListener('abort', abort, { once: true })
      try { this.meter.record('outbound', endpoint.url.host, body.byteLength) } catch { /* Metering never fails a request. */ }
      if (body.byteLength > 0) request.write(body)
      request.end()
    })
  }
}

const requestBody = (body: RequestInit['body']): Uint8Array | string | undefined => {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string' || body instanceof Uint8Array) return body
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  throw new Error('The credential transport only accepts buffered request bodies.')
}

const bufferedRequestBody = async (request: Request, limit: number): Promise<Uint8Array | undefined> => {
  if (!request.body) return undefined
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > limit) {
      await reader.cancel()
      throw requestTooLargeError()
    }
    chunks.push(value)
  }
  const body = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/** Adapts the pinned HTTPS transport to libraries that accept a custom Fetch implementation. */
export const createCredentialFetch = (
  transport: CredentialHttpTransport,
  options: { maxRequestBytes?: number; maxResponseBytes?: number; timeoutMs?: number } = {},
): typeof fetch => {
  const credentialFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'POST') throw new Error(`Credential HTTP method ${method} is not allowed.`)
    const headers = safeForwardHeaders(init?.headers ?? request?.headers)
    const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_REQUEST_LIMIT
    const body = init?.body !== undefined
      ? requestBody(init.body)
      : request ? await bufferedRequestBody(request, maxRequestBytes) : undefined
    const signal = init?.signal ?? request?.signal
    const transportInput: SafeCredentialRequest = {
      url: request?.url ?? String(input),
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      maxRequestBytes,
      ...(options.maxResponseBytes !== undefined ? { maxResponseBytes: options.maxResponseBytes } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(signal ? { signal } : {}),
    }
    if (transport.requestStream) return transport.requestStream(transportInput)
    const response = await transport.request(transportInput)
    return new Response([204, 205, 304].includes(response.status) ? null : response.body, {
      status: response.status,
      headers: response.headers,
    })
  }
  return credentialFetch as typeof fetch
}

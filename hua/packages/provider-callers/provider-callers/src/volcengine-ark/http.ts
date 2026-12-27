/** Runtime-neutral Volcengine Ark HTTP request/response handling and error normalization. */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import type { ProviderCallContext } from '../index.ts'
import {
  ProviderCallerError,
  assertNotCancelled,
  parseRetryAfterMs,
  sanitizeProviderCode,
  sanitizeRequestId,
} from '../errors.ts'

/** API format identifier for Volcengine Ark image and video callers. */
export const VOLCENGINE_ARK_FORMAT = 'volcengine-ark'

/** Official Volcengine Ark API v3 endpoint prefix. */
export const VOLCENGINE_ARK_OFFICIAL_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'

/** Default path under the Ark prefix for synchronous image generation. */
export const VOLCENGINE_ARK_IMAGE_GENERATION_PATH = '/images/generations'

const MAX_ARK_REQUEST_BYTES = 16 * 1024 * 1024
const MAX_ARK_RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_ARK_ERROR_BYTES = 64 * 1024

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

interface ArkErrorEnvelope {
  readonly code?: unknown
  readonly type?: unknown
}

/** Parsed JSON response returned by an Ark HTTP operation. */
export interface ArkJsonResponse {
  readonly status: number
  readonly payload: Record<string, unknown>
  readonly requestId?: string
}

/**
 * Validate an HTTPS Ark endpoint prefix and append an operation path.
 * Bare hosts default to `/api/v3`; explicit prefixes keep their path segment.
 * @param baseUrl - Connection or default endpoint prefix.
 * @param pathSuffix - Operation path starting with `/` (for example `/images/generations`).
 * @returns Absolute HTTPS URL for the request.
 */
export function resolveArkEndpoint(baseUrl: string | undefined, pathSuffix: string): URL {
  const trimmed = baseUrl?.trim()
  if (!trimmed) {
    throw new ProviderCallerError('Volcengine Ark baseUrl is required', 'HUA_GEN_CONNECTION_MISSING')
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    // Reject malformed URLs before invoking transport without echoing the invalid input.
    throw new ProviderCallerError('Invalid Volcengine Ark baseUrl', 'HUA_GEN_CONNECTION_MISSING')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ProviderCallerError('Invalid Volcengine Ark baseUrl', 'HUA_GEN_CONNECTION_MISSING')
  }
  const prefix = url.pathname.replace(/\/+$/, '')
  const suffix = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`
  url.pathname = `${prefix || '/api/v3'}${suffix}`
  return url
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A non-JSON response cannot confirm a request-level refusal.
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : undefined
}

function extractErrorEnvelope(payload: Record<string, unknown> | undefined): ArkErrorEnvelope | undefined {
  const nested = payload?.error
  if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
    return nested
  }
  return payload
}

// Only a complete request-level error can rule out a paid submission, even on HTTP 4xx.
const requestError = z.strictObject({
  code: z.string(),
  message: z.string().optional(),
  type: z.enum(['BadRequest', 'TooManyRequests']).optional(),
})
const requestRejection = z.union([z.strictObject({ error: requestError }), requestError])

/**
 * @param response - Ark submission response.
 * @param payload - Complete response body.
 * @param kind - Requested output type.
 * @returns Whether the response rejects the entire request before acceptance.
 */
export function isArkRequestRejection(response: Response, payload: unknown, kind: 'image' | 'video'): boolean {
  const parsed = requestRejection.safeParse(payload)
  if (!parsed.success) return false
  const { code, type } = 'error' in parsed.data ? parsed.data.error : parsed.data
  if (code === 'RateLimitExceeded') {
    return response.status === 429 && (type === undefined || type === 'TooManyRequests')
  }
  if (code === 'AuthenticationError') return type === undefined && (response.status === 200 || response.status === 401)
  if (code === 'AccessDenied') return type === undefined && (response.status === 200 || response.status === 403)
  if (type === 'TooManyRequests' || ![200, 400, 422].includes(response.status)) return false
  if (kind === 'video') {
    return code === 'InvalidParameter' || /^(?:InputText|InputImage|InputVideo|OutputVideo)SensitiveContentDetected(?:\.(?:PolicyViolation|PrivacyInformation))?$/.test(code)
  }
  return code === 'InvalidParameter' || code === 'InvalidImage'
    || /^(?:InputText|InputImage|OutputImage)SensitiveContentDetected(?:\.(?:PolicyViolation|PrivacyInformation))?$/.test(code)
}

// Suppress ambiguous rate-limit diagnostics when the response is incomplete.
function unconfirmedStatus(response: Response): { statusCode?: number } {
  return response.status === 429 ? {} : { statusCode: response.status }
}

function mergeChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const merged = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
  requestId?: string,
): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      assertNotCancelled(signal)
      const step = await reader.read()
      assertNotCancelled(signal)
      if (step.done) break
      const chunk = step.value
      if (totalBytes + chunk.byteLength > maxBytes) {
        await reader.cancel().catch(() => {
          // Best-effort cancellation of oversized upstream body before throwing.
        })
        throw new ProviderCallerError('Volcengine Ark response exceeded maximum size', 'HUA_GEN_PROVIDER_RETRYABLE', {
          ...unconfirmedStatus(response),
          ...(requestId === undefined ? {} : { requestId }),
        })
      }
      chunks.push(chunk)
      totalBytes += chunk.byteLength
    }
  } catch (error) {
    assertNotCancelled(signal, error)
    if (error instanceof ProviderCallerError) throw error
    throw new ProviderCallerError('Volcengine Ark response interrupted', 'HUA_GEN_PROVIDER_RETRYABLE', {
      ...unconfirmedStatus(response),
      ...(requestId === undefined ? {} : { requestId }),
    })
  } finally {
    reader.releaseLock()
  }
  return utf8Decoder.decode(mergeChunks(chunks, totalBytes))
}

/**
 * @param code - Structured Ark error code, never a provider message.
 * @returns The permanent failure category safe to persist in a task.
 */
export function arkFailureCode(code: unknown) {
  const value = sanitizeProviderCode(code)
  if (value && /^Input\w*SensitiveContentDetected\.PrivacyInformation$/i.test(value)) return 'HUA_GEN_REAL_PERSON_REJECTED'
  if (value && /^\w*SensitiveContentDetected(?:\.\w+)?$/i.test(value)) return 'HUA_GEN_CONTENT_REJECTED'
  return 'HUA_GEN_PROVIDER_FAILED'
}

/**
 * Extract the safe failure category and sanitized upstream error code from a failed Ark response.
 * @param response - Non-2xx Ark HTTP response.
 * @param signal - Optional request cancellation signal.
 * @returns Safe failure category, whole-request rejection evidence for video and optional upstream code.
 */
export async function readArkFailure(
  response: Response,
  signal?: AbortSignal,
): Promise<{ readonly code: ReturnType<typeof arkFailureCode>; readonly rejected: boolean; readonly providerCode?: string }> {
  try {
    const payload = parseJsonObject(await readBoundedText(response, MAX_ARK_ERROR_BYTES, signal))
    const error = extractErrorEnvelope(payload)
    const providerCode = sanitizeProviderCode(error?.code ?? error?.type)
    return {
      code: arkFailureCode(providerCode), rejected: isArkRequestRejection(response, payload, 'video'),
      ...(providerCode === undefined ? {} : { providerCode }),
    }
  } catch (error) {
    assertNotCancelled(signal, error)
    return { code: 'HUA_GEN_PROVIDER_FAILED', rejected: false }
  }
}

/**
 * @param response - Permanent Ark HTTP failure.
 * @param signal - Request cancellation signal.
 * @returns Only the safe category, even when the error body is unreadable.
 */
export async function readArkFailureCode(response: Response, signal?: AbortSignal) {
  return (await readArkFailure(response, signal)).code
}

function mapTransportFailure(error: unknown): ProviderCallerError {
  if (error instanceof ProviderCallerError) return error
  if (error instanceof HarnessError) {
    if (error.code === 'HUA_GEN_CONNECTION_MISSING') {
      return new ProviderCallerError('Volcengine Ark connection unavailable', 'HUA_GEN_CONNECTION_MISSING')
    }
    if (error.code === 'HUA_GEN_UNSUPPORTED') {
      return new ProviderCallerError('Volcengine Ark transport rejected unsupported operation', 'HUA_GEN_UNSUPPORTED')
    }
    if (error.code === 'HUA_GEN_INVALID_CONFIG') {
      return new ProviderCallerError('Volcengine Ark request configuration invalid', 'HUA_GEN_INVALID_CONFIG')
    }
  }
  return new ProviderCallerError('Volcengine Ark request failed', 'HUA_GEN_PROVIDER_RETRYABLE')
}

/**
 * Send one JSON request to a Volcengine Ark endpoint via the injected `HttpTransport`
 * and normalize all transport, HTTP, and provider-envelope failures to `HUA_GEN_*`.
 * Only a complete Seedream request rejection confirms a failed submission.
 * An unconfirmed submission must not be resubmitted automatically.
 * @param url - Validated HTTPS target URL.
 * @param body - Serializable JSON request body.
 * @param context - Runtime-neutral provider call context supplying transport, headers, and signal.
 * @returns Parsed JSON object payload, HTTP status, and optional safe request ID.
 */
export async function sendArkJsonRequest(
  url: URL,
  body: Readonly<Record<string, unknown>>,
  context: Pick<ProviderCallContext, 'transport' | 'headers' | 'signal'>,
): Promise<ArkJsonResponse> {
  assertNotCancelled(context.signal)
  const serialized = JSON.stringify(body)
  if (utf8Encoder.encode(serialized).byteLength > MAX_ARK_REQUEST_BYTES) {
    throw new ProviderCallerError('Volcengine Ark request body exceeded maximum size', 'HUA_GEN_INVALID_CONFIG')
  }

  const headers = new Headers(context.headers)
  headers.set('content-type', 'application/json')
  headers.set('accept', 'application/json')

  let response: Response
  try {
    response = await context.transport.request(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: serialized,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
  } catch (error) {
    assertNotCancelled(context.signal, error)
    throw mapTransportFailure(error)
  }

  assertNotCancelled(context.signal)
  const requestId = sanitizeRequestId(response.headers)
  const retryAfterMs = parseRetryAfterMs(response.headers)

  const limit = response.ok ? MAX_ARK_RESPONSE_BYTES : MAX_ARK_ERROR_BYTES
  const rawBody = await readBoundedText(response, limit, context.signal, requestId)
  const payload = parseJsonObject(rawBody)
  if (!response.ok || !payload || 'error' in payload || 'code' in payload) {
    const envelope = extractErrorEnvelope(payload)
    const providerCode = sanitizeProviderCode(envelope?.code ?? envelope?.type)
    const rejected = isArkRequestRejection(response, payload, 'image')
    const retryable = !rejected || response.status === 429
    const detail = providerCode === undefined ? '' : ` (${providerCode})`
    throw new ProviderCallerError(
      `Volcengine Ark returned HTTP ${response.status}${detail}`,
      retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : arkFailureCode(providerCode),
      {
        ...(rejected ? { statusCode: response.status, submissionRejected: true } : unconfirmedStatus(response)),
        ...(providerCode === undefined ? {} : { providerCode }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
      },
    )
  }
  return {
    status: response.status,
    payload,
    ...(requestId === undefined ? {} : { requestId }),
  }
}

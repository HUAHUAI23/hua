/** Runtime-neutral Volcengine Ark HTTP request/response handling and error normalization. */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ProviderCallContext } from '../index.ts'
import {
  ProviderCallerError,
  assertNotCancelled,
  parseRetryAfterMs,
  sanitizeProviderCode,
  sanitizeRequestId,
  type ProviderCallerErrorOptions,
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

const TRANSIENT_PROVIDER_ERROR = /rate[_ -]?limit|too[_ -]many|timeout|timed[_ -]out|busy|overload|temporar|unavailable|try[_ -]again|throttl|稍后|繁忙|超时/i

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

interface ArkErrorEnvelope {
  readonly code?: unknown
  readonly type?: unknown
  readonly message?: unknown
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
    // Non-JSON responses (plain-text auth errors or HTML gateway pages) are classified by HTTP status.
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : undefined
}

function extractErrorEnvelope(payload: Record<string, unknown> | undefined, ok: boolean): ArkErrorEnvelope | undefined {
  const nested = payload?.error
  if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
    return nested
  }
  if (!ok && payload !== undefined) {
    return payload
  }
  return undefined
}

function imageRefusalCode(entry: unknown): string | undefined {
  if (typeof entry !== 'object' || entry === null || !('error' in entry)) return undefined
  if (('url' in entry && entry.url != null) || ('b64_json' in entry && entry.b64_json != null)) return undefined
  const { error } = entry
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return sanitizeProviderCode(error.code)
}

/**
 * @param payload - Ark 同步生图的成功响应。
 * @param topLevelCode - 顶层错误码。
 * @returns 仅在用量和逐图结果均未指示可能已生成图片时，返回明确的拒绝码。
 */
export function imageRejectionCode(payload: Readonly<Record<string, unknown>>, topLevelCode?: string): string | undefined {
  const { data, usage } = payload
  if (typeof usage === 'object' && usage !== null && 'generated_images' in usage && usage.generated_images !== 0) {
    return undefined
  }
  if (data == null) return topLevelCode
  if (!Array.isArray(data)) return undefined
  let firstCode = topLevelCode
  for (const entry of data) {
    const code = imageRefusalCode(entry)
    if (code === undefined) return undefined
    firstCode ??= code
  }
  return firstCode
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
  truncateOnLimit: boolean,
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
          // Best-effort cancellation of oversized upstream body before throwing or truncating.
        })
        if (truncateOnLimit) {
          const remaining = maxBytes - totalBytes
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining))
            totalBytes += remaining
          }
          break
        }
        throw new ProviderCallerError('Volcengine Ark response exceeded maximum size', 'HUA_GEN_PROVIDER_RETRYABLE', {
          statusCode: response.status,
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
      statusCode: response.status,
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
 * @returns Normalized permanent failure category and optional identifier-shaped upstream code.
 */
export async function readArkFailure(
  response: Response,
  signal?: AbortSignal,
): Promise<{ readonly code: ReturnType<typeof arkFailureCode>; readonly providerCode?: string }> {
  try {
    const body = await readBoundedText(response, MAX_ARK_ERROR_BYTES, true, signal)
    const error = extractErrorEnvelope(parseJsonObject(body), false)
    const providerCode = sanitizeProviderCode(error?.code ?? error?.type)
    return {
      code: arkFailureCode(providerCode),
      ...(providerCode === undefined ? {} : { providerCode }),
    }
  } catch (error) {
    assertNotCancelled(signal, error)
    return { code: 'HUA_GEN_PROVIDER_FAILED' }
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

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function isTransientProviderError(envelope: ArkErrorEnvelope, providerCode?: string): boolean {
  const message = typeof envelope.message === 'string' ? envelope.message : ''
  return TRANSIENT_PROVIDER_ERROR.test(`${providerCode ?? ''} ${message}`)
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

  if (!response.ok) {
    const rawBody = await readBoundedText(response, MAX_ARK_ERROR_BYTES, true, context.signal, requestId)
    const payload = parseJsonObject(rawBody)
    const envelope = extractErrorEnvelope(payload, false)
    const providerCode = sanitizeProviderCode(envelope?.code ?? envelope?.type)
    const retryable = isRetryableHttpStatus(response.status)
    const options: ProviderCallerErrorOptions = {
      statusCode: response.status,
      ...(providerCode === undefined ? {} : { providerCode }),
      ...(requestId === undefined ? {} : { requestId }),
      ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
    }
    const detail = providerCode === undefined ? '' : ` (${providerCode})`
    throw new ProviderCallerError(
      `Volcengine Ark returned HTTP ${response.status}${detail}`,
      retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : arkFailureCode(providerCode),
      options,
    )
  }

  const rawBody = await readBoundedText(response, MAX_ARK_RESPONSE_BYTES, false, context.signal, requestId)
  const payload = parseJsonObject(rawBody)
  if (payload === undefined) {
    throw new ProviderCallerError('Volcengine Ark returned a non-JSON response', 'HUA_GEN_PROVIDER_RETRYABLE', {
      statusCode: response.status,
      ...(requestId === undefined ? {} : { requestId }),
    })
  }

  const nestedError = extractErrorEnvelope(payload, true)
  if (nestedError !== undefined) {
    const providerCode = imageRejectionCode(payload, sanitizeProviderCode(nestedError.code ?? nestedError.type))
    const failure = arkFailureCode(providerCode)
    const retryable = providerCode === undefined ||
      (failure === 'HUA_GEN_PROVIDER_FAILED' && isTransientProviderError(nestedError, providerCode))
    const detail = providerCode === undefined ? '' : ` (${providerCode})`
    throw new ProviderCallerError(
      `Volcengine Ark returned provider error${detail}`,
      retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : failure,
      {
        statusCode: response.status,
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

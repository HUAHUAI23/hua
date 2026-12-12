/**
 * What an upstream said when it turned a request down, made safe to show the person whose own
 * connection it was. Their upstream's words are the fastest way for them to fix their side (a
 * moderation verdict, an unopened model, a request id to quote), but the text is untrusted: it can
 * echo the key that sent it, a signed media URL from the request, or a whole web page.
 *
 * Only an upstream's answer is kept, never a transport failure, and only after redaction:
 * - the connection's own secrets, whole or in fragments, become `***`;
 * - credential-shaped text (`Bearer …`, `sk-…`, `api_key=…`, AK ids, JWTs, mixed-case tokens) too;
 * - URLs lose their query and fragment, where signatures live; data URLs lose their payload;
 * - a web page is never shown, and the rest is one line of bounded length.
 * Request ids survive on purpose: hex and UUID shapes are not treated as secrets.
 */

import { providerFailureDetails } from './model-errors'
import { REDACTION_MASK as MASK, redactUpstreamText, safeUpstreamMessage } from './upstream-redaction'

export { redactUpstreamText, safeUpstreamMessage } from './upstream-redaction'

export interface UpstreamFailureDetail {
  httpStatus?: number
  code?: string
  message?: string
  requestId?: string
}

/** The params a localized error carries for the detail; the client renders them as "upstream said". */
export interface UpstreamFailureParams extends Record<string, string | number> {}

const SAFE_CODE = /^[A-Za-z][\w.:-]{0,79}$/
const SAFE_REQUEST_ID = /^[A-Za-z0-9][\w.:/-]{5,127}$/
const REQUEST_ID_IN_TEXT = /request[\s_-]*id\s*[:=：]?\s*["']?([A-Za-z0-9][\w.:/-]{5,127})/i

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

/** The `{ error: { message } }`, `{ message }` or `{ detail }` an API answers with, if the body is JSON. */
const bodyEnvelope = (body: string): { message?: string; code?: string; requestId?: string } | undefined => {
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return undefined }
  const root = record(parsed)
  if (!root) return undefined
  const nested = record(root.error)
  const message = text(nested?.message) ?? text(root.error) ?? text(root.message) ?? text(root.msg) ?? text(root.detail)
  const codeValue = nested?.code ?? nested?.type ?? root.code ?? root.type
  const code = typeof codeValue === 'number' ? String(codeValue) : text(codeValue)
  const requestId = text(nested?.request_id) ?? text(root.request_id) ?? text(root.requestId) ?? text(root.RequestId)
  return { ...(message ? { message } : {}), ...(code ? { code } : {}), ...(requestId ? { requestId } : {}) }
}

/**
 * An error the upstream sent inside a stream it had already answered 200 to (`data: {"error":…}`).
 * The AI SDK hands it over as bare text or a bare object; wrapped, it keeps the upstream's words
 * and travels like any other failure.
 */
export class UpstreamStreamError extends Error {
  /** The upstream's own error code, read like any other provider code (diagnostics, failover). */
  readonly providerCode?: string

  constructor(readonly upstream: { message?: string | undefined; code?: string | undefined }) {
    super(upstream.message ? `The upstream failed inside the stream: ${upstream.message}` : 'The upstream failed inside the stream.')
    this.name = 'UpstreamStreamError'
    if (upstream.code && SAFE_CODE.test(upstream.code)) this.providerCode = upstream.code
  }
}

/** A stream error as something that can be thrown and read: errors stay, text and objects are wrapped. */
export const streamFailure = (value: unknown): unknown => {
  if (value instanceof Error) return value
  if (typeof value === 'string') return new UpstreamStreamError({ ...(value.trim() ? { message: value.trim() } : {}) })
  const object = record(value)
  if (!object) return new UpstreamStreamError({})
  const nested = record(object.error) ?? object
  const message = text(nested.message) ?? text(object.error)
  const codeValue = nested.code ?? nested.type
  const code = typeof codeValue === 'number' ? String(codeValue) : text(codeValue)
  return new UpstreamStreamError({ ...(message ? { message } : {}), ...(code ? { code } : {}) })
}

const streamErrorOn = (error: unknown): UpstreamStreamError | undefined => {
  for (let node: unknown = error, depth = 0; node && depth < 5; depth += 1) {
    if (node instanceof UpstreamStreamError) return node
    node = record(node)?.cause
  }
  return undefined
}

/** The first upstream sentence found on an error chain: a JSON body's message, else the error's own. */
const upstreamWords = (error: unknown): { message?: string | undefined; code?: string | undefined; requestId?: string | undefined } => {
  const seen = new Set<object>()
  const found: { message?: string | undefined; code?: string | undefined; requestId?: string | undefined } = {}
  const visit = (node: unknown, depth: number): void => {
    const value = record(node)
    if (!value || seen.has(value) || depth > 4) return
    seen.add(value)
    const body = text(value.responseBody)
    const envelope = body ? bodyEnvelope(body) : undefined
    found.message ??= envelope?.message ?? text(value.message)
    found.code ??= envelope?.code
    found.requestId ??= envelope?.requestId ?? text(value.requestId)
    for (const key of ['cause', 'lastError', 'error']) visit(value[key], depth + 1)
  }
  visit(error, 0)
  return found
}

const ownCode = (error: unknown): string | undefined => {
  const value = record(error)
  for (const candidate of [value?.providerCode, value?.code]) {
    if (typeof candidate === 'string' && SAFE_CODE.test(candidate)) return candidate
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate)
  }
  return undefined
}

/**
 * The redacted upstream answer behind `error`, or undefined when there was none: a timeout, a
 * reset or a refused connection is not the upstream speaking, and its text is ours, not theirs.
 */
export function upstreamFailureDetail(error: unknown, secrets: readonly (string | undefined)[] = []): UpstreamFailureDetail | undefined {
  const details = providerFailureDetails(error)
  const httpStatus = details.status
  if (httpStatus === undefined) {
    // No status, but the upstream did speak: an error it sent inside the stream.
    const streamed = streamErrorOn(error)
    if (!streamed) return undefined
    const message = safeUpstreamMessage(streamed.upstream.message, secrets)
    const code = streamed.upstream.code && SAFE_CODE.test(streamed.upstream.code) ? streamed.upstream.code : undefined
    return message || code ? { ...(code ? { code } : {}), ...(message ? { message } : {}) } : undefined
  }
  const words = upstreamWords(error)
  const message = safeUpstreamMessage(words.message, secrets)
  const codeCandidate = ownCode(error) ?? words.code
  const code = codeCandidate && SAFE_CODE.test(codeCandidate) ? codeCandidate : undefined
  const requestId = [details.requestId, words.requestId, REQUEST_ID_IN_TEXT.exec(words.message ?? '')?.[1]]
    .find((candidate): candidate is string => typeof candidate === 'string' && SAFE_REQUEST_ID.test(candidate))
  return {
    httpStatus,
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(requestId && !redactUpstreamText(requestId, secrets).includes(MASK) ? { requestId } : {}),
  }
}

/** The detail of a failed task result: the upstream's own code and message for a task it ran. */
export function upstreamResultDetail(
  result: { code?: string; message?: string },
  secrets: readonly (string | undefined)[] = [],
): UpstreamFailureDetail | undefined {
  const message = safeUpstreamMessage(result.message, secrets)
  const code = result.code && SAFE_CODE.test(result.code) ? result.code : undefined
  const requestId = REQUEST_ID_IN_TEXT.exec(result.message ?? '')?.[1]
  if (!message && !code) return undefined
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(requestId && SAFE_REQUEST_ID.test(requestId) && !redactUpstreamText(requestId, secrets).includes(MASK) ? { requestId } : {}),
  }
}

/** Flat params for a localized error, under names no message template uses for anything else. */
export function upstreamFailureParams(detail: UpstreamFailureDetail | undefined): UpstreamFailureParams {
  if (!detail) return {}
  return {
    ...(detail.httpStatus !== undefined ? { upstreamHttpStatus: detail.httpStatus } : {}),
    ...(detail.code ? { upstreamCode: detail.code } : {}),
    ...(detail.message ? { upstreamMessage: detail.message } : {}),
    ...(detail.requestId ? { upstreamRequestId: detail.requestId } : {}),
  }
}

/** The detail back from {@link upstreamFailureParams}, for a log line about an already classified failure. */
export function upstreamDetailFromParams(params: Record<string, unknown> | undefined): UpstreamFailureDetail | undefined {
  if (!params) return undefined
  const detail: UpstreamFailureDetail = {
    ...(typeof params.upstreamHttpStatus === 'number' ? { httpStatus: params.upstreamHttpStatus } : {}),
    ...(typeof params.upstreamCode === 'string' ? { code: params.upstreamCode } : {}),
    ...(typeof params.upstreamMessage === 'string' ? { message: params.upstreamMessage } : {}),
    ...(typeof params.upstreamRequestId === 'string' ? { requestId: params.upstreamRequestId } : {}),
  }
  return Object.keys(detail).length ? detail : undefined
}

/** The detail an error or result was tagged with by {@link withUpstreamDetail}. */
export const taggedUpstreamDetail = (value: unknown): UpstreamFailureDetail | undefined => {
  const detail = record(record(value)?.upstreamDetail)
  return detail ? detail as UpstreamFailureDetail : undefined
}

/**
 * The tagged detail anywhere on an error chain: a connection's fetch tags its redacted failure, and
 * the SDK may hand it on wrapped (a retry error's last error, a cause).
 */
export const taggedUpstreamDetailOnChain = (error: unknown): UpstreamFailureDetail | undefined => {
  const seen = new Set<object>()
  const visit = (node: unknown, depth: number): UpstreamFailureDetail | undefined => {
    const value = record(node)
    if (!value || seen.has(value) || depth > 4) return undefined
    seen.add(value)
    const own = taggedUpstreamDetail(value)
    if (own) return own
    for (const key of ['cause', 'lastError', 'error']) { const found = visit(value[key], depth + 1); if (found) return found }
    for (const entry of Array.isArray(value.errors) ? value.errors : []) { const found = visit(entry, depth + 1); if (found) return found }
    return undefined
  }
  return visit(error, 0)
}

export const withUpstreamDetail = <T>(value: T, detail: UpstreamFailureDetail | undefined): T =>
  detail && value && typeof value === 'object' ? Object.assign(value, { upstreamDetail: detail }) : value

/** One line for logs and the admin console: what failed and, when known, what the upstream said. */
export function describeUpstreamFailure(prefix: string, detail: UpstreamFailureDetail | undefined): string {
  if (!detail) return prefix
  const facts = [detail.httpStatus !== undefined ? `HTTP ${detail.httpStatus}` : undefined, detail.code].filter(Boolean).join(', ')
  // A sanitized error's own sentence is not the upstream's words; saying it twice adds nothing.
  const words = detail.message && detail.message.replace(/\.$/, '') !== prefix.replace(/\.$/, '') ? `: ${detail.message}` : ''
  return `${prefix}${facts ? ` (${facts})` : ''}${words}`
}

/** Runtime-neutral provider caller errors and cancellation/header helpers normalized to `HUA_GEN_*`. */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable generation error codes produced by runtime-neutral provider callers. */
export const PROVIDER_ERROR_CODES = [
  'HUA_GEN_INVALID_CONFIG',
  'HUA_GEN_CONNECTION_MISSING',
  'HUA_GEN_UNSUPPORTED',
  'HUA_GEN_PROVIDER_RETRYABLE',
  'HUA_GEN_PROVIDER_FAILED',
  'HUA_GEN_CONTENT_REJECTED',
  'HUA_GEN_REAL_PERSON_REJECTED',
] as const

/** Machine-routable error code emitted by provider callers. */
export type ProviderErrorCode = typeof PROVIDER_ERROR_CODES[number]

/** Structured diagnostic metadata attached to {@link ProviderCallerError}. */
export interface ProviderCallerErrorOptions extends ErrorOptions {
  /** The complete response explicitly declined the entire submission. */
  readonly submissionRejected?: true
  /** HTTP status code returned by the upstream endpoint, when available. */
  readonly statusCode?: number
  /** Safe, identifier-only upstream error code (never free-form body text). */
  readonly providerCode?: string
  /** Upstream request identifier from response headers, when safe to store. */
  readonly requestId?: string
  /** Retry delay parsed from an upstream `Retry-After` header, in milliseconds. */
  readonly retryAfterMs?: number
}

/** Provider call failure with a stable `HUA_GEN_*` code and secret-free diagnostics. */
export class ProviderCallerError extends HarnessError {
  override readonly code: ProviderErrorCode
  readonly submissionRejected?: true
  readonly statusCode?: number
  readonly providerCode?: string
  readonly requestId?: string
  readonly retryAfterMs?: number

  /**
   * @param message - Safe diagnostic without secrets, prompts, or raw upstream bodies.
   * @param code - Normalized `HUA_GEN_*` failure class.
   * @param options - Optional safe metadata such as HTTP status, provider code, request ID, or retry delay.
   */
  constructor(message: string, code: ProviderErrorCode, options?: ProviderCallerErrorOptions) {
    super(message, code, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProviderCallerError'
    this.code = code
    if (options?.submissionRejected) this.submissionRejected = true
    if (options?.statusCode !== undefined) this.statusCode = options.statusCode
    if (options?.providerCode !== undefined) this.providerCode = options.providerCode
    if (options?.requestId !== undefined) this.requestId = options.requestId
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

const SAFE_PROVIDER_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/
const MAX_RETRY_AFTER_MS = 600_000

function isTimeoutError(value: unknown): boolean {
  return value instanceof Error && value.name === 'TimeoutError'
}

function isAbortError(value: unknown): boolean {
  return value instanceof Error && value.name === 'AbortError'
}

/**
 * Propagate caller cancellation as `AbortError` and timeouts as `HUA_GEN_PROVIDER_RETRYABLE`.
 * @param signal - Optional cancellation signal for the current operation.
 * @param error - Optional error thrown while awaiting transport or body decoding.
 */
export function assertNotCancelled(signal?: AbortSignal, error?: unknown): void {
  if (signal?.aborted === true) {
    if (isTimeoutError(signal.reason)) {
      throw new ProviderCallerError('Provider request timed out', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    throw new DOMException('Provider request cancelled', 'AbortError')
  }
  if (isTimeoutError(error)) {
    throw new ProviderCallerError('Provider request timed out', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  if (isAbortError(error)) {
    throw new DOMException('Provider request cancelled', 'AbortError')
  }
}

/**
 * Keep only short identifier-shaped upstream codes so raw error prose never leaks into diagnostics.
 * @param value - Candidate upstream error code or type field.
 * @returns Trimmed identifier string, or `undefined` if unsafe or absent.
 */
export function sanitizeProviderCode(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return SAFE_PROVIDER_CODE.test(trimmed) ? trimmed : undefined
}

/**
 * Extract a safe request identifier from standard Volcengine / HTTP tracing headers.
 * @param headers - Upstream HTTP response headers.
 * @returns Sanitized request identifier, or `undefined` if absent or malformed.
 */
export function sanitizeRequestId(headers: Headers): string | undefined {
  const raw = headers.get('x-request-id') ?? headers.get('x-tt-logid') ?? headers.get('request-id')
  if (raw === null) return undefined
  const trimmed = raw.trim()
  return SAFE_REQUEST_ID.test(trimmed) ? trimmed : undefined
}

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into bounded milliseconds.
 * @param headers - Upstream HTTP response headers.
 * @param nowMs - Reference clock in Unix milliseconds for HTTP-date headers.
 * @returns Non-negative retry delay in milliseconds, or `undefined` if absent or invalid.
 */
export function parseRetryAfterMs(headers: Headers, nowMs: number = Date.now()): number | undefined {
  const raw = headers.get('retry-after')?.trim()
  if (!raw) return undefined
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isSafeInteger(seconds)) return undefined
    return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS)
  }
  const timestamp = Date.parse(raw)
  if (!Number.isFinite(timestamp)) return undefined
  return Math.min(Math.max(0, timestamp - nowMs), MAX_RETRY_AFTER_MS)
}

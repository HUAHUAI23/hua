/**
 * Classifies a failed provider call. An HTTP answer proves the provider saw the request and turned
 * it down, so the task can fail with a reason the user can act on. A transport failure (reset,
 * timeout, DNS) proves nothing about whether a paid generation started.
 */

import { contentRejectionCode, realPersonRejectionCode } from '@mina/i18n'

import { finalModelFailure, providerFailureDetails } from '../../lib/ai/model-errors'
import { modelFailureDiagnostics } from '../../lib/ai/call-diagnostics'

/** Upstream codes are only kept when they look like identifiers, never as free text. */
const SAFE_PROVIDER_CODE = /^[A-Za-z][\w.-]{0,79}$/

// Volcengine names first, then OpenAI's and 蘑菇云's snake_case codes for the same conditions.
const QUOTA_CODE = /^(?:SetLimitExceeded|QuotaExceeded|AccountOverdue|insufficient_quota|billing_hard_limit_reached|insufficient_balance|quota_exceeded)/i
const MODEL_UNAVAILABLE_CODE = /^(?:ModelNotOpen|InvalidEndpointOrModel|model_not_found|model_not_allowed|model_not_visible|endpoint_not_configured|model_endpoint_mismatch)/i

export const providerHttpStatus = (error: unknown): number | undefined => {
  if (!error || typeof error !== 'object' || !('statusCode' in error) || typeof error.statusCode !== 'number') return undefined
  return error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : undefined
}

/** `providerCode` survives BYOK sanitization; system-credential errors still carry the raw `code`. */
export const providerErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object') return undefined
  const value = error as { providerCode?: unknown; code?: unknown; name?: unknown }
  for (const candidate of [value.providerCode, value.code]) {
    if (typeof candidate === 'string' && SAFE_PROVIDER_CODE.test(candidate)) return candidate
  }
  return value.name === 'TimeoutError' ? 'TimeoutError' : undefined
}

/**
 * An unpaid or exhausted account, told by its code or its wording (`account is in arrears`), so it is
 * never mistaken for a bad key. A sanitized BYOK error keeps this verdict without the wording.
 */
export const isProviderQuotaExhausted = (error: unknown): boolean =>
  providerFailureDetails(error).permanentCode === 'AI_PROVIDER_QUOTA_EXHAUSTED'

export const providerRejectionCode = (status: number, providerCode?: string, quotaExhausted = false): string => {
  const contentCode = providerCode ? realPersonRejectionCode(providerCode) ?? contentRejectionCode(providerCode) : undefined
  if (contentCode) return contentCode
  if (quotaExhausted || status === 402 || (providerCode && QUOTA_CODE.test(providerCode))) return 'PROVIDER_QUOTA_EXCEEDED'
  if ((providerCode && MODEL_UNAVAILABLE_CODE.test(providerCode)) || status === 404) return 'PROVIDER_MODEL_UNAVAILABLE'
  const root = finalModelFailure({ statusCode: status, providerCode })?.code
  if (root === 'AI_PROVIDER_QUOTA_EXHAUSTED') return 'PROVIDER_QUOTA_EXCEEDED'
  if (root === 'AI_MODEL_INVALID') return 'PROVIDER_MODEL_UNAVAILABLE'
  if (status === 401 || status === 403) return 'PROVIDER_AUTH_FAILED'
  if (status === 429) return 'PROVIDER_RATE_LIMITED'
  if (status === 408 || status === 504) return 'PROVIDER_TIMEOUT'
  if (status >= 500) return 'PROVIDER_UNAVAILABLE'
  return 'PROVIDER_FAILED'
}

/** Shared root-cause evidence complements the task's public domain code.
 * Observation never grants permission to resend an uncertain paid request. */
export const providerFailureDiagnostics = (error: unknown): Record<string, unknown> => {
  const httpStatus = providerHttpStatus(error)
  const providerCode = providerErrorCode(error)
  const route = error && typeof error === 'object' && 'route' in error ? routeDiagnostics(error.route) : undefined
  return {
    ...modelFailureDiagnostics(error),
    normalizedErrorCode: finalModelFailure(error)?.code ?? 'AI_PROVIDER_REQUEST_FAILED',
    ...(httpStatus ? { providerHttpStatus: httpStatus } : {}),
    ...(providerCode ? { providerErrorCode: providerCode } : {}),
    ...(route ? { route } : {}),
  }
}

/** The channel a failed submission ended on, as `ProviderRouter` attached it; opaque ids only. */
const routeDiagnostics = (value: unknown): { channel: string; failovers: number } | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const { channel, failovers } = value as { channel?: unknown; failovers?: unknown }
  return typeof channel === 'string' && /^[\w:.-]{1,200}$/.test(channel) && typeof failovers === 'number'
    ? { channel, failovers }
    : undefined
}

// Our own deadlines ('AI_PROVIDER_TIMEOUT' from the pinned transport, 'TimeoutError' from fetch) and the socket's.
const TIMEOUT_CODES = new Set(['AI_PROVIDER_TIMEOUT', 'TimeoutError', 'ETIMEDOUT'])

/**
 * The provider never answered before the deadline. An HTTP 408/504 is an answer and is classified
 * by `providerRejectionCode` instead.
 */
export const isProviderRequestTimeout = (error: unknown): boolean => {
  if (providerHttpStatus(error) !== undefined) return false
  const code = providerErrorCode(error)
  return code !== undefined && TIMEOUT_CODES.has(code)
}

/**
 * How far the provider's answer had got when our deadline expired, as the pinned transport records
 * it: when its headers arrived (absent: never) and how many body bytes followed.
 */
export interface ProviderResponseProgress {
  headersAfterMs?: number
  bytesReceived: number
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export const providerResponseProgress = (error: unknown): ProviderResponseProgress | undefined => {
  const value = error && typeof error === 'object' && 'responseProgress' in error ? error.responseProgress : undefined
  if (!value || typeof value !== 'object') return undefined
  const { headersAfterMs, bytesReceived } = value as { headersAfterMs?: unknown; bytesReceived?: unknown }
  if (!count(bytesReceived)) return undefined
  return { bytesReceived, ...(count(headersAfterMs) ? { headersAfterMs } : {}) }
}

/**
 * Records the deadline that expired, so the failure can say how long the provider was given, and
 * carries over how far the answer had got from the original error when `error` replaces it (a
 * personal connection's failure is rebuilt without the original's properties).
 */
export const withRequestTimeout = <T>(error: T, timeoutMs: number | undefined, source: unknown = error): T => {
  if (timeoutMs === undefined || !error || typeof error !== 'object') return error
  const progress = providerResponseProgress(source)
  return Object.assign(error, { requestTimeoutMs: timeoutMs, ...(progress ? { responseProgress: progress } : {}) })
}

export const providerRequestTimeoutMs = (error: unknown): number | undefined =>
  error && typeof error === 'object' && 'requestTimeoutMs' in error && typeof error.requestTimeoutMs === 'number'
    ? error.requestTimeoutMs
    : undefined

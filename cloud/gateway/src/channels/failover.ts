/** Operator faults need a configuration change. The rest clear without intervention. */
export type ChannelFault = 'auth' | 'quota' | 'not_found' | 'rate_limited' | 'unavailable'

/**
 * Only `declined` permits another channel: the provider refused before generating, or nothing was sent.
 * `rejected` is about the request itself. `unknown` may have been accepted and charged.
 */
export type SubmissionFailure =
  | { kind: 'declined'; fault: ChannelFault; retryAfterMs?: number }
  | { kind: 'rejected' }
  | { kind: 'unknown'; fault?: ChannelFault }

/** Fields shared by ProviderCallerError and transport errors. Any of them may be missing or malformed. */
type Failure = { name?: unknown; code?: unknown; statusCode?: unknown; providerCode?: unknown; retryAfterMs?: unknown }

// Raised before any request byte reaches the provider.
const notSent = new Set([
  'HUA_GEN_CONNECTION_MISSING', 'ECONNREFUSED', 'ConnectionRefused', 'ENOTFOUND', 'EAI_AGAIN', 'FailedToOpenSocket',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
])
const requestFault = new Set([
  'HUA_GEN_CONTENT_REJECTED', 'HUA_GEN_REAL_PERSON_REJECTED', 'HUA_GEN_INVALID_CONFIG', 'HUA_GEN_UNSUPPORTED',
])
const exhausted = /quota|balance|arrears|overdue/i

/** Classify an error raised before the provider returned a task ID or any output. */
export function classifyFailure(error: unknown): SubmissionFailure {
  const { name, code, statusCode: status, providerCode, retryAfterMs }: Failure =
    typeof error === 'object' && error !== null ? error : {}
  if (typeof code === 'string') {
    if (requestFault.has(code)) return { kind: 'rejected' }
    if (notSent.has(code)) return { kind: 'declined', fault: 'unavailable' }
  }
  const decline = (fault: ChannelFault): SubmissionFailure => ({
    kind: 'declined', fault,
    ...(typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? { retryAfterMs } : {}),
  })
  const unpaid = typeof providerCode === 'string' && exhausted.test(providerCode)
  switch (status) {
    case 401: return decline('auth')
    case 402: return decline('quota')
    case 403: return decline(unpaid ? 'quota' : 'auth')
    case 404: return decline('not_found')
    case 429: return decline(unpaid ? 'quota' : 'rate_limited')
    // A conflict can mean an earlier delivery of this submission was accepted.
    case 409: return { kind: 'unknown' }
    case 408: return { kind: 'unknown', fault: 'unavailable' }
  }
  if (typeof status === 'number' && status >= 400 && status < 500) return { kind: 'rejected' }
  // Stopping our own request says nothing about the channel's health.
  return name === 'AbortError' ? { kind: 'unknown' } : { kind: 'unknown', fault: 'unavailable' }
}

/** Base cooldown per fault. `max` bounds a provider's Retry-After. */
export type Cooldowns = Readonly<Record<ChannelFault | 'max', number>>

export const defaultCooldowns: Cooldowns = {
  auth: 600_000, quota: 600_000, not_found: 600_000, rate_limited: 30_000, unavailable: 15_000, max: 86_400_000,
}

/** Retry-After replaces the base for transient faults and can only extend it for operator faults. */
export function cooldownMs(fault: ChannelFault, retryAfterMs: number | undefined, cooldowns: Cooldowns) {
  const base = cooldowns[fault]
  const transient = fault === 'rate_limited' || fault === 'unavailable'
  return Math.min(cooldowns.max, transient ? retryAfterMs ?? base : Math.max(base, retryAfterMs ?? 0))
}

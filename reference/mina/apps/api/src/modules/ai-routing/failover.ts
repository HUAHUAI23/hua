/**
 * Shared channel fault rules. Explicit refusals and failures before connecting can select another
 * channel. A timeout or reset does not prove rejection. LLM routing additionally blocks 5xx that
 * could have followed dispatch of a paid generation.
 */
import { contentRejectionCode } from '@mina/i18n'

import { knownModelFailure, providerFailureDetails } from '../../lib/ai/model-errors'

export type ChannelFault = 'auth' | 'quota' | 'not_found' | 'endpoint' | 'rate_limited' | 'unavailable'

export interface ChannelFailure {
  fault: ChannelFault
  /** The upstream's own `Retry-After`, when it sent one. */
  retryAfterMs?: number
  /** HTTP status of the upstream answer, for diagnostics. */
  status?: number
}

// Errors that are raised before a single byte reached the upstream.
const NOT_CONNECTED_CODES = new Set(['ECONNREFUSED', 'ConnectionRefused', 'ENOTFOUND', 'EAI_AGAIN', 'FailedToOpenSocket', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'])
const SAFE_CODE = /^[A-Za-z][\w.-]{0,79}$/

const codesOf = (error: unknown): string[] => {
  const codes: string[] = []
  let node: unknown = error
  for (let depth = 0; node && typeof node === 'object' && depth < 4; depth += 1) {
    const value = node as { code?: unknown; providerCode?: unknown; cause?: unknown }
    for (const candidate of [value.code, value.providerCode]) if (typeof candidate === 'string') codes.push(candidate)
    node = value.cause
  }
  return codes
}

const statusOf = (error: unknown): number | undefined => {
  const status = providerFailureDetails(error).status
  return status !== undefined && status >= 400 && status <= 599 ? status : undefined
}

/**
 * The channel's fault when another channel may take the request, otherwise `undefined`. A request
 * the upstream rejected for its content or size is not a channel fault: every channel would reject it.
 */
export const channelFailure = (error: unknown): ChannelFailure | undefined => {
  if (!error || typeof error !== 'object') return undefined
  const codes = codesOf(error)
  if (knownModelFailure(error)?.details.requestOutcome === 'not_sent') return { fault: 'unavailable' }
  // ProviderRequestNotSentError and the BYOK credential errors are matched by name and code so
  // this kernel stays free of the task and credential modules it serves.
  if ((error as { name?: unknown }).name === 'ProviderRequestNotSentError') {
    return codes.includes('PROVIDER_NOT_CONFIGURED') ? { fault: 'unavailable' } : undefined
  }
  if (codes.includes('AI_CREDENTIAL_INVALID')) return { fault: 'auth', status: 401 }
  // A web page instead of an API answer: nothing was generated, and the address is this channel's.
  if (codes.includes('AI_PROVIDER_ENDPOINT_INVALID')) return { fault: 'endpoint' }
  if (codes.some(code => NOT_CONNECTED_CODES.has(code))) return { fault: 'unavailable' }
  const status = statusOf(error)
  // The upstream said it was too busy to take the request: another channel may, with or without a status.
  const declined = providerFailureDetails(error)
  if (declined.upstreamDeclined && (status === undefined || status >= 500)) {
    const retryAfterMs = declined.retryAfterMs
    return { fault: 'unavailable', ...(status !== undefined ? { status } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }
  }
  if (status === undefined) return undefined
  // A gateway timeout does not establish that the generation was rejected or unbilled.
  if (status === 408 || status === 504) return undefined
  if (codes.some(code => SAFE_CODE.test(code) && contentRejectionCode(code))) return undefined
  const details = providerFailureDetails(error)
  if (details.permanentCode === 'AI_CONTEXT_TOO_LARGE') return undefined
  const retry = details.retryAfterMs !== undefined ? { retryAfterMs: details.retryAfterMs } : {}
  if (details.permanentCode === 'AI_PROVIDER_QUOTA_EXHAUSTED') return { fault: 'quota', status, ...retry }
  if (status === 401 || status === 403) return { fault: 'auth', status }
  if (status === 404) return { fault: 'not_found', status }
  if (status === 429) return { fault: 'rate_limited', status, ...retry }
  if (status >= 500) return { fault: 'unavailable', status, ...retry }
  return undefined
}

const UNSETTLED_CODES = new Set(['AI_PROVIDER_TIMEOUT', 'TimeoutError', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ConnectionClosed'])

/**
 * What a failure says about the channel's health, which is a wider question than failover: a
 * timeout or a dropped connection must not be retried elsewhere, but it does make this channel a
 * worse first choice for the next request.
 */
export const channelHealthFailure = (error: unknown): ChannelFailure | undefined => {
  const failure = channelFailure(error)
  if (failure) return failure
  if (!error || typeof error !== 'object') return undefined
  const known = knownModelFailure(error)
  if (known?.code === 'AI_PROVIDER_NETWORK' || known?.code === 'AI_PROVIDER_TIMEOUT') return { fault: 'unavailable' }
  // An outage the upstream reported inside a stream it had already answered (no status to go by).
  const messageCode = providerFailureDetails(error).messageCode
  if (messageCode === 'AI_PROVIDER_UNAVAILABLE' || messageCode === 'AI_OUTPUT_INTERRUPTED') return { fault: 'unavailable' }
  if ((error as { name?: unknown }).name === 'TimeoutError' || codesOf(error).some(code => UNSETTLED_CODES.has(code))) {
    return { fault: 'unavailable' }
  }
  return undefined
}

/** The stable code a channel's last failure is shown under in the console. */
export const channelFaultCode = (failure: ChannelFailure): string => ({
  auth: 'PROVIDER_AUTH_FAILED',
  quota: 'PROVIDER_QUOTA_EXCEEDED',
  not_found: 'PROVIDER_MODEL_UNAVAILABLE',
  endpoint: 'PROVIDER_ENDPOINT_INVALID',
  rate_limited: 'PROVIDER_RATE_LIMITED',
  unavailable: 'PROVIDER_UNAVAILABLE',
} as const)[failure.fault]

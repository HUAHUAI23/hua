/** Creates stable HTTP errors for BYOK configuration and platform policy failures. */
import type { ApiErrorMessageKey } from '@mina/i18n'
import { HttpError } from '../../lib/http/http-error'
import { providerFailureDetails } from '../../lib/ai/model-errors'
import { inheritFailureIdentity } from '../../lib/ai/failure-identity'

const endpointMessages = {
  invalid: 'api_error_ai_endpoint_invalid',
  https: 'api_error_ai_endpoint_https',
  port: 'api_error_ai_endpoint_port',
  credentials: 'api_error_ai_endpoint_credentials',
  private: 'api_error_ai_endpoint_private',
  dns: 'api_error_ai_endpoint_dns',
  redirect: 'api_error_ai_endpoint_redirect',
} as const satisfies Record<string, ApiErrorMessageKey>
export type CredentialEndpointReason = keyof typeof endpointMessages

export const credentialError = {
  featureDisabled: () => new HttpError(404, 'AI_CREDENTIALS_DISABLED', 'AI credential management is disabled.'),
  notFound: () => new HttpError(404, 'AI_CREDENTIAL_NOT_FOUND', 'AI credential was not found.'),
  missing: () => new HttpError(422, 'AI_CREDENTIAL_MISSING', 'No active AI credential is selected.'),
  invalid: () => new HttpError(422, 'AI_CREDENTIAL_INVALID', 'The selected AI credential is invalid.'),
  retired: () => new HttpError(409, 'AI_CREDENTIAL_RETIRED', 'The selected AI credential is retired.'),
  revoked: () => new HttpError(409, 'AI_CREDENTIAL_REVOKED', 'The selected AI credential version is revoked.'),
  providerMismatch: () => new HttpError(422, 'AI_CREDENTIAL_PROVIDER_MISMATCH', 'The selected AI credential cannot serve this provider.'),
  modelMismatch: () => new HttpError(422, 'AI_CREDENTIAL_MODEL_MISMATCH', 'The selected AI credential cannot serve this model.'),
  settingConflict: () => new HttpError(409, 'AI_CREDENTIAL_SETTING_CONFLICT', 'The AI credential setting changed. Reload and try again.'),
  revokedKey: () => new HttpError(409, 'AI_CREDENTIAL_REVOKED', { messageKey: 'api_error_ai_credential_revoked_key', fallbackMessage: 'This key was revoked. Enter the key again to use this connection.' }),
  activeDelete: () => new HttpError(409, 'AI_CREDENTIAL_IN_USE', { messageKey: 'api_error_ai_credential_in_use', fallbackMessage: 'Choose another service before deleting this connection.' }),
  verificationRateLimited: () => new HttpError(429, 'AI_CREDENTIAL_VERIFY_RATE_LIMITED', 'Credential verification is temporarily rate limited.'),
  endpointRejected: (reason: CredentialEndpointReason = 'invalid') => new HttpError(422, 'AI_CREDENTIAL_ENDPOINT_REJECTED', { fallbackMessage: `The service address was rejected: ${reason}.`, messageKey: endpointMessages[reason], params: { reason } }),
  keyRequired: () => new HttpError(422, 'AI_CREDENTIAL_KEY_REQUIRED', { fallbackMessage: 'Enter the key again to use an address of your own.', messageKey: 'api_error_ai_credential_key_required' }),
  endpointPathsWithoutAddress: () => new HttpError(422, 'AI_CREDENTIAL_ENDPOINT_REJECTED', { fallbackMessage: 'Custom request paths need the relay address they belong to.', messageKey: 'api_error_ai_endpoint_paths_without_address' }),
  systemDisabled: () => new HttpError(503, 'AI_SYSTEM_CREDENTIALS_DISABLED', 'Platform AI credentials are disabled.'),
  platformConflict: () => new HttpError(409, 'PLATFORM_SETTINGS_CONFLICT', 'Platform AI settings changed. Reload and try again.'),
  platformNotReady: () => new HttpError(409, 'PLATFORM_AI_NOT_READY', 'Some accounts are not ready to use only their own credentials.'),
}

export const CREDENTIAL_PROVIDER_FAILURE_MESSAGE = 'The user-configured AI provider request failed.'

/** Preserves retry classification without retaining an untrusted upstream response body/message. */
export const sanitizedCredentialProviderError = (statusCode: number, error?: unknown): Error & {
  status: number
  statusCode: number
  providerCode?: string
} => inheritFailureIdentity(error, Object.assign(new Error(CREDENTIAL_PROVIDER_FAILURE_MESSAGE), {
  status: statusCode,
  statusCode,
  ...providerFailureDetails(error),
}))

/** Stable diagnostics only; never surface an upstream body, URL, secret, or raw exception. */
export function credentialVerificationFailure(error: unknown): string {
  if (error instanceof HttpError && error.code === 'AI_CREDENTIAL_ENDPOINT_REJECTED') {
    const reason = String(error.params?.reason ?? 'invalid')
    if (Object.hasOwn(endpointMessages, reason)) return `AI_ENDPOINT_${reason.toUpperCase()}`
  }
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  if (code === 'AI_PROVIDER_TIMEOUT' || code === 'ETIMEDOUT' || (error instanceof Error && error.name === 'TimeoutError')) return 'AI_PROVIDER_TIMEOUT'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'AI_ENDPOINT_DNS'
  if (code.startsWith('CERT_') || code.startsWith('ERR_TLS_') || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') return 'AI_PROVIDER_TLS_FAILED'
  return 'AI_PROVIDER_UNAVAILABLE'
}

/**
 * What an upstream's refusal says about the account connection that sent it, if anything lasting:
 * a key out of quota or barred from the model answers every request the same way until the author
 * acts. Rate limits and outages pass on their own and are not the connection's state.
 */
export function connectionRejectionCode(statusCode: number, responseBody: string): string | undefined {
  const { permanentCode } = providerFailureDetails({ statusCode, responseBody })
  return permanentCode === 'AI_PROVIDER_QUOTA_EXHAUSTED' ? 'AI_PROVIDER_QUOTA_EXHAUSTED'
    : permanentCode === 'AI_PROVIDER_ACCESS_DENIED' ? 'AI_PROVIDER_PERMISSION_DENIED'
      : undefined
}

/**
 * Shows a lasting refusal on the connection, where its owner looks, instead of only on each failed
 * draft. The key stays usable: the next success clears it. The caller still reads the response.
 */
export async function reportConnectionRejection(
  observer: { reportFailure?(versionId: string, errorCode: string): Promise<void> } | undefined,
  versionId: string,
  response: Response,
): Promise<void> {
  if (response.ok || !observer?.reportFailure) return
  const body = await response.clone().text().catch(() => '')
  const code = connectionRejectionCode(response.status, body.slice(0, 16_384))
  if (code) await observer.reportFailure(versionId, code).catch(() => undefined)
}

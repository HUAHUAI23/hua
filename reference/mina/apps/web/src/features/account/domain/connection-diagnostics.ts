import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * The relay answered but lists no models: the key could not be checked in advance. A note, not a
 * failure; the first successful generation clears it.
 */
export const MODELS_UNLISTED = 'AI_PROVIDER_MODELS_UNLISTED'
export const AUTH_UNVERIFIED = 'AI_PROVIDER_AUTH_UNVERIFIED'
export const isConnectionNotice = (code: string | undefined): boolean => code === MODELS_UNLISTED || code === AUTH_UNVERIFIED
export function connectionDiagnostic(code: string | undefined, m: WebMessages): string {
  switch (code) {
    case 'AI_ENDPOINT_INVALID': return m.api_error_ai_endpoint_invalid()
    case 'AI_ENDPOINT_HTTPS': return m.api_error_ai_endpoint_https()
    case 'AI_ENDPOINT_PORT': return m.api_error_ai_endpoint_port()
    case 'AI_ENDPOINT_CREDENTIALS': return m.api_error_ai_endpoint_credentials()
    case 'AI_ENDPOINT_PRIVATE': return m.api_error_ai_endpoint_private()
    case 'AI_ENDPOINT_DNS': return m.api_error_ai_endpoint_dns()
    case 'AI_ENDPOINT_REDIRECT': return m.api_error_ai_endpoint_redirect()
    case 'AI_PROVIDER_AUTH_FAILED': return m.ai_test_auth_failed()
    case 'AI_PROVIDER_PERMISSION_DENIED': return m.ai_test_permission_denied()
    case 'AI_PROVIDER_QUOTA_EXHAUSTED': return m.ai_test_quota_exhausted()
    case 'AI_PROVIDER_MODELS_NOT_FOUND': return m.ai_test_models_not_found()
    case MODELS_UNLISTED: return m.ai_test_models_unlisted()
    case AUTH_UNVERIFIED: return m.ai_test_auth_unverified?.() ?? m.ai_test_unavailable()
    case 'AI_PROVIDER_PATH_NOT_FOUND': return m.ai_test_path_not_found()
    case 'AI_PROVIDER_RATE_LIMITED': return m.ai_test_rate_limited()
    case 'AI_PROVIDER_SERVER_ERROR': return m.ai_test_server_error()
    case 'AI_PROVIDER_ENDPOINT_INVALID': return m.ai_test_endpoint_invalid()
    case 'AI_PROVIDER_INVALID_RESPONSE': return m.ai_test_invalid_response()
    case 'AI_PROVIDER_INVALID_CHAT_RESPONSE': return m.ai_test_invalid_chat_response?.() ?? m.ai_test_unavailable()
    case 'AI_PROVIDER_CHAT_NOT_FOUND': return m.ai_test_chat_not_found?.() ?? m.ai_test_unavailable()
    case 'AI_PROVIDER_REQUEST_REJECTED': return m.ai_test_request_rejected()
    case 'AI_PROVIDER_TIMEOUT': return m.ai_test_timeout()
    case 'AI_PROVIDER_CHAT_AUTH_TIMEOUT': return m.ai_test_chat_auth_timeout()
    case 'AI_PROVIDER_MODELS_TIMEOUT': return m.ai_test_models_timeout()
    case 'AI_PROVIDER_MODELS_AUTH_TIMEOUT': return m.ai_test_models_auth_timeout()
    case 'AI_PROVIDER_TLS_FAILED': return m.ai_test_tls_failed()
    default: return m.ai_test_unavailable()
  }
}

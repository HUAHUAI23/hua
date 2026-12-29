import type { ContentfulStatusCode } from 'hono/utils/http-status'

export type AuthErrorCode =
  | 'HUA_AUTH_BAD_REQUEST'
  | 'HUA_AUTH_SMS_UNAVAILABLE'
  | 'HUA_AUTH_SMS_INVALID'
  | 'HUA_AUTH_DEVICE_DENIED'
  | 'HUA_AUTH_DEVICE_EXPIRED'
  | 'HUA_AUTH_DEVICE_INVALID'
  | 'HUA_AUTH_CODE_INVALID'
  | 'HUA_AUTH_CODE_USED'
  | 'HUA_AUTH_PKCE_INVALID'
  | 'HUA_AUTH_CREDENTIALS_INVALID'
  | 'HUA_AUTH_REFRESH_INVALID'
  | 'HUA_AUTH_TOKEN_INVALID'
  | 'HUA_AUTH_RATE_LIMITED'
  | 'HUA_AUTH_RATE_LIMIT_UNAVAILABLE'
  | 'HUA_AUTH_ACCOUNT_UNAVAILABLE'

/** Expected authentication failure with a stable API code and HTTP status. */
export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    readonly status: ContentfulStatusCode,
    message: string,
    readonly retryable = false,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

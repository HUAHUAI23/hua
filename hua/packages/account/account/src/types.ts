/** Stable account failures safe for the Client. */
export type AccountErrorCode = 'HUA_ACCOUNT_UNAVAILABLE' | 'HUA_ACCOUNT_PROTOCOL_ERROR' | 'HUA_ACCOUNT_KEYCHAIN_ERROR' | 'HUA_ACCOUNT_LOGIN_EXPIRED' | 'HUA_ACCOUNT_NOT_SIGNED_IN'

/** `not-connected` means this build ships without a cloud environment, so the phase never changes and nothing is requested. */
export type AccountPhase = 'not-connected' | 'loading' | 'signed-out' | 'authorizing' | 'signed-in' | 'offline' | 'error'
export interface AccountSnapshot {
  readonly web?: true
  readonly phase: AccountPhase
  readonly user: { readonly id: string; readonly displayName: string } | null
  readonly accountId: string | null
  readonly tier: string | null
  readonly login: { readonly id: string; readonly userCode: string; readonly verifyUrl: string; readonly expiresAt: number } | null
  readonly error: 'network' | 'protocol' | 'keychain' | 'expired' | 'denied' | 'revoke' | null
}

/** Plaintext passed only through the private Desktop secure-storage channel. */
export interface SavedIdentity {
  readonly userId: string
  readonly accountId: string
}

/** A rotated token can arrive before the first successful /me response. */
export interface RefreshRecord {
  readonly version: 1
  readonly environment: string
  readonly refreshToken: string
  readonly identity: SavedIdentity | null
}

/** Decode CLD-0 base64url tokens and versioned records without treating damaged JSON as a token. */
export function decodeRecord(value: string, environment: string): RefreshRecord {
  if (/^[A-Za-z0-9_-]{32,256}$/u.test(value)) return { version: 1, environment, refreshToken: value, identity: null }
  const record: unknown = JSON.parse(value)
  if (isObject(record) && record.version === 1 && typeof record.environment === 'string'
    && typeof record.refreshToken === 'string' && record.refreshToken.length >= 32 && record.refreshToken.length <= 256) {
    const { identity, refreshToken, environment } = record
    if (identity === null) return { version: 1, environment, refreshToken, identity }
    if (isObject(identity) && validId(identity.userId) && validId(identity.accountId)) {
      return { version: 1, environment, refreshToken, identity: { userId: identity.userId, accountId: identity.accountId } }
    }
  }
  throw new Error('Invalid account secure record')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Profile and stored identities must include both IDs. */
export function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** A refresh may rotate credentials but cannot switch users or accounts. */
export function sameIdentity(left: SavedIdentity, right: SavedIdentity): boolean {
  return left.userId === right.userId && left.accountId === right.accountId
}

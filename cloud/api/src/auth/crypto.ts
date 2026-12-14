import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Creates a high-entropy opaque token encoded for JSON and URLs. */
export function createOpaqueToken(byteCount = 32): string {
  return randomBytes(byteCount).toString('base64url')
}

/** Stores opaque credentials as SHA-256 digests so database disclosure does not reveal usable tokens. */
export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Creates a uniformly distributed eight-character code without ambiguous characters. */
export function createUserCode(): string {
  const bytes = randomBytes(8)
  const value = Array.from(bytes, byte => USER_CODE_ALPHABET[byte & 31]).join('')
  return `${value.slice(0, 4)}-${value.slice(4)}`
}

/** Computes the RFC 7636 S256 value for a PKCE verifier. */
export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

/** Compares PKCE challenges without returning a byte-by-byte timing signal. */
export function matchesPkceChallenge(verifier: string, challenge: string): boolean {
  const actual = Buffer.from(pkceS256(verifier), 'ascii')
  const expected = Buffer.from(challenge, 'ascii')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

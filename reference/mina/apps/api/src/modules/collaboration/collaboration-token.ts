import { createHash, randomBytes } from 'node:crypto'

/** High-entropy opaque bearer token for a share link. Returned to the creator once. */
export const createInviteToken = (): string => randomBytes(32).toString('base64url')

/** Only the hash is persisted; accept looks up by hash, mirroring session tokens. */
export const hashInviteToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex')

import type { AdminImpersonationGrant } from '@mina/contracts/modules/admin'

export interface CreateImpersonationGrantRecord {
  createdByUserId: string
  expiresAt: string
  id: string
  now: string
  reason: string
  targetUserId: string
  tokenHash: string
}

export interface AdminImpersonationRepository {
  createGrant(input: CreateImpersonationGrantRecord): Promise<AdminImpersonationGrant>
  /**
   * Redeems a link if it is still good, in one statement. Single use is the
   * whole point of the link, so the check and the claim cannot be two steps —
   * two clicks on the same link a moment apart would otherwise both succeed.
   */
  consumeGrant(tokenHash: string, nowIso: string): Promise<AdminImpersonationGrant | undefined>
  /** Links that can still be redeemed: unused, unrevoked and not yet expired. */
  listActiveGrants(targetUserId: string, nowIso: string): Promise<AdminImpersonationGrant[]>
  /** Marks a link unusable. Returns false if it was already used or revoked. */
  revokeGrant(input: { grantId: string; nowIso: string; targetUserId: string }): Promise<boolean>
  /** Records which session a redeemed link opened. */
  attachSession(grantId: string, sessionId: string): Promise<void>
}

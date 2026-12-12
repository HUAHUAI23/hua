import type { AdminImpersonationGrant } from '@mina/contracts/modules/admin'

import type {
  AdminImpersonationRepository,
  CreateImpersonationGrantRecord,
} from '../../../modules/admin/admin-impersonation.repository'

interface StoredGrant extends AdminImpersonationGrant {
  revokedAt?: string
  sessionId?: string
  tokenHash: string
}

const toGrant = (stored: StoredGrant): AdminImpersonationGrant => ({
  createdAt: stored.createdAt,
  createdByUserId: stored.createdByUserId,
  expiresAt: stored.expiresAt,
  id: stored.id,
  reason: stored.reason,
  targetUserId: stored.targetUserId,
  ...(stored.usedAt ? { usedAt: stored.usedAt } : {}),
})

export class FakeAdminImpersonationRepository implements AdminImpersonationRepository {
  readonly #grants = new Map<string, StoredGrant>()

  async createGrant(input: CreateImpersonationGrantRecord): Promise<AdminImpersonationGrant> {
    const stored: StoredGrant = {
      createdAt: input.now,
      createdByUserId: input.createdByUserId,
      expiresAt: input.expiresAt,
      id: input.id,
      reason: input.reason,
      targetUserId: input.targetUserId,
      tokenHash: input.tokenHash,
    }
    this.#grants.set(stored.id, stored)
    return toGrant(stored)
  }

  async consumeGrant(tokenHash: string, nowIso: string): Promise<AdminImpersonationGrant | undefined> {
    const stored = [...this.#grants.values()].find((grant) => grant.tokenHash === tokenHash)
    if (
      !stored
      || stored.usedAt
      || stored.revokedAt
      || Date.parse(stored.expiresAt) <= Date.parse(nowIso)
    ) {
      return undefined
    }
    stored.usedAt = nowIso
    return toGrant(stored)
  }

  async listActiveGrants(targetUserId: string, nowIso: string): Promise<AdminImpersonationGrant[]> {
    return [...this.#grants.values()]
      .filter((grant) =>
        grant.targetUserId === targetUserId
        && !grant.usedAt
        && !grant.revokedAt
        && Date.parse(grant.expiresAt) > Date.parse(nowIso))
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .map(toGrant)
  }

  async revokeGrant(input: {
    grantId: string
    nowIso: string
    targetUserId: string
  }): Promise<boolean> {
    const stored = this.#grants.get(input.grantId)
    if (!stored || stored.targetUserId !== input.targetUserId || stored.usedAt || stored.revokedAt) {
      return false
    }
    stored.revokedAt = input.nowIso
    return true
  }

  async attachSession(grantId: string, sessionId: string): Promise<void> {
    const stored = this.#grants.get(grantId)
    if (stored) {
      stored.sessionId = sessionId
    }
  }
}

import type { AdminImpersonationGrant } from '@mina/contracts/modules/admin'
import { AdminImpersonationGrantSchema } from '@mina/contracts/modules/admin'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { adminImpersonationGrants } from '../../db/schema'
import type {
  AdminImpersonationRepository,
  CreateImpersonationGrantRecord,
} from './admin-impersonation.repository'

type GrantRow = typeof adminImpersonationGrants.$inferSelect

const toIso = (value: Date): string => value.toISOString()

const grantFromRow = (row: GrantRow): AdminImpersonationGrant =>
  AdminImpersonationGrantSchema.parse({
    createdAt: toIso(row.createdAt),
    createdByUserId: row.createdByUserId,
    expiresAt: toIso(row.expiresAt),
    id: row.id,
    reason: row.reason,
    targetUserId: row.targetUserId,
    ...(row.usedAt ? { usedAt: toIso(row.usedAt) } : {}),
  })

export class DrizzleAdminImpersonationRepository implements AdminImpersonationRepository {
  constructor(private readonly db: MinaDbClient) {}

  async createGrant(input: CreateImpersonationGrantRecord): Promise<AdminImpersonationGrant> {
    const [row] = await this.db
      .insert(adminImpersonationGrants)
      .values({
        createdAt: new Date(input.now),
        createdByUserId: input.createdByUserId,
        expiresAt: new Date(input.expiresAt),
        id: input.id,
        reason: input.reason,
        targetUserId: input.targetUserId,
        tokenHash: input.tokenHash,
      })
      .returning()

    if (!row) {
      throw new Error('Impersonation grant insert returned no row.')
    }
    return grantFromRow(row)
  }

  /**
   * One statement: the `used_at is null` predicate and the write it guards are
   * the same row lock, so exactly one caller can ever claim a link.
   */
  async consumeGrant(tokenHash: string, nowIso: string): Promise<AdminImpersonationGrant | undefined> {
    const now = new Date(nowIso)
    const [row] = await this.db
      .update(adminImpersonationGrants)
      .set({ usedAt: now })
      .where(and(
        eq(adminImpersonationGrants.tokenHash, tokenHash),
        isNull(adminImpersonationGrants.usedAt),
        isNull(adminImpersonationGrants.revokedAt),
        gt(adminImpersonationGrants.expiresAt, now),
      ))
      .returning()

    return row ? grantFromRow(row) : undefined
  }

  async listActiveGrants(targetUserId: string, nowIso: string): Promise<AdminImpersonationGrant[]> {
    const rows = await this.db
      .select()
      .from(adminImpersonationGrants)
      .where(and(
        eq(adminImpersonationGrants.targetUserId, targetUserId),
        isNull(adminImpersonationGrants.usedAt),
        isNull(adminImpersonationGrants.revokedAt),
        gt(adminImpersonationGrants.expiresAt, new Date(nowIso)),
      ))
      .orderBy(desc(adminImpersonationGrants.createdAt))
    return rows.map(grantFromRow)
  }

  async revokeGrant(input: {
    grantId: string
    nowIso: string
    targetUserId: string
  }): Promise<boolean> {
    const revoked = await this.db
      .update(adminImpersonationGrants)
      .set({ revokedAt: new Date(input.nowIso) })
      .where(and(
        eq(adminImpersonationGrants.id, input.grantId),
        eq(adminImpersonationGrants.targetUserId, input.targetUserId),
        isNull(adminImpersonationGrants.usedAt),
        isNull(adminImpersonationGrants.revokedAt),
      ))
      .returning({ id: adminImpersonationGrants.id })
    return revoked.length > 0
  }

  async attachSession(grantId: string, sessionId: string): Promise<void> {
    await this.db
      .update(adminImpersonationGrants)
      .set({ sessionId })
      .where(eq(adminImpersonationGrants.id, grantId))
  }
}

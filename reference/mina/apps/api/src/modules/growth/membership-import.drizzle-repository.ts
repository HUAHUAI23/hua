import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { MEMBERSHIP_IMPORT_CHUNK_SIZE, type MembershipImportBatch, type MembershipImportBatchList, type MembershipImportBatchSummary, type MembershipImportExecute } from '@mina/contracts/modules/growth'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { accounts, authEvents, membershipGrantBatches as batches, membershipGrantBatchItems as items, membershipTiers, users } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { planAdminMembershipGrant } from './membership-entitlement'
import { grantPeriod } from './membership-periods'
import { accountIssue, type MembershipImportAccount, type MembershipImportRepository } from './membership-import.repository'
import { importNotFound, importTierNotFound } from './membership-import.errors'

type BatchRow = typeof batches.$inferSelect
const summary = (row: BatchRow): MembershipImportBatchSummary => ({
  id: row.id, tierName: row.tierName, status: row.status, totalRows: row.totalRows,
  grantedRows: row.grantedRows, problemRows: row.problemRows, createdAt: row.createdAt.toISOString(),
})
const conflict = () => new HttpError(409, 'MEMBERSHIP_IMPORT_CONFLICT', { fallbackMessage: 'This submission key belongs to a different grant.', messageKey: 'api_error_membership_import_conflict' })

export class DrizzleMembershipImportRepository implements MembershipImportRepository {
  constructor(private readonly db: MinaDbClient) {}

  async tier(id: string) {
    return (await this.db.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers).where(eq(membershipTiers.id, id)))[0]
  }

  match(phones: string[]) { return this.#match(this.db, phones) }

  async #match(db: MinaDbClient | MinaDbTransaction, phones: string[]): Promise<MembershipImportAccount[]> {
    if (!phones.length) return []
    const rows = await db.select({
      phone: users.phone, accountId: accounts.id, displayName: users.displayName,
      tierId: accounts.membershipTierId, tierName: membershipTiers.name,
      expiresAt: accounts.membershipExpiresAt, accountStatus: accounts.status, userStatus: users.status,
    }).from(users).innerJoin(accounts, and(eq(accounts.ownerUserId, users.id), isNull(accounts.deletedAt)))
      .leftJoin(membershipTiers, eq(membershipTiers.id, accounts.membershipTierId))
      .where(and(inArray(users.phone, [...new Set(phones)]), isNull(users.deletedAt)))
    return rows.map(row => ({ ...row, phone: row.phone!, available: row.accountStatus === 'active' && row.userStatus === 'active' }))
  }

  async create(actorId: string, input: MembershipImportExecute, hash: string): Promise<string> {
    return this.db.transaction(async tx => {
      const existing = (await tx.select().from(batches).where(eq(batches.idempotencyKey, input.idempotencyKey)))[0]
      if (existing) { if (existing.requestHash !== hash) throw conflict(); return existing.id }
      const tier = (await tx.select().from(membershipTiers).where(eq(membershipTiers.id, input.tierId)).for('share'))[0]
      if (!tier) throw importTierNotFound()
      const id = `mgrant_${crypto.randomUUID()}`
      const inserted = await tx.insert(batches).values({ id, idempotencyKey: input.idempotencyKey, requestHash: hash,
        tierId: tier.id, tierName: tier.name, status: 'processing', totalRows: input.rows.length, createdByUserId: actorId,
      }).onConflictDoNothing({ target: batches.idempotencyKey }).returning()
      if (!inserted.length) {
        const reused = (await tx.select().from(batches).where(eq(batches.idempotencyKey, input.idempotencyKey)))[0]!
        if (reused.requestHash !== hash) throw conflict()
        return reused.id
      }
      const counts = new Map<string, number>()
      for (const row of input.rows) counts.set(row.phone, (counts.get(row.phone) ?? 0) + 1)
      await tx.insert(items).values(input.rows.map(row => ({ id: `mgri_${crypto.randomUUID()}`, batchId: id, ...row,
        status: 'pending' as const, ...((counts.get(row.phone) ?? 0) > 1 ? { status: 'skipped' as const, issue: 'duplicate' as const } : {}),
      })))
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actorId,
        metadata: { action: 'membership.batch_create', batchId: id, tierId: tier.id, totalRows: input.rows.length } })
      return id
    })
  }

  async get(id: string): Promise<MembershipImportBatch | undefined> {
    const batch = (await this.db.select().from(batches).where(eq(batches.id, id)))[0]
    if (!batch) return undefined
    const rows = await this.db.select().from(items).where(eq(items.batchId, id)).orderBy(asc(items.rowNumber)).limit(500)
    return { ...summary(batch), tierId: batch.tierId, items: rows.map(row => ({
      rowNumber: row.rowNumber, phone: row.phone, months: row.months, status: row.status,
      ...(row.issue ? { issue: row.issue } : {}), currentTierName: row.currentTierName,
      currentExpiresAt: row.currentExpiresAt?.toISOString() ?? null,
      ...(row.grantedExpiresAt ? { grantedExpiresAt: row.grantedExpiresAt.toISOString() } : {}),
    })) }
  }

  async list(cursor?: string): Promise<MembershipImportBatchList> {
    let before: { createdAt: Date; id: string } | undefined
    if (cursor) {
      try {
        const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { createdAt: string; id: string }
        if (typeof parsed.id !== 'string' || !parsed.id || typeof parsed.createdAt !== 'string' || Number.isNaN(Date.parse(parsed.createdAt))) throw new Error('Invalid cursor')
        before = { id: parsed.id, createdAt: new Date(parsed.createdAt) }
      } catch { throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'Invalid cursor.', messageKey: 'api_error_validation_failed' }) }
    }
    const rows = await this.db.select().from(batches).where(before ? or(lt(batches.createdAt, before.createdAt), and(eq(batches.createdAt, before.createdAt), lt(batches.id, before.id))) : undefined)
      .orderBy(desc(batches.createdAt), desc(batches.id)).limit(21)
    const last = rows[19]
    return { items: rows.slice(0, 20).map(summary), ...(rows.length > 20 && last ? { nextCursor: Buffer.from(JSON.stringify({ id: last.id, createdAt: last.createdAt.toISOString() })).toString('base64url') } : {}) }
  }

  async run(id: string): Promise<string[]> {
    return this.db.transaction(async tx => {
      // Batch lock makes concurrent run/retry requests advance rather than repeat a chunk.
      const batch = (await tx.select().from(batches).where(eq(batches.id, id)).for('update'))[0]
      if (!batch) throw importNotFound()
      if (batch.status === 'completed') return []
      const tier = batch.tierId ? (await tx.select().from(membershipTiers).where(eq(membershipTiers.id, batch.tierId)).for('share'))[0] : undefined
      const pending = await tx.select().from(items).where(and(eq(items.batchId, id), eq(items.status, 'pending'))).orderBy(asc(items.rowNumber)).limit(MEMBERSHIP_IMPORT_CHUNK_SIZE)
      const matches = await this.#match(tx, pending.map(row => row.phone))
      const accountIds = [...new Set(matches.map(row => row.accountId))].sort()
      // All batches take multiple account locks in the same order, avoiding lock cycles.
      if (accountIds.length) await tx.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, accountIds)).orderBy(asc(accounts.id)).for('update')
      const fresh = await this.#match(tx, pending.map(row => row.phone))
      const now = new Date()
      const changed: string[] = []
      for (const item of pending) {
        const candidates = fresh.filter(row => row.phone === item.phone)
        const issue = !tier ? 'account_unavailable' : accountIssue(candidates)
        const account = candidates[0]
        if (issue || !account || !tier || !accountIds.includes(account.accountId)) {
          await tx.update(items).set({ status: 'skipped', issue: issue ?? 'account_unavailable' }).where(eq(items.id, item.id))
          continue
        }
        const outcome = planAdminMembershipGrant(now, { tierId: account.tierId, endsAt: account.expiresAt }, item.months)!
        // Excel and voucher gifts share immediate switching and finite-time carry-forward.
        const periodId = await grantPeriod(tx, { accountId: account.accountId, tierId: tier.id, tierName: tier.name,
          source: 'admin', ...outcome, createdByUserId: batch.createdByUserId, supersede: true })
        await tx.update(items).set({ status: 'granted', accountId: account.accountId, currentTierName: account.tierName,
          currentExpiresAt: account.expiresAt, grantedExpiresAt: outcome.endsAt, periodId }).where(eq(items.id, item.id))
        changed.push(account.accountId)
      }
      const [counts] = await tx.select({ granted: sql<number>`count(*) filter (where ${items.status} = 'granted')::int`,
        problems: sql<number>`count(*) filter (where ${items.status} = 'skipped')::int`, pending: sql<number>`count(*) filter (where ${items.status} = 'pending')::int`,
      }).from(items).where(eq(items.batchId, id))
      await tx.update(batches).set({ grantedRows: counts!.granted, problemRows: counts!.problems,
        status: counts!.pending ? 'processing' : 'completed', completedAt: counts!.pending ? null : now }).where(eq(batches.id, id))
      return changed
    })
  }
}

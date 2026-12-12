import type { SealedSecret } from '../../lib/crypto/secret-box'
import type { VoucherBatchListQuery, VoucherRedemptionQuery } from '@mina/contracts/modules/growth'
import { and, asc, desc, eq, ilike, isNotNull, lt, lte, or, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import {
  accounts, authEvents, billingTransactions, membershipTiers, users,
  voucherBatches, voucherCodes, voucherRedemptions,
} from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { CreditBalanceLimitError } from '../billing/billing.repository'
import { mutateBalanceInTransaction } from '../billing/billing.drizzle-repository'
import type { AuthActor } from '../accounts/auth-context'
import { grantPeriod, readMembership } from './membership-periods'
import { planMembershipGift } from './membership-entitlement'
import { voucherErrors } from './voucher.errors'

export type VoucherBatchInput = ReturnType<typeof import('@mina/contracts/modules/growth').CreateVoucherBatchSchema.parse>
export interface VoucherCodeInsert { id: string; digest: string; maskedCode: string }
export interface CreateVoucherBatchRecord {
  actorUserId: string
  batchId: string
  codes: VoucherCodeInsert[]
  input: VoucherBatchInput
  now: Date
  recoverableUntil: Date
  requestHash: string
  sealedCodes: SealedSecret
}
export interface CreatedVoucherRecord { batchId: string; created: boolean; sealedCodes: SealedSecret | null; recoverableUntil: Date | null }

type BatchRow = typeof voucherBatches.$inferSelect
const iso = (value: Date | null) => value?.toISOString() ?? null
const cursorEncode = (value: { createdAt: Date; id: string }) => Buffer.from(JSON.stringify({ createdAt: value.createdAt.toISOString(), id: value.id })).toString('base64url')
const cursorDecode = (value?: string): { createdAt: Date; id: string } | undefined => {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { createdAt?: unknown; id?: unknown }
    if (typeof parsed.id !== 'string' || !parsed.id || typeof parsed.createdAt !== 'string' || Number.isNaN(Date.parse(parsed.createdAt))) throw new Error('Invalid cursor')
    return { id: parsed.id, createdAt: new Date(parsed.createdAt) }
  } catch {
    throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'Invalid cursor.', messageKey: 'api_error_validation_failed' })
  }
}
const cleanSearch = (value: string) => value.replace(/[\\%_]/g, character => `\\${character}`)

export class DrizzleVoucherRepository {
  constructor(private readonly db: MinaDbClient) {}

  private async purgeExpiredRecoveries(now: Date): Promise<void> {
    await this.db.update(voucherBatches).set({ sealedCodes: null })
      .where(and(isNotNull(voucherBatches.sealedCodes), lte(voucherBatches.codesRecoverableUntil, now)))
  }

  async createBatch(record: CreateVoucherBatchRecord): Promise<CreatedVoucherRecord> {
    await this.purgeExpiredRecoveries(record.now)
    return this.db.transaction(async tx => {
      const existing = (await tx.select().from(voucherBatches).where(eq(voucherBatches.idempotencyKey, record.input.idempotencyKey)).for('update'))[0]
      if (existing) {
        // Idempotency keys are globally unique, so also bind recovery to the creator;
        // another administrator must never receive a batch's plaintext codes.
        if (existing.requestHash !== record.requestHash || existing.createdByUserId !== record.actorUserId) throw voucherErrors.conflict()
        return { batchId: existing.id, created: false, sealedCodes: existing.sealedCodes, recoverableUntil: existing.codesRecoverableUntil }
      }

      let tier: { id: string; name: string } | undefined
      if (record.input.rewardType === 'membership') {
        tier = (await tx.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers)
          .where(eq(membershipTiers.id, record.input.tierId!)).for('share'))[0]
        if (!tier) throw voucherErrors.tierUnavailable()
      }
      const inserted = await tx.insert(voucherBatches).values({
        id: record.batchId,
        idempotencyKey: record.input.idempotencyKey,
        requestHash: record.requestHash,
        rewardType: record.input.rewardType,
        tierId: tier?.id ?? null,
        tierName: tier?.name ?? null,
        membershipDays: record.input.membershipDays ?? null,
        creditAmount: record.input.creditAmount === undefined ? null : String(record.input.creditAmount),
        quantity: record.input.quantity,
        expiresAt: record.input.expiresInDays === null ? null : new Date(record.now.getTime() + record.input.expiresInDays * 86_400_000),
        note: record.input.note ?? null,
        createdByUserId: record.actorUserId,
        sealedCodes: record.sealedCodes,
        codesRecoverableUntil: record.recoverableUntil,
        createdAt: record.now,
      }).onConflictDoNothing({ target: voucherBatches.idempotencyKey }).returning({ id: voucherBatches.id })

      if (!inserted.length) {
        const raced = (await tx.select().from(voucherBatches).where(eq(voucherBatches.idempotencyKey, record.input.idempotencyKey)))[0]
        if (!raced) throw new Error('Voucher batch idempotency record was not created.')
        if (raced.requestHash !== record.requestHash || raced.createdByUserId !== record.actorUserId) throw voucherErrors.conflict()
        return { batchId: raced.id, created: false, sealedCodes: raced.sealedCodes, recoverableUntil: raced.codesRecoverableUntil }
      }

      await tx.insert(voucherCodes).values(record.codes.map(code => ({
        id: code.id,
        batchId: record.batchId,
        codeDigest: code.digest,
        maskedCode: code.maskedCode,
        status: 'available' as const,
        createdAt: record.now,
      })))
      await tx.insert(authEvents).values({
        id: `auth_event_${crypto.randomUUID()}`,
        kind: 'admin_moderation',
        userId: record.actorUserId,
        metadata: { action: 'voucher.batch_create', batchId: record.batchId, rewardType: record.input.rewardType, quantity: record.input.quantity },
      })
      return { batchId: record.batchId, created: true, sealedCodes: record.sealedCodes, recoverableUntil: record.recoverableUntil }
    })
  }

  async batch(id: string) {
    const [row] = await this.db.select().from(voucherBatches).where(eq(voucherBatches.id, id)).limit(1)
    if (!row) return undefined
    const codeRows = await this.db.select({ maskedCode: voucherCodes.maskedCode, status: voucherCodes.status, redeemedAt: voucherCodes.redeemedAt })
      .from(voucherCodes).where(eq(voucherCodes.batchId, id)).orderBy(asc(voucherCodes.createdAt), asc(voucherCodes.id)).limit(500)
    const counts = countCodes(codeRows)
    return {
      ...summary(row, counts, new Date()),
      codes: codeRows.map(code => ({ maskedCode: code.maskedCode, status: code.status, redeemedAt: iso(code.redeemedAt) })),
    }
  }

  async listBatches(query: VoucherBatchListQuery) {
    const cursor = cursorDecode(query.cursor)
    const now = new Date()
    const nowIso = now.toISOString()
    await this.purgeExpiredRecoveries(now)
    // Correlated counts use the (batch_id, status) index and only visit code rows
    // belonging to each candidate batch, avoiding a full voucher_codes aggregation.
    const availableCount = sql<number>`(select count(*)::int from ${voucherCodes} where ${voucherCodes.batchId} = ${voucherBatches.id} and ${voucherCodes.status} = 'available')`
    const redeemedCount = sql<number>`(select count(*)::int from ${voucherCodes} where ${voucherCodes.batchId} = ${voucherBatches.id} and ${voucherCodes.status} = 'redeemed')`
    const revokedCount = sql<number>`(select count(*)::int from ${voucherCodes} where ${voucherCodes.batchId} = ${voucherBatches.id} and ${voucherCodes.status} = 'revoked')`
    const status = sql<string>`case when ${voucherBatches.revokedAt} is not null then 'revoked' when ${voucherBatches.expiresAt} is not null and ${voucherBatches.expiresAt} <= ${nowIso}::timestamptz then 'expired' when ${redeemedCount} = ${voucherBatches.quantity} then 'redeemed' else 'active' end`
    const filters = [
      ...(query.rewardType ? [eq(voucherBatches.rewardType, query.rewardType)] : []),
      ...(query.q ? [or(ilike(voucherBatches.id, `%${cleanSearch(query.q)}%`), ilike(voucherBatches.tierName, `%${cleanSearch(query.q)}%`), ilike(voucherBatches.note, `%${cleanSearch(query.q)}%`))!] : []),
      ...(cursor ? [or(lt(voucherBatches.createdAt, cursor.createdAt), and(eq(voucherBatches.createdAt, cursor.createdAt), lt(voucherBatches.id, cursor.id)))!] : []),
      ...(query.status ? [sql`${status} = ${query.status}`] : []),
    ]
    const rows = await this.db.select({ batch: voucherBatches, availableCount, redeemedCount, revokedCount, status })
      .from(voucherBatches)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(voucherBatches.createdAt), desc(voucherBatches.id)).limit(21)
    const last = rows[19]?.batch
    return {
      items: rows.slice(0, 20).map(row => ({
        ...summary(row.batch, { availableCount: row.availableCount, redeemedCount: row.redeemedCount, revokedCount: row.revokedCount }, now),
        status: row.status as 'active' | 'expired' | 'revoked' | 'redeemed',
      })),
      ...(rows.length > 20 && last ? { nextCursor: cursorEncode(last) } : {}),
    }
  }

  async revokeBatch(id: string, actorUserId: string, now = new Date()): Promise<number> {
    return this.db.transaction(async tx => {
      const [batch] = await tx.select().from(voucherBatches).where(eq(voucherBatches.id, id)).for('update')
      if (!batch) throw voucherErrors.batchNotFound()
      if (batch.revokedAt) return 0
      const revoked = await tx.update(voucherCodes).set({ status: 'revoked' })
        .where(and(eq(voucherCodes.batchId, id), eq(voucherCodes.status, 'available'))).returning({ id: voucherCodes.id })
      await tx.update(voucherBatches).set({ revokedAt: now }).where(eq(voucherBatches.id, id))
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actorUserId,
        metadata: { action: 'voucher.batch_revoke', batchId: id, revokedCount: revoked.length } })
      return revoked.length
    })
  }

  async listRedemptions(query: VoucherRedemptionQuery) {
    const cursor = cursorDecode(query.cursor)
    const filters = [
      ...(query.rewardType ? [eq(voucherRedemptions.rewardType, query.rewardType)] : []),
      ...(cursor ? [or(lt(voucherRedemptions.redeemedAt, cursor.createdAt), and(eq(voucherRedemptions.redeemedAt, cursor.createdAt), lt(voucherRedemptions.id, cursor.id)))!] : []),
      ...(query.q ? [or(ilike(voucherCodes.maskedCode, `%${cleanSearch(query.q)}%`), ilike(users.displayName, `%${cleanSearch(query.q)}%`), ilike(users.username, `%${cleanSearch(query.q)}%`), ilike(users.email, `%${cleanSearch(query.q)}%`))!] : []),
    ]
    const rows = await this.db.select({ redemption: voucherRedemptions, code: voucherCodes, user: users })
      .from(voucherRedemptions).innerJoin(voucherCodes, eq(voucherRedemptions.voucherCodeId, voucherCodes.id))
      .innerJoin(users, eq(voucherRedemptions.userId, users.id))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(voucherRedemptions.redeemedAt), desc(voucherRedemptions.id)).limit(21)
    const last = rows[19]?.redemption
    return {
      items: rows.slice(0, 20).map(({ redemption, code, user }) => ({
        id: redemption.id, rewardType: redemption.rewardType, tierName: redemption.tierName,
        membershipDays: redemption.membershipDays, creditAmount: redemption.creditAmount === null ? null : Number(redemption.creditAmount),
        userId: redemption.userId, displayName: user.displayName, username: user.username, email: user.email,
        accountId: redemption.accountId, batchId: redemption.batchId, maskedCode: code.maskedCode,
        redeemedAt: redemption.redeemedAt.toISOString(), membershipExpiresAt: iso(redemption.membershipExpiresAt),
      })),
      ...(rows.length > 20 && last ? { nextCursor: cursorEncode({ createdAt: last.redeemedAt, id: last.id }) } : {}),
    }
  }

  async accountRedemptions(accountId: string, cursor?: string) {
    const before = cursorDecode(cursor)
    const rows = await this.db.select({ redemption: voucherRedemptions, code: voucherCodes })
      .from(voucherRedemptions).innerJoin(voucherCodes, eq(voucherRedemptions.voucherCodeId, voucherCodes.id))
      .where(and(eq(voucherRedemptions.accountId, accountId), ...(before ? [or(lt(voucherRedemptions.redeemedAt, before.createdAt), and(eq(voucherRedemptions.redeemedAt, before.createdAt), lt(voucherRedemptions.id, before.id)))!] : [])))
      .orderBy(desc(voucherRedemptions.redeemedAt), desc(voucherRedemptions.id)).limit(21)
    const last = rows[19]?.redemption
    return {
      items: rows.slice(0, 20).map(({ redemption, code }) => ({
        id: redemption.id, rewardType: redemption.rewardType, tierName: redemption.tierName,
        membershipDays: redemption.membershipDays, creditAmount: redemption.creditAmount === null ? null : Number(redemption.creditAmount),
        maskedCode: code.maskedCode, redeemedAt: redemption.redeemedAt.toISOString(), membershipExpiresAt: iso(redemption.membershipExpiresAt),
      })),
      ...(rows.length > 20 && last ? { nextCursor: cursorEncode({ createdAt: last.redeemedAt, id: last.id }) } : {}),
    }
  }

  async redeem(actor: AuthActor, digest: string, now = new Date()) {
    return this.db.transaction(async tx => {
      const [found] = await tx.select({ codeId: voucherCodes.id, batchId: voucherCodes.batchId }).from(voucherCodes).where(eq(voucherCodes.codeDigest, digest)).limit(1)
      if (!found) throw voucherErrors.notFound()

      // Shared batch locks let different codes redeem concurrently while serializing with revocation.
      const [batch] = await tx.select().from(voucherBatches).where(eq(voucherBatches.id, found.batchId)).for('share')
      const [code] = await tx.select().from(voucherCodes).where(eq(voucherCodes.id, found.codeId)).for('update')
      if (!batch || !code) throw voucherErrors.notFound()
      if (code.status === 'redeemed') {
        const [prior] = await tx.select().from(voucherRedemptions).where(eq(voucherRedemptions.voucherCodeId, code.id)).limit(1)
        if (prior && prior.userId === actor.userId && prior.accountId === actor.accountId) {
          const [transaction] = prior.billingTransactionId
            ? await tx.select().from(billingTransactions).where(eq(billingTransactions.id, prior.billingTransactionId)).limit(1)
            : []
          return redemptionResult(prior, transaction ? Number(transaction.balanceAfter) : null)
        }
        throw voucherErrors.redeemed()
      }
      if (code.status === 'revoked' || batch.revokedAt) throw voucherErrors.revoked()
      if (batch.expiresAt && batch.expiresAt.getTime() <= now.getTime()) throw voucherErrors.expired()

      const [account] = await tx.select({ id: accounts.id, ownerUserId: accounts.ownerUserId, status: accounts.status, deletedAt: accounts.deletedAt })
        .from(accounts).where(eq(accounts.id, actor.accountId)).for('update')
      if (!account || account.deletedAt || account.status !== 'active' || account.ownerUserId !== actor.userId) throw voucherErrors.accountUnavailable()

      let membershipPeriodId: string | null = null
      let membershipExpiresAt: Date | null = null
      let redeemedTierName: string | null = null
      let billingTransactionId: string | null = null
      let creditBalance: number | null = null
      if (batch.rewardType === 'membership') {
        if (!batch.tierId || !batch.membershipDays) throw voucherErrors.tierUnavailable()
        const [tier] = await tx.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers)
          .where(eq(membershipTiers.id, batch.tierId)).for('share')
        if (!tier) throw voucherErrors.tierUnavailable()
        redeemedTierName = tier.name
        const current = await readMembership(tx, actor.accountId)
        if (!current) throw voucherErrors.accountUnavailable()
        const outcome = planMembershipGift(now, current.current, { unit: 'days', amount: batch.membershipDays })
        if (!outcome) throw voucherErrors.membershipPermanent()
        membershipPeriodId = await grantPeriod(tx, {
          accountId: actor.accountId, tierId: tier.id, tierName: tier.name, source: 'voucher',
          startsAt: outcome.startsAt, endsAt: outcome.endsAt, createdByUserId: batch.createdByUserId, supersede: true,
        })
        membershipExpiresAt = outcome.endsAt
      } else {
        if (!batch.creditAmount || Number(batch.creditAmount) <= 0) throw voucherErrors.notFound()
        try {
          const transaction = await mutateBalanceInTransaction(tx, {
            accountId: actor.accountId, amount: Number(batch.creditAmount), currency: 'credit',
            description: `Voucher credit redemption ${code.maskedCode}`,
            id: `btx_${crypto.randomUUID()}`, idempotencyKey: `voucher:${code.id}`,
            sourceType: 'voucher', sourceId: code.id,
            type: 'top_up', metadata: { batchId: batch.id, maskedCode: code.maskedCode }, timestamp: now.toISOString(),
          })
          billingTransactionId = transaction.id
          creditBalance = transaction.balanceAfter
        } catch (error) {
          if (error instanceof CreditBalanceLimitError) throw voucherErrors.creditBalanceLimit()
          throw error
        }
      }

      const redemptionId = `vred_${crypto.randomUUID()}`
      await tx.insert(voucherRedemptions).values({
        id: redemptionId, voucherCodeId: code.id, batchId: batch.id, userId: actor.userId, accountId: actor.accountId,
        rewardType: batch.rewardType, tierId: batch.tierId, tierName: redeemedTierName,
        membershipDays: batch.membershipDays, creditAmount: batch.creditAmount,
        membershipPeriodId, billingTransactionId, membershipExpiresAt, redeemedAt: now,
      })
      await tx.update(voucherCodes).set({ status: 'redeemed', redeemedByUserId: actor.userId, accountId: actor.accountId, redeemedAt: now })
        .where(eq(voucherCodes.id, code.id))
      const result = await tx.select().from(voucherRedemptions).where(eq(voucherRedemptions.id, redemptionId)).limit(1)
      return redemptionResult(result[0]!, creditBalance)
    })
  }
}

const countCodes = (codes: readonly { status: 'available' | 'redeemed' | 'revoked' }[]) => ({
  availableCount: codes.filter(code => code.status === 'available').length,
  redeemedCount: codes.filter(code => code.status === 'redeemed').length,
  revokedCount: codes.filter(code => code.status === 'revoked').length,
})

const summary = (row: BatchRow, counts: ReturnType<typeof countCodes>, now: Date) => ({
  id: row.id, rewardType: row.rewardType, tierId: row.tierId, tierName: row.tierName,
  membershipDays: row.membershipDays, creditAmount: row.creditAmount === null ? null : Number(row.creditAmount),
  quantity: row.quantity, ...counts,
  status: row.revokedAt ? 'revoked' as const : row.expiresAt && row.expiresAt <= now ? 'expired' as const : counts.redeemedCount === row.quantity ? 'redeemed' as const : 'active' as const,
  expiresAt: iso(row.expiresAt), note: row.note, createdAt: row.createdAt.toISOString(), codesRecoverableUntil: iso(row.codesRecoverableUntil),
})

const redemptionResult = (row: typeof voucherRedemptions.$inferSelect, creditBalance: number | null) => ({
  rewardType: row.rewardType, tierName: row.tierName, membershipDays: row.membershipDays,
  creditAmount: row.creditAmount === null ? null : Number(row.creditAmount),
  membershipExpiresAt: iso(row.membershipExpiresAt), creditBalance, redeemedAt: row.redeemedAt.toISOString(),
})

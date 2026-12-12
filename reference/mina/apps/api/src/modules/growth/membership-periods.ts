/**
 * Writes an account's membership: its period history and the current state on `accounts`, always
 * together and always under the account's row lock, so two changes for one account (a payment and
 * an administrator, two payments) apply one after the other.
 */
import type { MembershipSource } from '@mina/contracts/modules/growth'
import { and, eq, isNull, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { accounts, membershipPeriods } from '../../db/schema'
import type { CurrentMembership, LivePeriod } from './membership-entitlement'

export interface AccountMembershipState {
  current: CurrentMembership
  periods: LivePeriod[]
}

/** Locks the account row and reads its membership. Undefined for a missing or deleted account. */
export const lockMembership = (tx: MinaDbTransaction, accountId: string): Promise<AccountMembershipState | undefined> =>
  readMembership(tx, accountId, true)

/** Reads an account's membership; `lock` holds its row until the transaction ends. */
export const readMembership = async (executor: MinaDbClient | MinaDbTransaction, accountId: string, lock = false): Promise<AccountMembershipState | undefined> => {
  const query = executor.select({
    tierId: accounts.membershipTierId,
    expiresAt: accounts.membershipExpiresAt,
    source: accounts.membershipSource,
  }).from(accounts).where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
  const [account] = lock ? await query.for('update') : await query
  if (!account) return undefined
  const periods = await executor.select().from(membershipPeriods)
    .where(and(eq(membershipPeriods.accountId, accountId), isNull(membershipPeriods.supersededAt),
      sql`(${membershipPeriods.endsAt} is null or ${membershipPeriods.endsAt} > now())`))
  return {
    current: { tierId: account.tierId, endsAt: account.expiresAt, source: account.source },
    periods: periods.map(period => ({
      source: period.source,
      startsAt: period.startsAt,
      endsAt: period.endsAt,
      paidMinor: period.paidMinor,
      carriedMinor: period.carriedMinor,
    })),
  }
}

export interface NewPeriod {
  accountId: string
  tierId: string
  tierName: string
  source: MembershipSource
  startsAt: Date
  endsAt: Date | null
  orderId?: string
  paidMinor?: number
  carriedMinor?: number
  createdByUserId?: string
  /** Earlier periods stop counting: a switch of tier or an administrator's assignment. */
  supersede: boolean
}

/** Records a period and makes it the account's current membership. Call under `lockMembership`. */
export const grantPeriod = async (tx: MinaDbTransaction, period: NewPeriod): Promise<string> => {
  if (period.supersede) await supersedeAll(tx, period.accountId)
  const id = `mper_${crypto.randomUUID()}`
  await tx.insert(membershipPeriods).values({
    id,
    accountId: period.accountId,
    tierId: period.tierId,
    tierName: period.tierName,
    source: period.source,
    orderId: period.orderId ?? null,
    startsAt: period.startsAt,
    endsAt: period.endsAt,
    paidMinor: period.paidMinor ?? 0,
    carriedMinor: period.carriedMinor ?? 0,
    createdByUserId: period.createdByUserId ?? null,
  })
  await tx.update(accounts).set({
    membershipTierId: period.tierId,
    membershipExpiresAt: period.endsAt,
    membershipSource: period.source,
    updatedAt: new Date(),
  }).where(eq(accounts.id, period.accountId))
  return id
}

/** Puts the account back on the default tier. Call under `lockMembership`. */
export const clearMembership = async (tx: MinaDbTransaction, accountId: string): Promise<void> => {
  await supersedeAll(tx, accountId)
  await tx.update(accounts).set({ membershipTierId: null, membershipExpiresAt: null, membershipSource: null, updatedAt: new Date() })
    .where(eq(accounts.id, accountId))
}

const supersedeAll = async (tx: MinaDbTransaction, accountId: string): Promise<void> => {
  // Periods that already ran out keep their history as it was.
  await tx.update(membershipPeriods).set({ supersededAt: sql`now()` })
    .where(and(eq(membershipPeriods.accountId, accountId), isNull(membershipPeriods.supersededAt),
      sql`(${membershipPeriods.endsAt} is null or ${membershipPeriods.endsAt} > now())`))
}

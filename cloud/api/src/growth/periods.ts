/**
 * PostgreSQL persistence and transactional account locking for membership periods,
 * space add-ons, monthly grant verification, and live `/v1/membership` reads.
 * Adapted from mina's `membership-periods.ts` for Hua's `growth` schema isolation.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { plan, type Plan } from '../contracts/commerce.ts'
import type { GrantSource } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import {
  GrowthError,
  periodGrantAt,
  planAddonWindow,
  planMembershipPeriod,
  resolveAccountEntitlements,
  type MembershipView,
  type PlannedMembershipPeriod,
  type ResolvedAccountEntitlements,
  type StoredAccountAddon,
  type StoredMembershipPeriod,
} from './entitlement.ts'

/** Database transaction handle scoped to `CloudDatabase`. */
export type GrowthTransaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]

type GrowthReader = Pick<CloudDatabase, 'execute'>

/** Validated membership product snapshot. */
export type MembershipPlan = Extract<Plan, { kind: 'membership' }>

/** Validated space add-on product snapshot. */
export type SpaceAddonPlan = Extract<Plan, { kind: 'space_addon' }>

const [membershipPlanSchema, spaceAddonPlanSchema] = plan.options
const featureListSchema = z.array(z.string().min(1))

/** Provenance key enforcing one grant per order, redemption, invitation, or batch gift. */
export type PeriodSource =
  | { readonly kind: 'order'; readonly orderId: string }
  | { readonly kind: 'redeem' | 'invite' | 'gift'; readonly sourceId: string }

/** Input for granting or replaying a membership period inside an existing database transaction. */
export interface GrantMembershipInput {
  readonly accountId: string
  readonly product: MembershipPlan
  readonly source: PeriodSource
  readonly now?: Date
}

/** Result of granting or replaying a membership period. */
export interface GrantedMembershipPeriod extends PlannedMembershipPeriod {
  readonly periodId: string
  readonly created: boolean
}

/** Input for granting or replaying a space add-on inside an existing database transaction. */
export interface GrantAddonInput {
  readonly accountId: string
  readonly product: SpaceAddonPlan
  readonly source: PeriodSource
  readonly now?: Date
}

/** Result of granting or replaying a space add-on. */
export interface GrantedAccountAddon {
  readonly addonId: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly spaceQuotaBytes: bigint
  readonly created: boolean
}

function toDate(value: Date | string): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new Error('Invalid database timestamp')
  return parsed
}

function normalizeSource(source: PeriodSource): { source: string; sourceId: string; orderId: string | null } {
  if (source.kind === 'order') {
    return { source: 'order', sourceId: source.orderId, orderId: source.orderId }
  }
  return { source: source.kind, sourceId: source.sourceId, orderId: null }
}

/**
 * Acquires a transaction-scoped advisory lock for `accountId` in the `growth` domain
 * so concurrent checkouts and fulfilments serialize even before the first period row exists.
 *
 * @param tx Active PostgreSQL transaction.
 * @param accountId Target account UUID.
 */
export async function lockGrowthAccount(tx: GrowthTransaction, accountId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('growth:' || ${accountId}::text, 0))`)
}

async function loadAccountPeriods(db: GrowthReader, accountId: string, now: Date): Promise<StoredMembershipPeriod[]> {
  const rows = await db.execute<{
    id: string
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
    tier_key: string
    features_json: unknown
    monthly_credits: string
    concurrency: number | string
    space_quota_bytes: string
    period_months: number | string | null
  }>(sql`
    SELECT p.id, p.starts_at, p.ends_at, p.snapshot,
           t.tier_key, t.features_json, t.monthly_credits::text AS monthly_credits,
           t.concurrency, t.bytes::text AS space_quota_bytes,
           mp.period_months
    FROM growth.membership_periods p
    JOIN growth.membership_tiers t ON t.id = p.tier_id
    LEFT JOIN growth.membership_plans mp
      ON mp.product_key = t.product_key AND mp.version = t.version
    WHERE p.account_id = ${accountId} AND p.ends_at > ${now.toISOString()}
    ORDER BY p.starts_at ASC, p.id ASC`)

  return rows.map(row => {
    const parsed = membershipPlanSchema.safeParse(row.snapshot)
    if (parsed.success) {
      return {
        id: row.id,
        tier: parsed.data.tier,
        features: parsed.data.features,
        periodMonths: parsed.data.period_months,
        monthlyCredits: BigInt(parsed.data.quotas.monthly_credits),
        concurrency: parsed.data.quotas.concurrency,
        spaceQuotaBytes: BigInt(parsed.data.quotas.space_quota_bytes),
        startsAt: toDate(row.starts_at),
        endsAt: toDate(row.ends_at),
      }
    }
    return {
      id: row.id,
      tier: row.tier_key,
      features: featureListSchema.parse(row.features_json),
      periodMonths: row.period_months !== null ? Number(row.period_months) : 1,
      monthlyCredits: BigInt(row.monthly_credits),
      concurrency: Number(row.concurrency),
      spaceQuotaBytes: BigInt(row.space_quota_bytes),
      startsAt: toDate(row.starts_at),
      endsAt: toDate(row.ends_at),
    }
  })
}

async function loadAccountAddons(db: GrowthReader, accountId: string, now: Date): Promise<StoredAccountAddon[]> {
  const rows = await db.execute<{
    id: string
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
    product_key: string
    space_quota_bytes: string
  }>(sql`
    SELECT a.id, a.starts_at, a.ends_at, a.snapshot,
           ap.product_key, ap.bytes::text AS space_quota_bytes
    FROM growth.account_addons a
    JOIN growth.addon_products ap ON ap.id = a.product_id
    WHERE a.account_id = ${accountId} AND a.ends_at > ${now.toISOString()}
    ORDER BY a.starts_at ASC, a.ends_at ASC, a.id ASC`)

  return rows.map(row => {
    const parsed = spaceAddonPlanSchema.safeParse(row.snapshot)
    return {
      id: row.id,
      productId: parsed.success ? parsed.data.product_id : row.product_key,
      spaceQuotaBytes: BigInt(parsed.success ? parsed.data.space_quota_bytes : row.space_quota_bytes),
      startsAt: toDate(row.starts_at),
      endsAt: toDate(row.ends_at),
    }
  })
}

/**
 * Reads an account's live membership tier, stacked add-on capacity, next monthly grant,
 * and next entitlement change timestamp from `growth` at `now`.
 *
 * @param db Database client or active transaction.
 * @param accountId Target account UUID.
 * @param now Reference server timestamp (defaults to current time).
 * @returns Effective entitlements and `/v1/membership` view.
 */
export async function readAccountEntitlements(
  db: GrowthReader,
  accountId: string,
  now = new Date(),
): Promise<ResolvedAccountEntitlements> {
  const periods = await loadAccountPeriods(db, accountId, now)
  const addons = await loadAccountAddons(db, accountId, now)
  return resolveAccountEntitlements(now, periods, addons)
}

/**
 * Reads the desktop `GET /v1/membership` payload for `accountId` at `now`.
 *
 * @param db Database client or active transaction.
 * @param accountId Target account UUID.
 * @param now Reference server timestamp (defaults to current time).
 * @returns Validated `/v1/membership` view.
 */
export async function readMembership(
  db: GrowthReader,
  accountId: string,
  now = new Date(),
): Promise<MembershipView> {
  return (await readAccountEntitlements(db, accountId, now)).membership
}

/**
 * Locks `accountId` and checks whether purchasing `product` is valid at `now`,
 * rejecting cross-tier purchases with `409 HUA_ORDER_TIER_CONFLICT` before payment creation.
 *
 * @param tx Active PostgreSQL transaction.
 * @param accountId Target account UUID.
 * @param product Target membership tier and duration.
 * @param now Reference server timestamp (defaults to current time).
 * @returns Planned period window.
 */
export async function planAccountMembership(
  tx: GrowthTransaction,
  accountId: string,
  product: Pick<MembershipPlan, 'tier' | 'period_months'>,
  now = new Date(),
): Promise<PlannedMembershipPeriod> {
  await lockGrowthAccount(tx, accountId)
  const periods = await loadAccountPeriods(tx, accountId, now)
  return planMembershipPeriod(now, periods, product.tier, product.period_months)
}

/**
 * Locks `accountId` and idempotently records a membership period for `input.source`.
 * Replays return the original period window; foreign or altered product snapshots throw `HUA_PAYMENT_MISMATCH`.
 *
 * @param tx Active PostgreSQL transaction.
 * @param input Account, verified membership snapshot, provenance source, and optional clock.
 * @returns Created or replayed membership period record.
 */
export async function grantMembershipPeriod(
  tx: GrowthTransaction,
  input: GrantMembershipInput,
): Promise<GrantedMembershipPeriod> {
  const now = input.now ?? new Date()
  const product = membershipPlanSchema.parse(input.product)
  const { source, sourceId, orderId } = normalizeSource(input.source)

  await lockGrowthAccount(tx, input.accountId)

  const [prior] = await tx.execute<{
    id: string
    account_id: string
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
  }>(sql`
    SELECT id, account_id, starts_at, ends_at, snapshot
    FROM growth.membership_periods
    WHERE source = ${source} AND source_id = ${sourceId}
    FOR UPDATE`)

  if (prior) {
    const priorPlan = membershipPlanSchema.safeParse(prior.snapshot)
    if (prior.account_id !== input.accountId
      || !priorPlan.success
      || JSON.stringify(priorPlan.data) !== JSON.stringify(product)) {
      throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Membership grant source does not match account or product snapshot')
    }
    const startsAt = toDate(prior.starts_at)
    const endsAt = toDate(prior.ends_at)
    const immediateGrant = startsAt.getTime() <= now.getTime()
    return {
      periodId: prior.id,
      kind: immediateGrant ? 'start' : 'renew',
      startsAt,
      endsAt,
      immediateGrant,
      created: false,
    }
  }

  const [tierRow] = await tx.execute<{
    id: string
    tier_key: string
    features_json: unknown
    monthly_credits: string
    concurrency: number | string
    space_quota_bytes: string
    period_months: number | string
  }>(sql`
    SELECT t.id, t.tier_key, t.features_json, t.monthly_credits::text AS monthly_credits,
           t.concurrency, t.bytes::text AS space_quota_bytes, mp.period_months
    FROM growth.membership_tiers t
    JOIN growth.membership_plans mp USING (product_key, version)
    WHERE t.product_key = ${product.product_id} AND t.version = ${product.version}`)

  if (!tierRow
    || tierRow.tier_key !== product.tier
    || Number(tierRow.period_months) !== product.period_months
    || tierRow.monthly_credits !== product.quotas.monthly_credits
    || Number(tierRow.concurrency) !== product.quotas.concurrency
    || tierRow.space_quota_bytes !== product.quotas.space_quota_bytes
    || JSON.stringify(featureListSchema.parse(tierRow.features_json)) !== JSON.stringify(product.features)) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Membership product snapshot does not match configured version')
  }

  const periods = await loadAccountPeriods(tx, input.accountId, now)
  const planned = planMembershipPeriod(now, periods, product.tier, product.period_months)
  const periodId = uuidv7(now.getTime())

  await tx.execute(sql`
    INSERT INTO growth.membership_periods
      (id, account_id, tier_id, source, source_id, order_id, starts_at, ends_at, snapshot)
    VALUES (${periodId}, ${input.accountId}, ${tierRow.id}, ${source}, ${sourceId}, ${orderId},
            ${planned.startsAt.toISOString()}, ${planned.endsAt.toISOString()}, ${JSON.stringify(product)}::jsonb)`)

  return { periodId, ...planned, created: true }
}

/**
 * Locks `accountId` and idempotently records an overlapping space add-on grant starting at `now`.
 * Replays return the original add-on window; foreign or altered snapshots throw `HUA_PAYMENT_MISMATCH`.
 *
 * @param tx Active PostgreSQL transaction.
 * @param input Account, verified add-on snapshot, provenance source, and optional clock.
 * @returns Created or replayed add-on grant record.
 */
export async function grantAccountAddon(
  tx: GrowthTransaction,
  input: GrantAddonInput,
): Promise<GrantedAccountAddon> {
  const now = input.now ?? new Date()
  const product = spaceAddonPlanSchema.parse(input.product)
  const { source, sourceId, orderId } = normalizeSource(input.source)

  await lockGrowthAccount(tx, input.accountId)

  const [prior] = await tx.execute<{
    id: string
    account_id: string
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
  }>(sql`
    SELECT id, account_id, starts_at, ends_at, snapshot
    FROM growth.account_addons
    WHERE source = ${source} AND source_id = ${sourceId}
    FOR UPDATE`)

  if (prior) {
    const priorAddon = spaceAddonPlanSchema.safeParse(prior.snapshot)
    if (prior.account_id !== input.accountId
      || !priorAddon.success
      || JSON.stringify(priorAddon.data) !== JSON.stringify(product)) {
      throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Add-on grant source does not match account or product snapshot')
    }
    return {
      addonId: prior.id,
      startsAt: toDate(prior.starts_at),
      endsAt: toDate(prior.ends_at),
      spaceQuotaBytes: BigInt(product.space_quota_bytes),
      created: false,
    }
  }

  const [addonRow] = await tx.execute<{
    id: string
    period_months: number | string
    space_quota_bytes: string
  }>(sql`
    SELECT id, period_months, bytes::text AS space_quota_bytes
    FROM growth.addon_products
    WHERE product_key = ${product.product_id} AND version = ${product.version}`)

  if (!addonRow
    || Number(addonRow.period_months) !== product.period_months
    || addonRow.space_quota_bytes !== product.space_quota_bytes) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Add-on product snapshot does not match configured version')
  }

  const { startsAt, endsAt } = planAddonWindow(now, product.period_months)
  const addonId = uuidv7(now.getTime())

  await tx.execute(sql`
    INSERT INTO growth.account_addons
      (id, account_id, product_id, source, source_id, order_id, starts_at, ends_at, snapshot)
    VALUES (${addonId}, ${input.accountId}, ${addonRow.id}, ${source}, ${sourceId}, ${orderId},
            ${startsAt.toISOString()}, ${endsAt.toISOString()}, ${JSON.stringify(product)}::jsonb)`)

  return {
    addonId,
    startsAt,
    endsAt,
    spaceQuotaBytes: BigInt(product.space_quota_bytes),
    created: true,
  }
}

/**
 * Verifies that `source.periodId` belongs to `accountId` and that 1-based `source.month`
 * is scheduled at or before `now` (including past months caught up after worker downtime).
 * Queued future renewals return `null` so unstarted periods cannot pre-grant credits.
 *
 * @param db Database client or active billing/growth transaction.
 * @param accountId Target account UUID.
 * @param source Monthly grant reference (`periodId` and 1-based `month`).
 * @param now Reference server timestamp (defaults to current time).
 * @returns Verified membership snapshot when due, or `null` otherwise.
 */
export async function dueMembership(
  db: GrowthReader,
  accountId: string,
  source: Extract<GrantSource, { kind: 'monthly' }>,
  now = new Date(),
): Promise<MembershipPlan | null> {
  if (!Number.isSafeInteger(source.month) || source.month < 1) return null
  const [row] = await db.execute<{
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
  }>(sql`
    SELECT starts_at, ends_at, snapshot
    FROM growth.membership_periods
    WHERE id = ${source.periodId} AND account_id = ${accountId}`)
  if (!row) return null

  const parsed = membershipPlanSchema.safeParse(row.snapshot)
  if (!parsed.success) return null

  const startsAt = toDate(row.starts_at)
  const endsAt = toDate(row.ends_at)
  const dueAt = periodGrantAt(startsAt, parsed.data.period_months, source.month)
  if (!dueAt || dueAt.getTime() > now.getTime() || dueAt.getTime() >= endsAt.getTime()) return null
  return parsed.data
}

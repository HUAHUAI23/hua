/**
 * PostgreSQL persistence and transactional account locking for membership periods,
 * space add-ons, monthly grant verification, and live `/v1/membership` reads.
 * Adapted from mina's `membership-periods.ts` for Hua's `growth` schema isolation.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { plan, type Plan } from '../contracts/commerce.ts'
import type { GrantSource } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import { enqueueEvent } from '../ops/events.ts'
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

/** Provenance key enforcing one grant per order, redemption, invitation, or batch gift. */
export type PeriodSource =
  | { readonly kind: 'order'; readonly orderId: string }
  | { readonly kind: 'redeem' | 'invite' | 'gift'; readonly sourceId: string }

/** Input for granting or replaying a membership period inside an existing database transaction. */
export interface GrantMembershipInput {
  readonly accountId: string
  readonly product: MembershipPlan
  readonly source: PeriodSource
  /**
   * Post-lock reference timestamp. When omitted, PostgreSQL `clock_timestamp()` is read after
   * `lockGrowthAccount`; callers passing `now` must obtain it after acquiring that account lock.
   */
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
  /**
   * Post-lock reference timestamp. When omitted, PostgreSQL `clock_timestamp()` is read after
   * `lockGrowthAccount`; callers passing `now` must obtain it after acquiring that account lock.
   */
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

/**
 * Reads the database clock, which orders every growth interval.
 *
 * @param db Database client or active transaction.
 * @returns PostgreSQL `clock_timestamp()` truncated to milliseconds.
 */
export async function readClockTimestamp(db: GrowthReader): Promise<Date> {
  const [row] = await db.execute<{ now: Date | string }>(sql`SELECT clock_timestamp() AS now`)
  if (!row) throw new Error('Failed to read database clock_timestamp()')
  return toDate(row.now)
}

function parseMembershipSnapshot(periodId: string, snapshot: unknown): MembershipPlan {
  const parsed = membershipPlanSchema.safeParse(snapshot)
  if (!parsed.success) {
    throw new Error(`Invalid persisted membership period snapshot: ${periodId}`)
  }
  return parsed.data
}

function parseAddonSnapshot(addonId: string, snapshot: unknown): SpaceAddonPlan {
  const parsed = spaceAddonPlanSchema.safeParse(snapshot)
  if (!parsed.success) {
    throw new Error(`Invalid persisted space add-on snapshot: ${addonId}`)
  }
  return parsed.data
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
  }>(sql`
    SELECT id, starts_at, ends_at, snapshot
    FROM growth.membership_periods
    WHERE account_id = ${accountId} AND ends_at > ${now.toISOString()}
    ORDER BY starts_at ASC, id ASC`)

  return rows.map(row => {
    const snapshot = parseMembershipSnapshot(row.id, row.snapshot)
    return {
      id: row.id,
      tier: snapshot.tier,
      features: snapshot.features,
      periodMonths: snapshot.period_months,
      monthlyCredits: BigInt(snapshot.quotas.monthly_credits),
      concurrency: snapshot.quotas.concurrency,
      spaceQuotaBytes: BigInt(snapshot.quotas.space_quota_bytes),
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
  }>(sql`
    SELECT id, starts_at, ends_at, snapshot
    FROM growth.account_addons
    WHERE account_id = ${accountId} AND ends_at > ${now.toISOString()}
    ORDER BY starts_at ASC, ends_at ASC, id ASC`)

  return rows.map(row => {
    const snapshot = parseAddonSnapshot(row.id, row.snapshot)
    return {
      id: row.id,
      productId: snapshot.product_id,
      spaceQuotaBytes: BigInt(snapshot.space_quota_bytes),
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
 * @param now Reference server timestamp (defaults to PostgreSQL `clock_timestamp()`).
 * @returns Effective entitlements and `/v1/membership` view.
 */
export async function readAccountEntitlements(
  db: GrowthReader,
  accountId: string,
  now?: Date,
): Promise<ResolvedAccountEntitlements> {
  const resolvedNow = now ?? await readClockTimestamp(db)
  const periods = await loadAccountPeriods(db, accountId, resolvedNow)
  const addons = await loadAccountAddons(db, accountId, resolvedNow)
  return resolveAccountEntitlements(resolvedNow, periods, addons)
}

/** Live access of an account, checked before a paid online call. */
export interface OnlineAccess {
  readonly tier: string
  readonly concurrency: number
  /** Changes whenever the entitlements change. One for an account whose entitlements were never announced. */
  readonly version: bigint
}

/**
 * Reads the access that admits a paid online call. Signed tokens and their grace period do not count here.
 *
 * @param db Database client or the transaction that freezes credits.
 * @param accountId Target account UUID.
 * @returns Current tier, concurrency and entitlement version.
 */
export async function readOnlineAccess(db: GrowthReader, accountId: string): Promise<OnlineAccess> {
  const { tier, quotas } = await readAccountEntitlements(db, accountId)
  const [state] = await db.execute<{ version: string }>(sql`
    SELECT greatest(version, 1)::text AS version FROM growth.entitlement_states WHERE account_id = ${accountId}`)
  return { tier, concurrency: quotas.concurrency, version: BigInt(state?.version ?? '1') }
}

/**
 * Reads the desktop `GET /v1/membership` payload for `accountId` at `now`.
 *
 * @param db Database client or active transaction.
 * @param accountId Target account UUID.
 * @param now Reference server timestamp (defaults to PostgreSQL `clock_timestamp()`).
 * @returns Validated `/v1/membership` view.
 */
export async function readMembership(
  db: GrowthReader,
  accountId: string,
  now?: Date,
): Promise<MembershipView> {
  return (await readAccountEntitlements(db, accountId, now)).membership
}

/**
 * Locks `accountId` and checks whether purchasing `product` is valid at `now`,
 * rejecting cross-tier purchases with `409 HUA_ORDER_TIER_CONFLICT` before payment creation.
 * Reads PostgreSQL `clock_timestamp()` after acquiring `lockGrowthAccount` when `now` is omitted;
 * callers supplying `now` must obtain it after `lockGrowthAccount(tx, accountId)`.
 *
 * @param tx Active PostgreSQL transaction.
 * @param accountId Target account UUID.
 * @param product Target membership tier and duration.
 * @param now Post-lock reference server timestamp (defaults to post-lock PostgreSQL `clock_timestamp()`).
 * @returns Planned period window.
 */
export async function planAccountMembership(
  tx: GrowthTransaction,
  accountId: string,
  product: Pick<MembershipPlan, 'tier' | 'period_months'>,
  now?: Date,
): Promise<PlannedMembershipPeriod> {
  await lockGrowthAccount(tx, accountId)
  const resolvedNow = now ?? await readClockTimestamp(tx)
  const periods = await loadAccountPeriods(tx, accountId, resolvedNow)
  return planMembershipPeriod(resolvedNow, periods, product.tier, product.period_months)
}

/**
 * Announces the account's entitlements when they differ from the last announced ones: advances the
 * account version and enqueues `growth.entitlements_changed` in `tx`. Grants call this themselves.
 * For starts and expiries, call it for each account from `dueEntitlementAccounts`.
 * A queued renewal announces nothing until it starts.
 *
 * @param tx Active PostgreSQL transaction at the default read committed isolation.
 * @param accountId Target account UUID.
 * @param now Post-lock reference server timestamp (defaults to post-lock PostgreSQL `clock_timestamp()`).
 * @returns The new account version, or `null` when nothing changed.
 */
export async function syncEntitlements(tx: GrowthTransaction, accountId: string, now?: Date): Promise<bigint | null> {
  await lockGrowthAccount(tx, accountId)
  const at = now ?? await readClockTimestamp(tx)
  const { activePeriodId, quotas, nextChangeAt } = await readAccountEntitlements(tx, accountId, at)
  const space = String(quotas.spaceQuotaBytes)
  const next = nextChangeAt?.toISOString() ?? null
  // Any start or expiry moves next_change_at, so these three columns detect every change.
  const [row] = await tx.execute<{ version: string }>(sql`
    INSERT INTO growth.entitlement_states AS state (account_id, version, period_id, space_quota_bytes, next_change_at)
    VALUES (${accountId}, 1, ${activePeriodId}, ${space}, ${next})
    ON CONFLICT (account_id) DO UPDATE SET version = state.version + 1, period_id = excluded.period_id,
      space_quota_bytes = excluded.space_quota_bytes, next_change_at = excluded.next_change_at, updated_at = now(),
      sync_retry_at = NULL, sync_attempts = 0, sync_error_code = NULL
    WHERE (state.period_id, state.space_quota_bytes, state.next_change_at)
      IS DISTINCT FROM (excluded.period_id, excluded.space_quota_bytes, excluded.next_change_at)
    RETURNING version::text`)
  if (!row) return null
  await enqueueEvent(tx, {
    type: 'growth.entitlements_changed', event_id: uuidv7(at.getTime()), occurred_at: at.toISOString(),
    account_id: accountId, version: row.version, space_quota_bytes: space, next_change_at: next,
  })
  return BigInt(row.version)
}

/**
 * Lists accounts with a start or expiry that has not been announced, oldest first. Run
 * `syncEntitlements` for each in its own transaction, so that one failure does not hold back the rest.
 * An account whose sync failed is left out until its `sync_retry_at`.
 *
 * @param db Database client.
 * @param limit Maximum number of accounts.
 * @param now Reference server timestamp (defaults to PostgreSQL `clock_timestamp()`).
 * @returns Account UUIDs. Another worker may sync them first, in which case `syncEntitlements` returns `null`.
 */
export async function dueEntitlementAccounts(db: GrowthReader, limit: number, now?: Date): Promise<string[]> {
  const at = now ?? await readClockTimestamp(db)
  const rows = await db.execute<{ account_id: string }>(sql`
    SELECT account_id FROM growth.entitlement_states
    WHERE next_change_at <= ${at.toISOString()} AND (sync_retry_at IS NULL OR sync_retry_at <= ${at.toISOString()})
    ORDER BY coalesce(sync_retry_at, next_change_at), account_id LIMIT ${limit}`)
  return rows.map(row => row.account_id)
}

/**
 * Locks `accountId` and idempotently records a membership period for `input.source`.
 * Reads PostgreSQL `clock_timestamp()` after acquiring `lockGrowthAccount` when `input.now` is omitted;
 * callers supplying `input.now` must obtain it after `lockGrowthAccount(tx, input.accountId)`.
 * Replays return the original period window; foreign or altered product snapshots throw `HUA_PAYMENT_MISMATCH`.
 *
 * @param tx Active PostgreSQL transaction.
 * @param input Account, verified membership snapshot, provenance source, and optional post-lock clock.
 * @returns Created or replayed membership period record.
 */
export async function grantMembershipPeriod(
  tx: GrowthTransaction,
  input: GrantMembershipInput,
): Promise<GrantedMembershipPeriod> {
  const product = membershipPlanSchema.parse(input.product)
  const { source, sourceId, orderId } = normalizeSource(input.source)

  await lockGrowthAccount(tx, input.accountId)
  const now = input.now ?? await readClockTimestamp(tx)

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
    if (prior.account_id !== input.accountId) {
      throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Membership grant source does not match account or product snapshot')
    }
    const priorPlan = parseMembershipSnapshot(prior.id, prior.snapshot)
    if (JSON.stringify(priorPlan) !== JSON.stringify(product)) {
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
    product: unknown
  }>(sql`
    SELECT t.id, jsonb_build_object(
      'kind', 'membership', 'product_id', mp.product_key, 'version', mp.version::text,
      'price_minor', mp.price_minor::text, 'currency', mp.currency, 'method_ids', mp.method_ids,
      'period_months', mp.period_months, 'tier', t.tier_key, 'features', t.features_json,
      'quotas', jsonb_build_object(
        'monthly_credits', t.monthly_credits::text,
        'concurrency', t.concurrency,
        'space_quota_bytes', t.bytes::text
      )
    ) AS product
    FROM growth.membership_tiers t
    JOIN growth.membership_plans mp USING (product_key, version)
    WHERE t.product_key = ${product.product_id} AND t.version = ${product.version}`)

  if (!tierRow) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Membership product snapshot does not match configured version')
  }
  const configured = membershipPlanSchema.parse(tierRow.product)
  if (JSON.stringify(configured) !== JSON.stringify(product)) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Membership product snapshot does not match configured version')
  }

  const periods = await loadAccountPeriods(tx, input.accountId, now)
  const planned = planMembershipPeriod(now, periods, product.tier, product.period_months)
  const periodId = uuidv7(now.getTime())

  await tx.execute(sql`
    INSERT INTO growth.membership_periods
      (id, account_id, tier_id, source, source_id, order_id, starts_at, ends_at, snapshot, grant_due_at)
    VALUES (${periodId}, ${input.accountId}, ${tierRow.id}, ${source}, ${sourceId}, ${orderId},
            ${planned.startsAt.toISOString()}, ${planned.endsAt.toISOString()}, ${JSON.stringify(product)}::jsonb,
            ${BigInt(product.quotas.monthly_credits) > 0n ? planned.startsAt.toISOString() : null})`)

  await syncEntitlements(tx, input.accountId, now)
  return { periodId, ...planned, created: true }
}

/**
 * Locks `accountId` and idempotently records an overlapping space add-on grant starting at `now`.
 * Reads PostgreSQL `clock_timestamp()` after acquiring `lockGrowthAccount` when `input.now` is omitted;
 * callers supplying `input.now` must obtain it after `lockGrowthAccount(tx, input.accountId)`.
 * Replays return the original add-on window; foreign or altered snapshots throw `HUA_PAYMENT_MISMATCH`.
 *
 * @param tx Active PostgreSQL transaction.
 * @param input Account, verified add-on snapshot, provenance source, and optional post-lock clock.
 * @returns Created or replayed add-on grant record.
 */
export async function grantAccountAddon(
  tx: GrowthTransaction,
  input: GrantAddonInput,
): Promise<GrantedAccountAddon> {
  const product = spaceAddonPlanSchema.parse(input.product)
  const { source, sourceId, orderId } = normalizeSource(input.source)

  await lockGrowthAccount(tx, input.accountId)
  const now = input.now ?? await readClockTimestamp(tx)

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
    if (prior.account_id !== input.accountId) {
      throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Add-on grant source does not match account or product snapshot')
    }
    const priorAddon = parseAddonSnapshot(prior.id, prior.snapshot)
    if (JSON.stringify(priorAddon) !== JSON.stringify(product)) {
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
    product: unknown
  }>(sql`
    SELECT id, jsonb_build_object(
      'kind', 'space_addon', 'product_id', product_key, 'version', version::text,
      'price_minor', price_minor::text, 'currency', currency, 'method_ids', method_ids,
      'period_months', period_months, 'space_quota_bytes', bytes::text
    ) AS product
    FROM growth.addon_products
    WHERE product_key = ${product.product_id} AND version = ${product.version}`)

  if (!addonRow) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Add-on product snapshot does not match configured version')
  }
  const configured = spaceAddonPlanSchema.parse(addonRow.product)
  if (JSON.stringify(configured) !== JSON.stringify(product)) {
    throw new GrowthError('HUA_PAYMENT_MISMATCH', 'Add-on product snapshot does not match configured version')
  }

  const { startsAt, endsAt } = planAddonWindow(now, product.period_months)
  const addonId = uuidv7(now.getTime())

  await tx.execute(sql`
    INSERT INTO growth.account_addons
      (id, account_id, product_id, source, source_id, order_id, starts_at, ends_at, snapshot)
    VALUES (${addonId}, ${input.accountId}, ${addonRow.id}, ${source}, ${sourceId}, ${orderId},
            ${startsAt.toISOString()}, ${endsAt.toISOString()}, ${JSON.stringify(product)}::jsonb)`)

  await syncEntitlements(tx, input.accountId, now)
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
 * @param now Reference server timestamp (defaults to PostgreSQL `clock_timestamp()`).
 * @returns Verified membership snapshot when due, or `null` otherwise.
 */
export async function dueMembership(
  db: GrowthReader,
  accountId: string,
  source: Extract<GrantSource, { kind: 'monthly' }>,
  now?: Date,
): Promise<MembershipPlan | null> {
  if (!Number.isSafeInteger(source.month) || source.month < 1) return null
  const [row] = await db.execute<{
    starts_at: Date | string
    ends_at: Date | string
    snapshot: unknown
    db_now: Date | string
  }>(sql`
    SELECT starts_at, ends_at, snapshot, clock_timestamp() AS db_now
    FROM growth.membership_periods
    WHERE id = ${source.periodId} AND account_id = ${accountId}`)
  if (!row) return null

  const snapshot = parseMembershipSnapshot(source.periodId, row.snapshot)
  const resolvedNow = now ?? toDate(row.db_now)
  const startsAt = toDate(row.starts_at)
  const endsAt = toDate(row.ends_at)
  const dueAt = periodGrantAt(startsAt, snapshot.period_months, source.month)
  if (!dueAt || dueAt.getTime() > resolvedNow.getTime() || dueAt.getTime() >= endsAt.getTime()) return null
  return snapshot
}

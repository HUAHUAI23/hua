/**
 * Pure UTC calendar, renewal, add-on stacking, and expiry rules for Cloud API growth.
 * Adapted from mina's `membership-entitlement.ts` for Hua's disjoint period and stacked add-on model.
 */
import type { z } from 'zod'
import type { commerceSchemas } from '../contracts/commerce.ts'

/** Error codes emitted by growth membership and add-on operations. */
export type GrowthErrorCode = 'HUA_ORDER_TIER_CONFLICT' | 'HUA_PAYMENT_MISMATCH'

/** Structured 409 conflict raised when tier rules or verified product snapshots are violated. */
export class GrowthError extends Error {
  readonly code: GrowthErrorCode
  readonly status = 409 as const
  readonly retryable = false as const

  /**
   * @param code Machine-readable Hua API error code.
   * @param message Safe client-facing description of the conflict.
   */
  constructor(code: GrowthErrorCode, message: string) {
    super(message)
    this.name = 'GrowthError'
    this.code = code
  }
}

/** Desktop `GET /v1/membership` response payload. */
export type MembershipView = z.infer<typeof commerceSchemas.Membership>

/** Immutable benefits and interval of one persisted membership period. */
export interface StoredMembershipPeriod {
  readonly id: string
  readonly tier: string
  readonly features: readonly string[]
  readonly periodMonths: number
  readonly monthlyCredits: bigint
  readonly concurrency: number
  readonly spaceQuotaBytes: bigint
  readonly startsAt: Date
  readonly endsAt: Date
}

/** Immutable quota and interval of one persisted space add-on grant. */
export interface StoredAccountAddon {
  readonly id: string
  readonly productId: string
  readonly spaceQuotaBytes: bigint
  readonly startsAt: Date
  readonly endsAt: Date
}

/** Planned half-open `[startsAt, endsAt)` interval for a new membership purchase or grant. */
export interface PlannedMembershipPeriod {
  readonly kind: 'start' | 'renew'
  readonly startsAt: Date
  readonly endsAt: Date
  readonly immediateGrant: boolean
}

/** Effective tier, quotas, active add-ons, and next transition timestamps at a given instant. */
export interface ResolvedAccountEntitlements {
  readonly tier: string
  readonly activePeriodId: string | null
  readonly startsAt: Date | null
  readonly endsAt: Date | null
  readonly nextGrantAt: Date | null
  readonly nextChangeAt: Date | null
  readonly features: readonly string[]
  readonly quotas: {
    readonly monthlyCredits: bigint
    readonly concurrency: number
    readonly spaceQuotaBytes: bigint
  }
  readonly activeAddons: readonly StoredAccountAddon[]
  readonly membership: MembershipView
}

function assertValidDate(date: Date, label: string): void {
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid ${label} timestamp`)
}

function assertPositiveMonths(months: number): void {
  if (!Number.isSafeInteger(months) || months < 1) {
    throw new RangeError('Period months must be a positive safe integer')
  }
}

/**
 * Adds UTC calendar months while preserving time-of-day and clamping short month ends
 * (for example, 31 January + 1 month = 28/29 February, + 2 months = 31 March).
 *
 * @param date Anchor UTC timestamp.
 * @param months Integer calendar month offset.
 * @returns Shifted UTC timestamp.
 */
export function addCalendarMonths(date: Date, months: number): Date {
  assertValidDate(date, 'anchor')
  if (!Number.isSafeInteger(months)) throw new RangeError('Calendar month offset must be a safe integer')
  const result = new Date(date.getTime())
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(day, lastDay))
  return result
}

/**
 * Computes the scheduled UTC timestamp for a 1-based grant month within a period anchored at `startsAt`.
 *
 * @param startsAt Period start and monthly anchor timestamp.
 * @param periodMonths Total months covered by the period.
 * @param month One-based month index (`1..periodMonths`).
 * @returns Scheduled grant timestamp, or `null` when `month` is out of range.
 */
export function periodGrantAt(startsAt: Date, periodMonths: number, month: number): Date | null {
  assertValidDate(startsAt, 'period start')
  assertPositiveMonths(periodMonths)
  if (!Number.isSafeInteger(month) || month < 1 || month > periodMonths) return null
  return addCalendarMonths(startsAt, month - 1)
}

/**
 * Lists all 1-based month indices of `period` whose scheduled grant timestamp is at or before `now`.
 * Queued renewals (`startsAt > now`) return an empty list so future periods are never pre-granted.
 *
 * @param period Period schedule and monthly credit amount.
 * @param now Reference server timestamp.
 * @returns Due 1-based month indices in ascending order.
 */
export function dueGrantMonths(
  period: Pick<StoredMembershipPeriod, 'startsAt' | 'endsAt' | 'periodMonths' | 'monthlyCredits'>,
  now: Date,
): number[] {
  assertValidDate(now, 'now')
  assertValidDate(period.startsAt, 'period start')
  assertValidDate(period.endsAt, 'period end')
  assertPositiveMonths(period.periodMonths)
  if (period.monthlyCredits <= 0n || period.startsAt.getTime() > now.getTime()) return []
  const due: number[] = []
  for (let month = 1; month <= period.periodMonths; month += 1) {
    const grantAt = addCalendarMonths(period.startsAt, month - 1)
    if (grantAt.getTime() >= period.endsAt.getTime() || grantAt.getTime() > now.getTime()) break
    due.push(month)
  }
  return due
}

/**
 * Plans the `[startsAt, endsAt)` window for purchasing or granting `periodMonths` of `tier`.
 * - Without an unexpired period, starts immediately at `now`.
 * - With an active chain of the same `tier`, appends contiguously to the chain's expiry without pre-granting.
 * - With any active or scheduled period of another tier (or an overlapping scheduled gap), throws `HUA_ORDER_TIER_CONFLICT`.
 *
 * @param now Reference server timestamp.
 * @param periods Account's existing membership periods.
 * @param tier Target membership tier key.
 * @param periodMonths Duration in calendar months.
 * @returns Planned interval and whether month 1 is immediately due.
 */
export function planMembershipPeriod(
  now: Date,
  periods: readonly Pick<StoredMembershipPeriod, 'tier' | 'startsAt' | 'endsAt'>[],
  tier: string,
  periodMonths: number,
): PlannedMembershipPeriod {
  assertValidDate(now, 'now')
  assertPositiveMonths(periodMonths)
  if (!tier) throw new RangeError('Membership tier must be non-empty')

  const live = periods
    .filter(period => period.endsAt.getTime() > now.getTime())
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())

  const first = live[0]
  if (!first) {
    const startsAt = new Date(now.getTime())
    return { kind: 'start', startsAt, endsAt: addCalendarMonths(startsAt, periodMonths), immediateGrant: true }
  }

  if (live.some(period => period.tier !== tier)) {
    throw new GrowthError('HUA_ORDER_TIER_CONFLICT', 'Cannot purchase a different membership tier before the current membership expires')
  }

  if (first.startsAt.getTime() > now.getTime()) {
    const startsAt = new Date(now.getTime())
    const endsAt = addCalendarMonths(startsAt, periodMonths)
    if (endsAt.getTime() > first.startsAt.getTime()) {
      throw new GrowthError('HUA_ORDER_TIER_CONFLICT', 'Membership period overlaps a scheduled period')
    }
    return { kind: 'start', startsAt, endsAt, immediateGrant: true }
  }

  let chainEnd = first.endsAt
  for (let index = 1; index < live.length; index += 1) {
    const next = live[index]!
    if (next.startsAt.getTime() === chainEnd.getTime()) {
      chainEnd = next.endsAt
      continue
    }
    const startsAt = new Date(chainEnd.getTime())
    const endsAt = addCalendarMonths(startsAt, periodMonths)
    if (endsAt.getTime() > next.startsAt.getTime()) {
      throw new GrowthError('HUA_ORDER_TIER_CONFLICT', 'Membership renewal overlaps a scheduled period')
    }
    return { kind: 'renew', startsAt, endsAt, immediateGrant: false }
  }

  const startsAt = new Date(chainEnd.getTime())
  return { kind: 'renew', startsAt, endsAt: addCalendarMonths(startsAt, periodMonths), immediateGrant: false }
}

/**
 * Plans the `[startsAt, endsAt)` window for an independent space add-on starting at `now`.
 *
 * @param now Reference server timestamp.
 * @param periodMonths Add-on duration in calendar months.
 * @returns Half-open active interval for the add-on.
 */
export function planAddonWindow(now: Date, periodMonths: number): { startsAt: Date; endsAt: Date } {
  assertValidDate(now, 'now')
  assertPositiveMonths(periodMonths)
  const startsAt = new Date(now.getTime())
  return { startsAt, endsAt: addCalendarMonths(startsAt, periodMonths) }
}

function firstGrantAfter(
  period: Pick<StoredMembershipPeriod, 'startsAt' | 'endsAt' | 'periodMonths' | 'monthlyCredits'>,
  now: Date,
): Date | null {
  if (period.monthlyCredits <= 0n || period.periodMonths < 1) return null
  const diff = (now.getUTCFullYear() - period.startsAt.getUTCFullYear()) * 12
    + (now.getUTCMonth() - period.startsAt.getUTCMonth())
  const startOffset = Math.max(0, diff)
  for (const offset of [startOffset, startOffset + 1]) {
    if (offset >= period.periodMonths) return null
    const grantAt = addCalendarMonths(period.startsAt, offset)
    if (grantAt.getTime() >= period.endsAt.getTime()) return null
    if (grantAt.getTime() > now.getTime()) return grantAt
  }
  return null
}

/**
 * Resolves the effective tier, contiguous renewal expiry, next monthly grant, stacked add-on capacity,
 * and next entitlement transition timestamp at `now` using `[startsAt, endsAt)` half-open semantics.
 *
 * @param now Reference server timestamp.
 * @param periods Account membership periods (expired entries are ignored).
 * @param addons Account space add-on grants (expired entries are ignored).
 * @returns Effective entitlements and `/v1/membership` view.
 */
export function resolveAccountEntitlements(
  now: Date,
  periods: readonly StoredMembershipPeriod[],
  addons: readonly StoredAccountAddon[],
): ResolvedAccountEntitlements {
  assertValidDate(now, 'now')
  const nowMs = now.getTime()

  const livePeriods = periods
    .filter(period => period.endsAt.getTime() > nowMs)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const activePeriod = livePeriods.find(
    period => period.startsAt.getTime() <= nowMs && nowMs < period.endsAt.getTime(),
  ) ?? null

  const chain: StoredMembershipPeriod[] = []
  if (activePeriod) {
    chain.push(activePeriod)
    for (const period of livePeriods) {
      if (period.id === activePeriod.id) continue
      const tail = chain.at(-1)!
      if (period.startsAt.getTime() === tail.endsAt.getTime() && period.tier === activePeriod.tier) {
        chain.push(period)
      }
    }
  }

  let nextGrantAt: Date | null = null
  for (const period of chain) {
    const candidate = firstGrantAfter(period, now)
    if (candidate && (!nextGrantAt || candidate.getTime() < nextGrantAt.getTime())) {
      nextGrantAt = candidate
    }
  }

  const activeAddons = addons
    .filter(addon => addon.startsAt.getTime() <= nowMs && nowMs < addon.endsAt.getTime())
    .sort((a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime()
      || a.endsAt.getTime() - b.endsAt.getTime()
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  let spaceQuotaBytes = activePeriod ? activePeriod.spaceQuotaBytes : 0n
  for (const addon of activeAddons) {
    if (addon.spaceQuotaBytes < 0n) throw new RangeError('Add-on space quota cannot be negative')
    spaceQuotaBytes += addon.spaceQuotaBytes
  }

  let nextChangeAt: Date | null = null
  const considerChange = (candidate: Date) => {
    const ms = candidate.getTime()
    if (ms > nowMs && (!nextChangeAt || ms < nextChangeAt.getTime())) {
      nextChangeAt = new Date(ms)
    }
  }
  for (const period of livePeriods) {
    considerChange(period.startsAt)
    considerChange(period.endsAt)
  }
  for (const addon of addons) {
    if (addon.endsAt.getTime() <= nowMs) continue
    considerChange(addon.startsAt)
    considerChange(addon.endsAt)
  }

  const tier = activePeriod ? activePeriod.tier : 'free'
  const startsAt = activePeriod ? new Date(activePeriod.startsAt.getTime()) : null
  const endsAt = chain.length ? new Date(chain.at(-1)!.endsAt.getTime()) : null
  const features = activePeriod ? [...activePeriod.features] : []
  const quotas = {
    monthlyCredits: activePeriod ? activePeriod.monthlyCredits : 0n,
    concurrency: activePeriod ? activePeriod.concurrency : 1,
    spaceQuotaBytes,
  }

  return {
    tier,
    activePeriodId: activePeriod?.id ?? null,
    startsAt,
    endsAt,
    nextGrantAt,
    nextChangeAt,
    features,
    quotas,
    activeAddons,
    membership: {
      tier,
      starts_at: startsAt ? startsAt.toISOString() : null,
      ends_at: endsAt ? endsAt.toISOString() : null,
      next_grant_at: nextGrantAt ? nextGrantAt.toISOString() : null,
      addons: activeAddons.map(addon => ({
        product_id: addon.productId,
        starts_at: addon.startsAt.toISOString(),
        ends_at: addon.endsAt.toISOString(),
        space_quota_bytes: String(addon.spaceQuotaBytes),
      })),
    },
  }
}

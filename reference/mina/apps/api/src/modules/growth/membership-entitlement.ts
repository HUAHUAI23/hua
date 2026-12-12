/**
 * What buying a plan does to an account's membership (docs/design/payments, "Membership rules").
 * Pure, so the checkout preview and the fulfilment compute exactly the same thing.
 */
import type { MembershipSource } from '@mina/contracts/modules/growth'

const DAY_MS = 86_400_000

/** Adds calendar months, clamping month-end dates (31 January + 1 month = 28/29 February). */
export const addCalendarMonths = (date: Date, months: number): Date => {
  const result = new Date(date)
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(day, lastDay))
  return result
}

export interface CurrentMembership {
  /** The account's own tier, whatever its expiry; null when it follows the default. */
  tierId: string | null
  /** Null with a tier: permanent. */
  endsAt: Date | null
  source: MembershipSource | null
}

/** A period that has not been superseded. */
export interface LivePeriod {
  source: MembershipSource
  startsAt: Date
  endsAt: Date | null
  paidMinor: number
  carriedMinor: number
}

export interface PurchasePlan {
  tierId: string
  durationDays: number
  priceMinor: number
}

export interface PurchaseOutcome {
  kind: 'start' | 'extend' | 'switch'
  startsAt: Date
  endsAt: Date
  /** Value moved from the current paid membership into this one, in minor units. */
  carriedMinor: number
  carriedDays: number
  /** The current periods stop counting (a switch). */
  supersede: boolean
}

export const isActive = (current: CurrentMembership, now: Date): boolean =>
  current.tierId !== null && (current.endsAt === null || current.endsAt.getTime() > now.getTime())

/** Shared gift rule for spreadsheet grants and vouchers: switch immediately and carry finite time forward. */
export const planMembershipGift = (
  now: Date,
  current: Pick<CurrentMembership, 'tierId' | 'endsAt'>,
  duration: { unit: 'days' | 'months'; amount: number },
): { startsAt: Date; endsAt: Date } | undefined => {
  if (current.tierId && current.endsAt === null) return undefined
  const base = current.tierId && current.endsAt && current.endsAt > now ? current.endsAt : now
  const endsAt = duration.unit === 'months'
    ? addCalendarMonths(base, duration.amount)
    : new Date(base.getTime() + duration.amount * 86_400_000)
  return { startsAt: now, endsAt }
}

/** Excel grants stay in calendar months while sharing the voucher gift semantics. */
export const planAdminMembershipGrant = (now: Date, current: Pick<CurrentMembership, 'tierId' | 'endsAt'>, months: number) =>
  planMembershipGift(now, current, { unit: 'months', amount: months })

/** The unused part of what was paid for the periods still running or still to come. */
export const remainingPaidValue = (periods: readonly LivePeriod[], now: Date): number => {
  let total = 0
  for (const period of periods) {
    if (period.source !== 'purchase' || !period.endsAt || period.endsAt.getTime() <= now.getTime()) continue
    const value = period.paidMinor + period.carriedMinor
    const length = period.endsAt.getTime() - period.startsAt.getTime()
    if (value <= 0 || length <= 0) continue
    const left = period.endsAt.getTime() - Math.max(period.startsAt.getTime(), now.getTime())
    total += Math.floor(value * Math.min(left, length) / length)
  }
  return total
}

/**
 * - No active membership: starts now.
 * - Same tier: extends from the current end (a trial included). A permanent one cannot be bought: undefined.
 * - Another tier: switches now; what is left of paid periods becomes extra days at the new plan's daily price.
 */
export const planPurchase = (now: Date, current: CurrentMembership, periods: readonly LivePeriod[], plan: PurchasePlan): PurchaseOutcome | undefined => {
  const days = (count: number) => count * DAY_MS
  if (!isActive(current, now)) {
    return { kind: 'start', startsAt: now, endsAt: new Date(now.getTime() + days(plan.durationDays)), carriedMinor: 0, carriedDays: 0, supersede: false }
  }
  if (current.tierId === plan.tierId) {
    if (!current.endsAt) return undefined
    return { kind: 'extend', startsAt: current.endsAt, endsAt: new Date(current.endsAt.getTime() + days(plan.durationDays)), carriedMinor: 0, carriedDays: 0, supersede: false }
  }
  const remaining = remainingPaidValue(periods, now)
  const carriedDays = Math.floor(remaining * plan.durationDays / plan.priceMinor)
  // Only the value of whole days moves; a fraction of a day's worth is not carried.
  const carriedMinor = Math.floor(carriedDays * plan.priceMinor / plan.durationDays)
  return {
    kind: 'switch',
    startsAt: now,
    endsAt: new Date(now.getTime() + days(plan.durationDays + carriedDays)),
    carriedMinor,
    carriedDays,
    supersede: true,
  }
}

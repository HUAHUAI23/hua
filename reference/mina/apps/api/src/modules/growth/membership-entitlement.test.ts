import { describe, expect, test } from 'bun:test'

import { planMembershipGift, planPurchase, remainingPaidValue, type CurrentMembership, type LivePeriod } from './membership-entitlement'

const DAY = 86_400_000
const now = new Date(Date.UTC(2026, 9, 13))
const at = (days: number) => new Date(now.getTime() + days * DAY)
const none: CurrentMembership = { tierId: null, endsAt: null, source: null }
const pro = { tierId: 'pro', durationDays: 30, priceMinor: 3000 }
const max = { tierId: 'max', durationDays: 30, priceMinor: 9000 }

describe('membership purchases', () => {
  test('without a membership the plan starts now', () => {
    expect(planPurchase(now, none, [], pro)).toMatchObject({ kind: 'start', startsAt: now, endsAt: at(30), carriedDays: 0, supersede: false })
    // An expired one counts as none.
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(-1), source: 'purchase' }, [], pro)).toMatchObject({ kind: 'start', endsAt: at(30) })
  })

  test('the same tier extends from the current end, a trial included', () => {
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(10), source: 'purchase' }, [], pro)).toMatchObject({ kind: 'extend', startsAt: at(10), endsAt: at(40) })
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(2), source: 'trial' }, [], pro)).toMatchObject({ kind: 'extend', endsAt: at(32) })
  })

  test('a permanent membership of the same tier cannot be bought again', () => {
    expect(planPurchase(now, { tierId: 'pro', endsAt: null, source: 'admin' }, [], pro)).toBeUndefined()
  })

  test('switching tiers converts what is left of paid periods into days of the new tier', () => {
    // Half of a ¥30 month is left: ¥15 buys 5 days of a ¥90 month.
    const periods: LivePeriod[] = [{ source: 'purchase', startsAt: at(-15), endsAt: at(15), paidMinor: 3000, carriedMinor: 0 }]
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(15), source: 'purchase' }, periods, max))
      .toMatchObject({ kind: 'switch', startsAt: now, endsAt: at(35), carriedDays: 5, carriedMinor: 1500, supersede: true })
  })

  test('a queued extension counts in full, and trial or assigned time carries nothing', () => {
    const periods: LivePeriod[] = [
      { source: 'purchase', startsAt: at(-15), endsAt: at(15), paidMinor: 3000, carriedMinor: 0 },
      { source: 'purchase', startsAt: at(15), endsAt: at(45), paidMinor: 3000, carriedMinor: 0 },
      { source: 'trial', startsAt: at(-1), endsAt: at(2), paidMinor: 0, carriedMinor: 0 },
      { source: 'admin', startsAt: at(-1), endsAt: null, paidMinor: 0, carriedMinor: 0 },
    ]
    expect(remainingPaidValue(periods, now)).toBe(4500)
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(45), source: 'purchase' }, periods, max)).toMatchObject({ carriedDays: 15, endsAt: at(45) })
    expect(planPurchase(now, { tierId: 'pro', endsAt: at(2), source: 'trial' }, [periods[2]!], max)).toMatchObject({ kind: 'switch', carriedDays: 0, endsAt: at(30) })
  })

  test('value carried into a switched period moves again on the next switch', () => {
    const periods: LivePeriod[] = [{ source: 'purchase', startsAt: at(-10), endsAt: at(30), paidMinor: 9000, carriedMinor: 3000 }]
    // ¥120 over 40 days, 30 left: ¥90 buys 90 days at ¥1 a day.
    expect(planPurchase(now, { tierId: 'max', endsAt: at(30), source: 'purchase' }, periods, pro)).toMatchObject({ carriedDays: 90, endsAt: at(120) })
  })
})

describe('shared membership gifts', () => {
  test('a voucher starts immediately without an active membership and adds exact days', () => {
    expect(planMembershipGift(now, none, { unit: 'days', amount: 30 })).toEqual({ startsAt: now, endsAt: at(30) })
  })

  test('switches to the gifted tier and appends days to a finite remaining period', () => {
    expect(planMembershipGift(now, { tierId: 'old-tier', endsAt: at(12) }, { unit: 'days', amount: 30 }))
      .toEqual({ startsAt: now, endsAt: at(42) })
  })

  test('starts expired membership gifts now and rejects finite gifts for permanent members', () => {
    expect(planMembershipGift(now, { tierId: 'old-tier', endsAt: at(-1) }, { unit: 'days', amount: 7 }))
      .toEqual({ startsAt: now, endsAt: at(7) })
    expect(planMembershipGift(now, { tierId: 'permanent', endsAt: null }, { unit: 'days', amount: 7 })).toBeUndefined()
  })

  test('keeps spreadsheet grant duration in calendar months', () => {
    const monthEnd = new Date(Date.UTC(2026, 0, 31))
    expect(planMembershipGift(monthEnd, none, { unit: 'months', amount: 1 })?.endsAt.toISOString())
      .toBe('2026-02-28T00:00:00.000Z')
  })
})

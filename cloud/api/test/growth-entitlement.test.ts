import { describe, expect, it } from 'bun:test'
import { commerceSchemas } from '../src/contracts/commerce.ts'
import {
  addCalendarMonths,
  dueGrantMonths,
  GrowthError,
  periodGrantAt,
  planAddonWindow,
  planMembershipPeriod,
  resolveAccountEntitlements,
  type StoredAccountAddon,
  type StoredMembershipPeriod,
} from '../src/growth/entitlement.ts'

const utc = (iso: string) => new Date(iso)

function makePeriod(overrides: Partial<StoredMembershipPeriod> & Pick<StoredMembershipPeriod, 'id' | 'startsAt' | 'endsAt'>): StoredMembershipPeriod {
  return {
    tier: 'pro',
    features: ['video'],
    periodMonths: 1,
    monthlyCredits: 1000n,
    concurrency: 3,
    spaceQuotaBytes: 10_737_418_240n,
    ...overrides,
  }
}

function makeAddon(overrides: Partial<StoredAccountAddon> & Pick<StoredAccountAddon, 'id' | 'startsAt' | 'endsAt'>): StoredAccountAddon {
  return {
    productId: 'space-100g',
    spaceQuotaBytes: 107_374_182_400n,
    ...overrides,
  }
}

describe('growth calendar and month-end anchors', () => {
  it('clamps short month ends across non-leap, leap, and century years while preserving time-of-day', () => {
    const jan31NonLeap = utc('2027-01-31T14:25:36.789Z')
    expect(addCalendarMonths(jan31NonLeap, 1).toISOString()).toBe('2027-02-28T14:25:36.789Z')
    expect(addCalendarMonths(jan31NonLeap, 2).toISOString()).toBe('2027-03-31T14:25:36.789Z')
    expect(addCalendarMonths(jan31NonLeap, 3).toISOString()).toBe('2027-04-30T14:25:36.789Z')
    expect(addCalendarMonths(jan31NonLeap, 4).toISOString()).toBe('2027-05-31T14:25:36.789Z')

    const jan31Leap = utc('2028-01-31T23:59:59.999Z')
    expect(addCalendarMonths(jan31Leap, 1).toISOString()).toBe('2028-02-29T23:59:59.999Z')
    expect(addCalendarMonths(jan31Leap, 2).toISOString()).toBe('2028-03-31T23:59:59.999Z')

    const leapDay = utc('2028-02-29T08:00:00.000Z')
    expect(addCalendarMonths(leapDay, 12).toISOString()).toBe('2029-02-28T08:00:00.000Z')
    expect(addCalendarMonths(leapDay, 48).toISOString()).toBe('2032-02-29T08:00:00.000Z')

    expect(addCalendarMonths(utc('2100-01-31T00:00:00.000Z'), 1).toISOString()).toBe('2100-02-28T00:00:00.000Z')
    expect(addCalendarMonths(utc('2000-01-31T00:00:00.000Z'), 1).toISOString()).toBe('2000-02-29T00:00:00.000Z')
  })

  it('schedules annual monthly grants on the original purchase anchor after short months', () => {
    const startsAt = utc('2027-01-31T09:00:00.000Z')
    const endsAt = addCalendarMonths(startsAt, 12)
    const schedule = Array.from({ length: 12 }, (_, i) => periodGrantAt(startsAt, 12, i + 1)?.toISOString())
    expect(schedule).toEqual([
      '2027-01-31T09:00:00.000Z',
      '2027-02-28T09:00:00.000Z',
      '2027-03-31T09:00:00.000Z',
      '2027-04-30T09:00:00.000Z',
      '2027-05-31T09:00:00.000Z',
      '2027-06-30T09:00:00.000Z',
      '2027-07-31T09:00:00.000Z',
      '2027-08-31T09:00:00.000Z',
      '2027-09-30T09:00:00.000Z',
      '2027-10-31T09:00:00.000Z',
      '2027-11-30T09:00:00.000Z',
      '2027-12-31T09:00:00.000Z',
    ])
    expect(periodGrantAt(startsAt, 12, 0)).toBeNull()
    expect(periodGrantAt(startsAt, 12, 13)).toBeNull()

    const annual = { startsAt, endsAt, periodMonths: 12, monthlyCredits: 1000n }
    expect(dueGrantMonths(annual, utc('2027-01-31T08:59:59.999Z'))).toEqual([])
    expect(dueGrantMonths(annual, startsAt)).toEqual([1])
    expect(dueGrantMonths(annual, utc('2027-02-28T09:00:00.000Z'))).toEqual([1, 2])
    expect(dueGrantMonths(annual, utc('2027-03-28T09:00:00.000Z'))).toEqual([1, 2])
    expect(dueGrantMonths(annual, utc('2027-03-31T09:00:00.000Z'))).toEqual([1, 2, 3])
    expect(dueGrantMonths(annual, utc('2028-02-15T00:00:00.000Z'))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })
})

describe('membership purchase, renewal, and cross-tier conflicts', () => {
  it('starts immediately when free or at the exact expiry boundary of a previous tier', () => {
    const now = utc('2028-01-31T10:00:00.000Z')
    expect(planMembershipPeriod(now, [], 'pro', 1)).toEqual({
      kind: 'start',
      startsAt: now,
      endsAt: utc('2028-02-29T10:00:00.000Z'),
      immediateGrant: true,
    })

    // Half-open [starts_at, ends_at): at ends_at === now, the old studio period has expired.
    const expiredAtBoundary = [{ tier: 'studio', startsAt: utc('2027-12-31T10:00:00.000Z'), endsAt: now }]
    expect(planMembershipPeriod(now, expiredAtBoundary, 'pro', 1)).toEqual({
      kind: 'start',
      startsAt: now,
      endsAt: utc('2028-02-29T10:00:00.000Z'),
      immediateGrant: true,
    })
  })

  it('chains same-tier renewals from the latest contiguous expiry without pre-granting', () => {
    const now = utc('2028-01-20T00:00:00.000Z')
    const p1 = { tier: 'pro', startsAt: utc('2028-01-10T00:00:00.000Z'), endsAt: utc('2028-02-10T00:00:00.000Z') }
    const firstRenewal = planMembershipPeriod(now, [p1], 'pro', 1)
    expect(firstRenewal).toEqual({
      kind: 'renew',
      startsAt: utc('2028-02-10T00:00:00.000Z'),
      endsAt: utc('2028-03-10T00:00:00.000Z'),
      immediateGrant: false,
    })

    const p2 = { tier: 'pro', startsAt: firstRenewal.startsAt, endsAt: firstRenewal.endsAt }
    const secondRenewal = planMembershipPeriod(now, [p1, p2], 'pro', 12)
    expect(secondRenewal).toEqual({
      kind: 'renew',
      startsAt: utc('2028-03-10T00:00:00.000Z'),
      endsAt: utc('2029-03-10T00:00:00.000Z'),
      immediateGrant: false,
    })
  })

  it('rejects cross-tier purchases with 409 HUA_ORDER_TIER_CONFLICT while active', () => {
    const now = utc('2028-02-10T00:00:00.000Z')
    const active = [{ tier: 'pro', startsAt: utc('2028-01-10T00:00:00.000Z'), endsAt: utc('2028-02-10T00:00:00.001Z') }]
    try {
      planMembershipPeriod(now, active, 'studio', 1)
      throw new Error('Expected cross-tier conflict')
    } catch (error) {
      expect(error).toBeInstanceOf(GrowthError)
      expect(error).toMatchObject({ code: 'HUA_ORDER_TIER_CONFLICT', status: 409, retryable: false })
    }
  })
})

describe('add-on stacking and expiry resolution', () => {
  it('stacks overlapping capacity add-ons across int64 values without changing tier and expires on [startsAt, endsAt)', () => {
    const t0 = utc('2028-01-31T00:00:00.000Z')
    const p1 = makePeriod({
      id: '019b0000-0000-7000-8000-000000000010',
      tier: 'studio',
      periodMonths: 12,
      monthlyCredits: 2000n,
      spaceQuotaBytes: 9007199254740993n,
      startsAt: t0,
      endsAt: addCalendarMonths(t0, 12),
    })
    const a1Window = planAddonWindow(t0, 1)
    const a2Start = utc('2028-02-15T00:00:00.000Z')
    const a2Window = planAddonWindow(a2Start, 1)
    const addons: StoredAccountAddon[] = [
      makeAddon({ id: '019b0000-0000-7000-8000-000000000021', productId: 'pack-a', spaceQuotaBytes: 9007199254740995n, ...a1Window }),
      makeAddon({ id: '019b0000-0000-7000-8000-000000000022', productId: 'pack-b', spaceQuotaBytes: 1000n, ...a2Window }),
    ]

    // At 2028-02-20: studio + pack-a + pack-b all active; next grant is leap Feb 29; next entitlement change is Feb 29 (pack-a ends).
    const midFeb = resolveAccountEntitlements(utc('2028-02-20T00:00:00.000Z'), [p1], addons)
    expect(midFeb.tier).toBe('studio')
    expect(midFeb.quotas.spaceQuotaBytes).toBe(9007199254740993n + 9007199254740995n + 1000n)
    expect(midFeb.nextGrantAt?.toISOString()).toBe('2028-02-29T00:00:00.000Z')
    expect(midFeb.nextChangeAt?.toISOString()).toBe('2028-02-29T00:00:00.000Z')
    expect(commerceSchemas.Membership.parse(midFeb.membership)).toEqual({
      tier: 'studio',
      starts_at: '2028-01-31T00:00:00.000Z',
      ends_at: '2029-01-31T00:00:00.000Z',
      next_grant_at: '2028-02-29T00:00:00.000Z',
      addons: [
        {
          product_id: 'pack-a',
          starts_at: '2028-01-31T00:00:00.000Z',
          ends_at: '2028-02-29T00:00:00.000Z',
          space_quota_bytes: '9007199254740995',
        },
        {
          product_id: 'pack-b',
          starts_at: '2028-02-15T00:00:00.000Z',
          ends_at: '2028-03-15T00:00:00.000Z',
          space_quota_bytes: '1000',
        },
      ],
    })

    // Exact boundary 2028-02-29T00:00:00.000Z: pack-a has expired, month 2 grant is now due so next_grant_at advances to Mar 31.
    const onLeapEnd = resolveAccountEntitlements(utc('2028-02-29T00:00:00.000Z'), [p1], addons)
    expect(onLeapEnd.quotas.spaceQuotaBytes).toBe(9007199254740993n + 1000n)
    expect(onLeapEnd.nextGrantAt?.toISOString()).toBe('2028-03-31T00:00:00.000Z')
    expect(onLeapEnd.nextChangeAt?.toISOString()).toBe('2028-03-15T00:00:00.000Z')
    expect(onLeapEnd.membership.addons.map(addon => addon.product_id)).toEqual(['pack-b'])

    // Add-ons remain active on a free account after membership expiry without changing tier.
    const longAddon = makeAddon({
      id: '019b0000-0000-7000-8000-000000000023',
      productId: 'pack-annual',
      spaceQuotaBytes: 5000n,
      startsAt: utc('2028-06-01T00:00:00.000Z'),
      endsAt: utc('2029-06-01T00:00:00.000Z'),
    })
    const afterMembershipExpiry = resolveAccountEntitlements(utc('2029-01-31T00:00:00.000Z'), [p1], [...addons, longAddon])
    expect(afterMembershipExpiry.tier).toBe('free')
    expect(afterMembershipExpiry.startsAt).toBeNull()
    expect(afterMembershipExpiry.endsAt).toBeNull()
    expect(afterMembershipExpiry.nextGrantAt).toBeNull()
    expect(afterMembershipExpiry.quotas).toEqual({ monthlyCredits: 0n, concurrency: 1, spaceQuotaBytes: 5000n })
    expect(afterMembershipExpiry.nextChangeAt?.toISOString()).toBe('2029-06-01T00:00:00.000Z')
    expect(afterMembershipExpiry.membership).toEqual({
      tier: 'free',
      starts_at: null,
      ends_at: null,
      next_grant_at: null,
      addons: [{
        product_id: 'pack-annual',
        starts_at: '2028-06-01T00:00:00.000Z',
        ends_at: '2029-06-01T00:00:00.000Z',
        space_quota_bytes: '5000',
      }],
    })
  })

  it('merges contiguous same-tier renewals into ends_at and exposes the queued period first month as next_grant_at', () => {
    const p1 = makePeriod({
      id: '019b0000-0000-7000-8000-000000000031',
      tier: 'pro',
      periodMonths: 1,
      monthlyCredits: 500n,
      spaceQuotaBytes: 100n,
      startsAt: utc('2028-01-31T00:00:00.000Z'),
      endsAt: utc('2028-02-29T00:00:00.000Z'),
    })
    const p2 = makePeriod({
      id: '019b0000-0000-7000-8000-000000000032',
      tier: 'pro',
      periodMonths: 1,
      monthlyCredits: 800n,
      spaceQuotaBytes: 200n,
      startsAt: utc('2028-02-29T00:00:00.000Z'),
      endsAt: utc('2028-03-29T00:00:00.000Z'),
    })

    const beforeRenewalTakesEffect = resolveAccountEntitlements(utc('2028-02-10T00:00:00.000Z'), [p1, p2], [])
    expect(beforeRenewalTakesEffect.activePeriodId).toBe(p1.id)
    // Active period's pinned benefits stay in force until Feb 29, while user-visible expiry reflects the renewal.
    expect(beforeRenewalTakesEffect.quotas).toEqual({ monthlyCredits: 500n, concurrency: 3, spaceQuotaBytes: 100n })
    expect(beforeRenewalTakesEffect.membership).toEqual({
      tier: 'pro',
      starts_at: '2028-01-31T00:00:00.000Z',
      ends_at: '2028-03-29T00:00:00.000Z',
      next_grant_at: '2028-02-29T00:00:00.000Z',
      addons: [],
    })
    expect(beforeRenewalTakesEffect.nextChangeAt?.toISOString()).toBe('2028-02-29T00:00:00.000Z')
  })
})

import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import { MembershipSchedule } from '../src/schedule.ts'
import { createFakeAccount } from './account-fixture.ts'
import { createCommerceServer, failure } from './commerce-server.ts'
import { iat, keys } from './tokens.ts'

const START = iat * 1000
const HOUR = 3_600_000
const iso = (at: number): string => new Date(at).toISOString()
const realSetImmediate = setImmediate

beforeEach(() => { vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe('MembershipSchedule', () => {
  function setup(checkIntervalMs = 600_000) {
    const clock = { skew: 0 }
    const membership = { tier: 'pro', startsAt: null, endsAt: null as number | null, nextGrantAt: null as number | null, addons: [] as entitlement.MembershipAddonView[] }
    const due: number[] = []
    const schedule = new MembershipSchedule({
      now: () => Date.now() + clock.skew,
      read: async () => structuredClone(membership),
      onDue: () => { due.push(Date.now() - START); schedule.refresh() },
      retryDelay: () => null,
      checkIntervalMs,
    })
    return { clock, membership, due, schedule }
  }

  it('fires at each known instant and reads again while the server settles the change', async () => {
    const test = setup()
    test.membership.endsAt = START + 3 * HOUR
    test.membership.nextGrantAt = START + HOUR
    test.membership.addons = [{ productId: 'space', startsAt: START - HOUR, endsAt: START + 2 * HOUR, spaceQuotaBytes: '1' }]
    test.schedule.refresh()
    await vi.advanceTimersByTimeAsync(HOUR - 1)
    expect(test.due).toEqual([])
    test.membership.nextGrantAt = null
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(test.due).toEqual([HOUR, HOUR + 5_000, HOUR + 60_000, HOUR + 300_000])
    test.membership.addons = []
    await vi.advanceTimersByTimeAsync(HOUR)
    test.membership.endsAt = null
    await vi.advanceTimersByTimeAsync(48 * HOUR)
    expect(test.due.filter(at => at % HOUR === 0)).toEqual([HOUR, 2 * HOUR, 3 * HOUR])
    expect(test.due).toHaveLength(12)
  })

  it('notices an instant that passed during sleep within one check interval', async () => {
    const test = setup(60_000)
    test.membership.endsAt = START + 5 * HOUR
    test.schedule.refresh()
    await vi.advanceTimersByTimeAsync(1_000)
    test.clock.skew = 6 * HOUR
    test.membership.endsAt = null
    await vi.advanceTimersByTimeAsync(60_000)
    expect(test.due[0]).toBeLessThanOrEqual(61_000)
  })

  it('keeps reading until the server also passes the instant when the local clock runs ahead', async () => {
    const test = setup()
    test.clock.skew = HOUR
    test.membership.endsAt = START + HOUR
    test.schedule.refresh()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(test.due.at(-1)).toBeGreaterThan(HOUR - 300_000)
    test.membership.endsAt = null
    await vi.advanceTimersByTimeAsync(HOUR)
    const count = test.due.length
    await vi.advanceTimersByTimeAsync(24 * HOUR)
    expect(test.due).toHaveLength(count)
  })

  it('stops with no timer left', async () => {
    const test = setup()
    test.membership.endsAt = START + HOUR
    test.schedule.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    test.schedule.stop()
    expect(vi.getTimerCount()).toBe(0)
    test.schedule.refresh()
    test.schedule.stop()
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(test.due).toEqual([])
  })
})

describe('CloudEntitlements membership schedule', () => {
  it('refreshes entitlement and balance when credits are granted, long before the token expires', async () => {
    const { database, cleanup } = openTestDatabase()
    const ctx = new Context()
    try {
      ctx.provide('huaDb', database)
      await ctx.plugin(entitlement)
      const server = createCommerceServer(Date.now)
      server.membership.next_grant_at = iso(START + HOUR)
      let failures = 1
      server.hooks.before = op => op.name === 'getMembership' && failures-- > 0 ? failure(503, 'HUA_API_INTERNAL') : undefined
      const fake = createFakeAccount(op => server.respond(op))
      const service = new entitlement.CloudEntitlements(ctx, {
        db: database, account: fake.account, keysFor: () => keys, maxRetryBackoffMs: 60_000,
      })
      const settle = async () => {
        do await new Promise<void>(resolve => { realSetImmediate(resolve) }); while (service.getState().refreshing)
      }
      const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle() }
      const reads = () => [server.count('getEntitlements'), server.count('getBillingOverview')]

      fake.signIn()
      await settle()
      expect(reads()).toEqual([1, 1])
      // 首次读取会员周期失败，退避后重试。
      await advance(60_000)
      expect(server.count('getMembership')).toBe(2)
      await advance(HOUR - 60_001)
      expect(reads()).toEqual([1, 1])
      server.membership.next_grant_at = iso(START + 800 * HOUR)
      await advance(1)
      expect(reads()).toEqual([2, 2])
      expect(server.count('getMembership')).toBe(3)
      await advance(5_000)
      expect(reads()).toEqual([3, 3])

      // 断网后不再计时。
      fake.goOffline()
      await settle()
      const offline = reads()
      await advance(HOUR)
      expect(reads()).toEqual(offline)
    } finally {
      await ctx.fiber.dispose()
      cleanup()
    }
    expect(vi.getTimerCount()).toBe(0)
  })
})

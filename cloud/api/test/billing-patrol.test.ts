import { describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingGrants } from '../src/billing/grant.ts'
import { HoldPatrol, type ReviewReason } from '../src/billing/patrol.ts'
import { BillingReserves } from '../src/billing/reserve.ts'
import { BillingSettlements } from '../src/billing/settle.ts'
import type { CallRef, CallState } from '../src/contracts/ledger.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { createAccount, insertPaidTopUp, seedDefaultRules } from './billing-fixture.ts'
import { image } from './ledger-contract.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const start = Date.parse('2026-12-20T00:00:00Z')
const after = (seconds: number) => new Date(start + seconds * 1000)

type Fixture = Awaited<ReturnType<typeof setup>>

async function setup(db: CloudDatabase) {
  await upgrade(db)
  await seedDefaultRules(db)
  const account = await createAccount(db)
  const orderId = await insertPaidTopUp(db, account, '100')
  const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
  await db.transaction(tx => grants.grant(tx, account, { kind: 'top_up', orderId }))
  const clock = { now: start }
  // Holds live 60s and at most 600s.
  const reserves = new BillingReserves({
    entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent, clock: () => clock.now,
  })
  const ledger = new BillingSettlements({ db, enqueueEvent, clock: () => clock.now, maxHoldMs: 600_000 })
  const gateway = {
    state: (async () => 'unverified') as (ref: CallRef) => Promise<CallState>,
    checked: [] as CallRef[],
  }
  const alerts: { holdId: string; reason: ReviewReason }[] = []
  const patrol = new HoldPatrol(db, {
    check: async (accountId, ref) => {
      expect(accountId).toBe(account)
      gateway.checked.push(ref)
      return gateway.state(ref)
    },
    ledger,
    renewMs: 60_000,
    reviewMs: 600_000,
    alertAfterMs: 120_000,
    alert: async ({ holdId }, reason) => { alerts.push({ holdId, reason }) },
  })
  const reserve = async () => {
    const ref: CallRef = { kind: 'media', id: uuidv7() }
    const hold = await db.transaction(tx => reserves.reserve(tx, account, ref, 1n, image, { images: 10n }))
    return { ...hold, ref }
  }
  const row = async (holdId: string) => (await db.execute<{
    status: string; expires_at: string; review_reason: string | null
  }>(sql`SELECT status, expires_at, review_reason FROM billing.billing_holds WHERE id = ${holdId}`))[0]!
  const expiry = async (holdId: string) => new Date((await row(holdId)).expires_at)
  /** Run one pass with both clocks at `seconds` after the start. */
  const advance = (seconds: number) => {
    clock.now = after(seconds).getTime()
    return patrol.advance(after(seconds))
  }
  return { db, account, ledger, gateway, alerts, patrol, reserve, row, expiry, advance }
}

const withPatrol = (run: (fixture: Fixture) => Promise<void>) => withDatabase(async db => run(await setup(db)))

describe.skipIf(!hasPostgres)('hold patrol', () => {
  it('leaves a hold alone until its deadline, then renews a running call', () => withPatrol(async fixture => {
    const { gateway, advance, expiry, row, alerts } = fixture
    const hold = await fixture.reserve()
    gateway.state = async () => 'running'
    expect(await advance(59)).toBe(0)
    expect(gateway.checked).toEqual([])

    expect(await advance(61)).toBe(1)
    expect(gateway.checked).toEqual([hold.ref])
    expect(await expiry(hold.holdId)).toEqual(after(121))
    expect(await advance(120)).toBe(0)
    expect(await advance(121)).toBe(1)
    expect(await expiry(hold.holdId)).toEqual(after(181))
    expect(await row(hold.holdId)).toMatchObject({ status: 'held', review_reason: null })
    expect(alerts).toEqual([])
  }))

  it('caps a review at the maximum hold age and waits until that deadline after notifying the operator', () =>
    withPatrol(async fixture => {
      const { gateway, advance, expiry, alerts } = fixture
      const hold = await fixture.reserve()
      gateway.state = async () => 'review'
      expect(await advance(61)).toBe(1)
      expect(await expiry(hold.holdId)).toEqual(after(600))
      expect(alerts).toEqual([{ holdId: hold.holdId, reason: 'unverified' }])
      expect(await advance(599)).toBe(0)
    }))

  it('keeps an unverified hold frozen, backs off and alerts once it has waited too long', () => withPatrol(async fixture => {
    const { account, ledger, gateway, advance, expiry, row, alerts } = fixture
    const hold = await fixture.reserve()

    expect(await advance(61)).toBe(1)
    expect(await row(hold.holdId)).toMatchObject({ status: 'held', review_reason: 'unverified' })
    expect(await advance(75)).toBe(0)
    expect(await advance(76)).toBe(1)
    expect(alerts).toEqual([])

    expect(await advance(180)).toBe(1)
    expect(alerts).toEqual([{ holdId: hold.holdId, reason: 'unverified' }])
    // The wait grows with the age of the hold and stops at five minutes.
    expect(await advance(299)).toBe(0)
    expect(await advance(300)).toBe(1)
    expect(await advance(86_400)).toBe(1)
    expect(await advance(86_699)).toBe(0)
    expect(await advance(86_700)).toBe(1)
    expect(alerts).toHaveLength(4)

    expect(await ledger.lookup(account, hold.ref)).toMatchObject({ status: 'held', H: hold.H })
    expect(await expiry(hold.holdId)).toEqual(after(60))

    // Evidence that the call runs again takes the hold out of the queue.
    gateway.state = async () => 'running'
    await advance(500_000)
    expect(await row(hold.holdId)).toMatchObject({ status: 'held', review_reason: 'over_deadline' })
  }))

  it('clears the queue when a call is verifiably running again', () => withPatrol(async fixture => {
    const { gateway, advance, expiry, row } = fixture
    const hold = await fixture.reserve()
    await advance(61)
    gateway.state = async () => 'running'
    expect(await advance(76)).toBe(1)
    expect(await row(hold.holdId)).toMatchObject({ review_reason: null })
    expect(await expiry(hold.holdId)).toEqual(after(136))
    expect(await advance(136)).toBe(1)
  }))

  it('queues a running call that reached the longest life of its hold', () => withPatrol(async fixture => {
    const { gateway, advance, expiry, row, alerts } = fixture
    const hold = await fixture.reserve()
    gateway.state = async () => 'running'
    await advance(590)
    expect(await expiry(hold.holdId)).toEqual(after(600))
    await advance(600)
    expect(await row(hold.holdId)).toMatchObject({ status: 'held', review_reason: 'over_deadline' })
    expect(alerts).toEqual([])
    await advance(720)
    expect(alerts).toEqual([{ holdId: hold.holdId, reason: 'over_deadline' }])
  }))

  it('keeps the hold when the gateway cannot answer and still checks the others', () => withPatrol(async fixture => {
    const { gateway, advance, row, expiry, alerts } = fixture
    const broken = await fixture.reserve()
    const healthy = await fixture.reserve()
    gateway.state = async ref => {
      if (ref.id === broken.ref.id) throw new Error('Gateway records are unavailable')
      return 'running'
    }
    expect(await advance(61)).toBe(2)
    expect(await row(broken.holdId)).toMatchObject({ status: 'held', review_reason: 'check_failed' })
    expect(await expiry(healthy.holdId)).toEqual(after(121))
    await advance(180)
    expect(alerts).toEqual([{ holdId: broken.holdId, reason: 'check_failed' }])
  }))

  it('writes nothing for a hold that was closed during the check', () => withPatrol(async fixture => {
    const { db, ledger, gateway, advance, row, alerts } = fixture
    const settled = await fixture.reserve()
    const released = await fixture.reserve()
    gateway.state = async ref => {
      const hold = ref.id === settled.ref.id ? settled : released
      await db.transaction(async tx => {
        if (hold === settled) await ledger.settle(tx, hold.holdId, { images: 10n }, 'receipt')
        else await ledger.release(tx, hold.holdId, 'failed_unbilled')
      })
      // A stale answer: the renewal must be refused.
      return hold === settled ? 'closed' : 'running'
    }
    expect(await advance(200)).toBe(2)
    expect(await row(settled.holdId)).toMatchObject({ status: 'settled', review_reason: null })
    expect(await row(released.holdId)).toMatchObject({ status: 'released', review_reason: null })
    expect(await advance(1000)).toBe(0)
    expect(alerts).toEqual([])
  }))

  it('checks each due hold once across concurrent instances', () => withPatrol(async fixture => {
    const { gateway, advance, patrol } = fixture
    for (let index = 0; index < 5; index++) await fixture.reserve()
    await advance(59)
    const claimed = await Promise.all(Array.from({ length: 4 }, () => patrol.advance(after(61))))
    expect(claimed.reduce((sum, count) => sum + count, 0)).toBe(5)
    expect(gateway.checked).toHaveLength(5)
  }))
})

it.each([
  { renewMs: 1, reviewMs: 0, alertAfterMs: 0 }, { renewMs: 0, alertAfterMs: 0 }, { renewMs: 1.5, alertAfterMs: 0 }, { renewMs: 1, alertAfterMs: -1 },
])('rejects invalid patrol timing %o', timing => {
  const options = { reviewMs: 600_000, check: async () => 'closed' as const, ledger: { renew: async () => new Date() }, alert: async () => {} }
  expect(() => new HoldPatrol(undefined as never, { ...options, ...timing })).toThrow(RangeError)
})

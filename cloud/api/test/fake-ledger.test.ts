import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { domainEvent } from '../src/contracts/platform.ts'
import { FakeLedger } from './fake-ledger.ts'
import { image, ledgerContract, media } from './ledger-contract.ts'

function setup(credits = 100n) {
  const account = uuidv7()
  const orderId = uuidv7()
  const now = new Date('2026-12-20T00:00:00Z')
  const ledger = new FakeLedger(now)
  ledger.entitlements.set(account, { version: 1n, tier: 'free' })
  ledger.seedGrant(account, { kind: 'top_up', orderId }, credits)
  return { account, orderId, ledger, now }
}

ledgerContract<void>('Memory ledger', async run => {
  const fixture = setup()
  const { ledger, account } = fixture
  await run({
    ...fixture,
    advanceTo: date => { fixture.now.setTime(date.getTime()) },
    transact: work => work(undefined),
    overview: async at => ledger.overview(account, at),
    deltas: async () => ledger.transactions(account).map(row => row.delta),
  })
})

it('replays before eligibility checks and uses the original rates and validated cache split', async () => {
  const { account, orderId, ledger } = setup(9007199254740993n)
  await ledger.grant(undefined, account, { kind: 'top_up', orderId })
  const ref = { kind: 'llm', id: uuidv7() } as const
  const model = { ...image, taskKind: 'llm' }
  const reserve = () => ledger.reserve(undefined, account, ref, 1n, model, { input_tokens: 10n, output_tokens: 5n })
  const hold = await reserve()
  expect(hold.H).toBe(25n)
  ledger.pricing.setRule('input_tokens', { ...ledger.pricing.rules.get('input_tokens')!, unit_price: '4' })
  ledger.pricing.rules.clear()
  ledger.entitlements.delete(account)
  expect(await reserve()).toEqual(hold)
  await expect(ledger.reserve(undefined, account, media(), 1n, image, { images: 1n })).rejects.toThrow()
  const settle = (cached_tokens: bigint) => ledger.settle(undefined, hold.holdId,
    { input_tokens: 10n, cached_tokens, output_tokens: 3n }, 'provider')
  await expect(settle(11n)).rejects.toThrow()
  await expect(ledger.settle(undefined, hold.holdId, {}, 'provider')).rejects.toThrow()
  expect(ledger.overview(account).held).toBe('25')
  expect(await settle(4n)).toMatchObject({ C: 19n, releasedAmount: 6n })
  expect(ledger.overview(account).balance).toBe('9007199254740974')
  expect(ledger.events.map(event => domainEvent.parse(event))).toMatchObject([
    { version: '1', change: 'grant' }, { version: '2', change: 'reserve' }, { version: '3', change: 'settle' },
  ])
})

it('rounds the exact sum once for both the reservation and the final charge', async () => {
  const { ledger, account, orderId } = setup()
  await ledger.grant(undefined, account, { kind: 'top_up', orderId })
  const { rules } = ledger.pricing
  rules.get('input_tokens')!.unit = '5'
  rules.get('cached_tokens')!.unit = '5'
  rules.get('output_tokens')!.unit = '3'
  const model = { ...image, taskKind: 'llm' }
  const limits = { input_tokens: 1n, output_tokens: 4n }
  const quote = await ledger.pricing.quote(model, 'free', limits)
  expect(quote.H).toBe(2n) // ceil(2/5 + 4/3)
  expect(quote.items.map(item => item.amount)).toEqual([1n, 0n, 1n])
  const ref = { kind: 'llm', id: uuidv7() } as const
  const hold = await ledger.reserve(undefined, account, ref, 1n, model, limits)
  expect(hold.H).toBe(quote.H)
  const usage = { input_tokens: 1n, cached_tokens: 0n, output_tokens: 1n }
  const paid = await ledger.settle(undefined, hold.holdId, usage, 'receipt')
  expect(paid).toMatchObject({ C: 1n, releasedAmount: 1n }) // ceil(2/5 + 1/3)
})

it('matches active exact rules before default, rounds up milliseconds and rejects ambiguity', async () => {
  const { ledger, now } = setup()
  const pricing = ledger.pricing
  const model = { model: image.model, provider: image.provider, taskKind: 'video' }
  const quote = () => pricing.quote(model, 'free', { milliseconds: 1001n })
  expect((await quote()).H).toBe(2n)
  const rule = { ...pricing.rules.get('milliseconds')!, model: image.model, unit_price: '3',
    starts_at: now.toISOString(), ends_at: new Date(now.getTime() + 1000).toISOString() }
  pricing.rules.set('exact', rule)
  expect((await quote()).H).toBe(4n)
  pricing.rules.set('conflict', rule)
  await expect(quote()).rejects.toThrow()
  now.setTime(now.getTime() + 1000)
  expect((await quote()).H).toBe(2n)
  pricing.rules.clear()
  await expect(quote()).rejects.toThrow()
})

it('tracks the earliest metric switch without invalidating other models or reusing a scheduled version', async () => {
  const { ledger: { pricing }, now } = setup()
  const model = { model: image.model, provider: image.provider, taskKind: 'llm' }
  const limits = { input_tokens: 1n, output_tokens: 1n }
  const start = now.getTime()
  const output = { ...pricing.rules.get('output_tokens')!, model: model.model, unit_price: '5' }
  pricing.setRule('output', { ...output, starts_at: new Date(start + 20_000).toISOString() })
  pricing.setRule('input', {
    ...pricing.rules.get('input_tokens')!, model: model.model, unit_price: '3',
    starts_at: new Date(start + 10_000).toISOString(),
  })
  const other = { ...model, model: 'other' }
  const unaffected = await pricing.quote(other, 'free', limits)
  expect(unaffected.expiresAt.getTime()).toBe(start + 60_000)
  expect((await pricing.quote(model, 'free', limits)).expiresAt.getTime()).toBe(start + 10_000)
  now.setTime(start + 10_000)
  const current = await pricing.quote(model, 'free', limits)
  expect(current.expiresAt.getTime()).toBe(start + 20_000)
  expect((await pricing.quote(other, 'free', limits)).priceVersion).toBe(unaffected.priceVersion)
  pricing.setRule('output', output)
  await expect(pricing.quote({ ...model, priceVersion: current.priceVersion }, 'free', limits)).rejects.toThrow('Stale price')
})

it('scopes monthly grants by period and month and never frees an unresolved expired hold', async () => {
  const { ledger, now, account } = setup()
  const source = { kind: 'monthly', periodId: uuidv7(), month: 1 } as const
  ledger.seedGrant(account, source, 100n)
  const first = await ledger.grant(undefined, account, source)
  expect(await ledger.grant(undefined, account, source)).toEqual(first)
  await expect(ledger.grant(undefined, uuidv7(), source)).rejects.toThrow()
  const second = { ...source, month: 2 }
  ledger.seedGrant(account, second, 100n)
  expect((await ledger.grant(undefined, account, second)).balance).toBe(200n)
  const ref = media()
  const hold = await ledger.reserve(undefined, account, ref, 1n, image, { images: 100n })
  const farFuture = new Date(now.getTime() + 3_600_000)
  const capped = await ledger.renew(undefined, hold.holdId, farFuture)
  expect(capped.getTime()).toBeLessThan(farFuture.getTime())
  now.setTime(farFuture.getTime())
  expect(ledger.overview(account).available).toBe('100')
  expect(await ledger.lookup(account, ref)).toMatchObject({ status: 'held', expiresAt: capped })
  await ledger.release(undefined, hold.holdId, 'failed_unbilled')
  expect(ledger.overview(account).available).toBe('200')
})

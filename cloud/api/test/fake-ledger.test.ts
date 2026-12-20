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

ledgerContract<void>('Memory ledger', async () => {
  const fixture = setup()
  const { ledger, account } = fixture
  return {
    ...fixture,
    transact: run => run(undefined),
    overview: async () => ledger.overview(account),
    deltas: async () => ledger.transactions(account).map(row => row.delta),
  }
})

it('replays before eligibility checks and uses the original rates and validated cache split', async () => {
  const { account, orderId, ledger } = setup(9007199254740993n)
  await ledger.grant(undefined, account, { kind: 'top_up', orderId })
  const ref = { kind: 'llm', id: uuidv7() } as const
  const model = { ...image, taskKind: 'llm' }
  const reserve = () => ledger.reserve(undefined, account, ref, 1n, model, { input_tokens: 10n, output_tokens: 5n })
  const hold = await reserve()
  expect(hold.H).toBe(25n)
  ledger.pricing.version++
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

it('matches active exact rules before default, rounds up milliseconds and rejects ambiguity', async () => {
  const { ledger, now } = setup()
  const pricing = ledger.pricing
  const model = { ...image, taskKind: 'video' }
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

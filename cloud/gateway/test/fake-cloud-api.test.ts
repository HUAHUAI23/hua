import { expect, it } from 'bun:test'
import { FakeLedger } from '../../api/test/fake-ledger.ts'
import type { FakePricing } from '../../api/test/fake-pricing.ts'
import { account, billingContract, device, gatewayContract, rollover, start } from './cloud-api-contract.ts'
import { FakeCloudApi } from './fake-cloud-api.ts'

function schedule(pricing: FakePricing) {
  pricing.setRule('new-year', {
    ...pricing.rules.get('images')!, model: 'sample', unit_price: '3', starts_at: rollover,
  })
}

function fixture() {
  const api = new FakeCloudApi(new Date(start))
  const expiresAt = new Date('2027-02-01T00:00:00Z')
  api.sessions.set('online', { accountId: account, deviceId: device, expiresAt })
  api.access.set(account, {
    expiresAt, tier: 'free', concurrency: 2, priority: 1, entitlementVersion: 1n,
    models: { image: ['sample'], llm: ['chat'], video: ['movie'] },
  })
  api.credits.set(account, 100n)
  schedule(api.pricing)
  return api
}

gatewayContract<symbol>('Gateway fake', async () => {
  const api = fixture()
  const access = api.access.get(account)!
  return {
    api,
    transact: run => api.transact(run),
    advanceTo: date => { api.now.setTime(date.getTime()) },
    available: async () => api.overview(account).available,
    usage: async period => api.overview(account, period).usage,
    revokeDevice: async () => { api.sessions.delete('online') },
    changeEntitlement: async () => { access.entitlementVersion++ },
    expireMembership: async () => { access.expiresAt = new Date(api.now) },
  }
})

billingContract<void>('CLD-API ledger fake', async () => {
  const now = new Date(start)
  const api = new FakeLedger(now)
  schedule(api.pricing)
  api.entitlements.set(account, { version: 1n, tier: 'free' })
  const source = { kind: 'top_up', orderId: crypto.randomUUID() } as const
  api.seedGrant(account, source, 100n)
  await api.grant(undefined, account, source)
  return {
    api,
    transact: run => run(undefined),
    advanceTo: date => { now.setTime(date.getTime()) },
    available: async () => BigInt(api.overview(account).available),
  }
})

it('uses integer aggregate rounding, splits cached input once and rejects unreliable usage', async () => {
  const api = fixture()
  const { rules } = api.pricing
  rules.get('input_tokens')!.unit = '5'
  rules.get('cached_tokens')!.unit = '5'
  rules.get('output_tokens')!.unit = '3'
  const ref = { id: crypto.randomUUID(), kind: 'llm' } as const
  const model = { model: 'chat', provider: 'fake', taskKind: 'llm' }
  const hold = await api.transact(tx =>
    api.reserve(tx, account, ref, 1n, model, { input_tokens: 2n, output_tokens: 3n }))
  expect(hold.H).toBe(2n)
  const settle = (cached_tokens: bigint, output_tokens: bigint) => api.transact(tx =>
    api.settle(tx, hold.holdId, { input_tokens: 2n, cached_tokens, output_tokens }, 'receipt'))
  await expect(settle(3n, 1n)).rejects.toThrow()
  await expect(settle(1n, 4n)).rejects.toThrow()
  await expect(api.transact(tx => api.settle(tx, hold.holdId, {}, 'receipt'))).rejects.toThrow()
  expect(await api.lookup(account, ref)).toMatchObject({ status: 'held' })
  // ceil(2/5 + 1/5 + 1/3) = 1
  expect(await settle(1n, 1n)).toMatchObject({ C: 1n, releasedAmount: 1n })
})

it('prices integer milliseconds and rejects use of a closed transaction', async () => {
  const api = fixture()
  const model = { model: 'movie', provider: 'fake', taskKind: 'video' }
  const ref = { id: crypto.randomUUID(), kind: 'media' } as const
  const { holdId, H, tx } = await api.transact(async tx => ({
    ...await api.reserve(tx, account, ref, 1n, model, { milliseconds: 1001n }), tx,
  }))
  expect(H).toBe(2n)
  await expect(api.release(tx, holdId, 'failed_unbilled')).rejects.toThrow()
  const paid = await api.transact(next => api.settle(next, holdId, { milliseconds: 0n }, 'receipt'))
  expect(paid).toMatchObject({ C: 0n, releasedAmount: 2n })
})

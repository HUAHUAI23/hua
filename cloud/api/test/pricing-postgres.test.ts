import { expect, it } from 'bun:test'
import { putPricingRule } from '../src/pricing/admin.ts'
import { PostgresPricing } from '../src/pricing/postgres.ts'
import { charge } from '../src/pricing/quote.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('switches prices at both window edges and settles from the original snapshot', () => withDatabase(async db => {
  await upgrade(db)
  const base = {
    provider: 'vendor', model: 'default', tier: 'free', task_kind: 'video', metric: 'milliseconds',
    unit: '1000', unit_price: '1', starts_at: '2026-01-01T00:00:00Z', ends_at: null,
  } as const
  const exact = { ...base, model: 'clip', unit_price: '3',
    starts_at: '2026-01-01T00:00:10Z', ends_at: '2026-01-01T00:00:20Z' }
  await db.transaction(async tx => {
    await putPricingRule(tx, 'standard', { expected_version: '0', rule: base })
    await putPricingRule(tx, 'promo', { expected_version: '0', rule: exact })
  })
  let now = Date.parse(base.starts_at)
  const prices = new PostgresPricing(db, () => now)
  const model = { model: 'clip', taskKind: 'video', provider: base.provider }
  const limits = { milliseconds: 1001n }
  const quote = (priceVersion?: bigint) => prices.quote(
    priceVersion === undefined ? model : { ...model, priceVersion }, 'free', limits)
  const before = await quote()
  expect(before).toMatchObject({ H: 2n, expiresAt: new Date(exact.starts_at) })
  now = Date.parse(exact.starts_at)
  await expect(quote(before.priceVersion)).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
  const active = await quote()
  expect(active).toMatchObject({ H: 4n, expiresAt: new Date(exact.ends_at) })
  now = Date.parse(exact.ends_at)
  const after = await quote()
  expect(after.H).toBe(2n)
  expect(after.priceVersion).toBeGreaterThan(active.priceVersion)
  await expect(quote(before.priceVersion)).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
  await db.transaction(async tx => {
    await putPricingRule(tx, 'standard', { expected_version: '1', rule: { ...base, unit_price: '7' } })
    const fresh = await new PostgresPricing(tx, () => now).quote(model, 'free', limits)
    expect(fresh.H).toBe(8n)
    expect(fresh.priceVersion).toBeGreaterThan(after.priceVersion)
  })
  await expect(quote(after.priceVersion)).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
  expect(charge(active.rules, limits).H).toBe(4n)
  await expect(prices.quote(model, 'pro', limits)).rejects.toMatchObject({ code: 'HUA_PRICING_MISSING' })
  await expect(prices.quote({ ...model, provider: 'other' }, 'free', limits)).rejects.toMatchObject({ code: 'HUA_PRICING_MISSING' })
}))

it.skipIf(!hasPostgres)('binds estimates to tier and channel across a scheduled provider switch', () => withDatabase(async db => {
  await upgrade(db)
  const base = {
    provider: 'a', model: 'default', tier: 'free', task_kind: 'image', metric: 'images',
    unit: '1', unit_price: '3', starts_at: '2026-01-01T00:00:00Z', ends_at: null,
  } as const
  const exact = { ...base, provider: 'b', model: 'art', unit_price: '7',
    starts_at: '2026-01-01T00:00:10Z', ends_at: '2026-01-01T00:00:20Z' }
  await db.transaction(async tx => {
    await putPricingRule(tx, 'standard', { expected_version: '0', rule: base })
    await putPricingRule(tx, 'discount', { expected_version: '0', rule: { ...base, tier: 'pro', unit_price: '1' } })
    await putPricingRule(tx, 'special', { expected_version: '0', rule: exact })
  })
  let now = Date.parse(base.starts_at)
  const pricing = new PostgresPricing(db, () => now)
  const estimate = () => pricing.estimate({
    model: 'art', task_kind: 'image', usage: [{ metric: 'images', quantity: '1' }],
  }, 'free')
  const check = (provider: string, tier: string, version: string) => pricing.quote(
    { model: 'art', taskKind: 'image', provider, priceVersion: BigInt(version) }, tier, { images: 1n })
  const stale = { code: 'HUA_PRICING_CHANGED' }
  const first = await estimate()
  expect(Date.parse(first.expires_at)).toBe(Date.parse(exact.starts_at))
  await expect(check('a', 'pro', first.price_version)).rejects.toMatchObject(stale)
  now = Date.parse(exact.starts_at)
  const switched = await estimate()
  expect((await check('b', 'free', switched.price_version)).H).toBe(7n)
  await expect(check('a', 'free', switched.price_version)).rejects.toMatchObject(stale)
  await expect(check('a', 'free', first.price_version)).rejects.toMatchObject(stale)
  now = Date.parse(exact.ends_at)
  const resumed = await estimate()
  expect((await check('a', 'free', resumed.price_version)).H).toBe(3n)
  await expect(check('a', 'free', first.price_version)).rejects.toMatchObject(stale)
}))

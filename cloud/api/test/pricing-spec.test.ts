import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { BillingReserves } from '../src/billing/reserve.ts'
import { BillingSettlements } from '../src/billing/settle.ts'
import type { PricingRule } from '../src/contracts/billing.ts'
import type { Model } from '../src/contracts/ledger.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { PostgresPricing } from '../src/pricing/postgres.ts'
import { createAccount } from './billing-fixture.ts'
import { FakePricing } from './fake-pricing.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

const postgres = it.skipIf(!hasPostgres)
const start = '2026-01-01T00:00:00.000Z'
const now = new Date(start)
const base: PricingRule = {
  provider: 'fake', model: 'clip', tier: 'free', task_kind: 'video', metric: 'milliseconds',
  unit: '1000', unit_price: '1', starts_at: start, ends_at: null,
}
const clip = (spec?: Record<string, string>): Model => ({ model: 'clip', taskKind: 'video', provider: 'fake', ...(spec && { spec }) })
const usage = { milliseconds: 5000n }
const missing = { code: 'HUA_PRICING_MISSING' }

function writer(db: CloudDatabase) {
  return (id: string, changes: Partial<PricingRule>, expected_version = '0') => db.transaction(tx =>
    putPricingRule(tx, id, { expected_version, rule: { ...base, ...changes } }))
}

/** Every provider of prices must select rules the same way. */
async function selection(quote: (model: Model) => Promise<{ H: bigint }>) {
  expect((await quote(clip({ resolution: '720p' }))).H).toBe(10n)
  expect((await quote(clip({ resolution: '1080p' }))).H).toBe(25n)
  // A parameter that no price depends on does not change the selection.
  expect((await quote(clip({ resolution: '1080p', seed: '7' }))).H).toBe(25n)
  for (const spec of [{ resolution: '4k' }, { quality: 'high' }, undefined]) {
    await expect(quote(clip(spec))).rejects.toMatchObject(missing)
  }
  // A model without its own prices keeps the price that covers every specification.
  expect((await quote({ ...clip({ resolution: '4k' }), model: 'other' })).H).toBe(5n)
}

const rules: [string, Partial<PricingRule>][] = [
  ['default', { model: 'default' }],
  ['every', { unit_price: '1' }],
  ['720p', { spec: { resolution: '720p' }, unit_price: '2' }],
  ['1080p', { spec: { resolution: '1080p' }, unit_price: '5' }],
]

it('the fake prices each specification and rejects one without a price', async () => {
  const pricing = new FakePricing(now)
  for (const [id, changes] of rules) pricing.setRule(id === 'default' ? 'milliseconds' : id, { ...base, ...changes })
  await selection(async model => pricing.quote(model, 'free', usage))
})

postgres('prices each specification, rejects one without a price and binds the quote version to it', () => withDatabase(async db => {
  await upgrade(db)
  const put = writer(db)
  for (const [id, changes] of rules) await put(id, changes)
  const pricing = new PostgresPricing(db, () => now.getTime())
  await selection(model => pricing.quote(model, 'free', usage))

  const request = { model: 'clip', task_kind: 'video', usage: [{ metric: 'milliseconds' as const, quantity: '5000' }] }
  const low = await pricing.estimate({ ...request, spec: { resolution: '720p' } }, 'free')
  const high = await pricing.estimate({ ...request, spec: { resolution: '1080p', seed: '7' } }, 'free')
  expect(low).toMatchObject({ total: '10', spec: { resolution: '720p' } })
  expect(high).toMatchObject({ total: '25', spec: { resolution: '1080p' } })
  await expect(pricing.estimate({ ...request, spec: { resolution: '4k' } }, 'free')).rejects.toMatchObject(missing)
  expect(await pricing.estimate({ ...request, model: 'other', spec: { resolution: '4k' } }, 'free')).not.toHaveProperty('spec')

  const reuse = (spec: Record<string, string>, version: string) =>
    pricing.quote({ ...clip(spec), priceVersion: BigInt(version) }, 'free', usage)
  expect((await reuse({ resolution: '1080p' }, high.price_version)).H).toBe(25n)
  await expect(reuse({ resolution: '1080p' }, low.price_version)).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
}))

postgres('refuses overlapping prices for one specification, mixed parameters and a specification on tokens', () => withDatabase(async db => {
  await upgrade(db)
  const put = writer(db)
  await put('a', { spec: { resolution: '1080p', audio: 'true' } })
  const conflict = { code: 'HUA_PRICING_CONFLICT' }
  await expect(put('b', { spec: { audio: 'true', resolution: '1080p' } })).rejects.toMatchObject(conflict)
  await expect(put('b', { spec: { resolution: '720p' } })).rejects.toMatchObject(conflict)
  expect(await put('b', { spec: { resolution: '720p', audio: 'true' } })).toEqual({ version: '1' })
  // The parameters can change once the earlier prices end.
  const end = '2026-02-01T00:00:00.000Z'
  await put('a', { spec: { resolution: '1080p', audio: 'true' }, ends_at: end }, '1')
  await put('b', { spec: { resolution: '720p', audio: 'true' }, ends_at: end }, '1')
  await put('c', { spec: { resolution: '720p' }, starts_at: end })
  await expect(put('llm', { task_kind: 'llm', metric: 'input_tokens', spec: { resolution: '720p' } }))
    .rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
}))

postgres('keeps earlier prices and frozen calls unchanged across the migration and later price edits', () => withDatabase(async db => {
  // Apply every migration before this one, then create the state an existing deployment has.
  const migrations = readMigrationFiles({ migrationsFolder })
  for (const { sql: statements } of migrations.slice(0, 11)) {
    for (const statement of statements) await db.execute(sql.raw(statement))
  }
  const account = await createAccount(db)
  const [ruleId, holdId, frozen] = [uuidv7(), uuidv7(), uuidv7()]
  await db.execute(sql`
    INSERT INTO billing.pricing_rules
      (id, rule_key, version, revision, model_key, provider, task_kind, tier, metric, unit, unit_price, starts_at)
    VALUES (${ruleId}, 'old', 1, 1, 'clip', 'fake', 'video', 'free', 'milliseconds', 1000, 1, ${start})`)
  await db.execute(sql`INSERT INTO billing.credit_balances (account_id, balance) VALUES (${account}, 100)`)
  const request = {
    entitlement_version: '1', model: { model: 'clip', provider: 'fake', task_kind: 'video' },
    limits: { milliseconds: '5000' }, price_version: '1', expires_at: '2026-01-01T00:01:00.000Z',
  }
  await db.execute(sql`
    INSERT INTO billing.billing_holds
      (id, account_id, call_kind, call_id, amount, request, rules_snapshot, status, created_at, expires_at)
    VALUES (${holdId}, ${account}, 'media', ${frozen}, 5, ${JSON.stringify(request)}::jsonb,
            ${JSON.stringify([base])}::jsonb, 'held', ${start}, ${request.expires_at})`)
  for (const statement of migrations[11]!.sql) await db.execute(sql.raw(statement))

  const clock = () => now.getTime()
  const enqueueEvent = async () => {}
  const reserves = new BillingReserves({ entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent, clock })
  const settlements = new BillingSettlements({ db, enqueueEvent, clock, maxHoldMs: 600_000 })
  const reserve = (id: string, model: Model) => db.transaction(tx =>
    reserves.reserve(tx, account, { kind: 'media', id }, 1n, model, usage))
  const settle = (id: string, milliseconds: bigint) => db.transaction(tx =>
    settlements.settle(tx, id, { milliseconds }, 'receipt'))

  const legacy = await new PostgresPricing(db, clock).quote(clip({ resolution: '1080p' }), 'free', usage)
  expect(legacy).toMatchObject({ H: 5n, priceVersion: 2n })
  const put = writer(db)
  await put('720p', { spec: { resolution: '720p' }, unit_price: '2' })
  await put('1080p', { spec: { resolution: '1080p' }, unit_price: '5' })
  const id = uuidv7()
  const high = await reserve(id, clip({ resolution: '1080p' }))
  expect(high.H).toBe(25n)
  await expect(reserve(uuidv7(), clip({ resolution: '4k' }))).rejects.toMatchObject(missing)
  await expect(reserve(uuidv7(), { ...clip(), spec: {} })).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })

  await put('1080p', { spec: { resolution: '1080p' }, unit_price: '9' }, '1')
  // Replays return the original receipt, and another specification is a different request.
  expect(await reserve(frozen, clip())).toMatchObject({ holdId, H: 5n })
  expect(await reserve(id, clip({ resolution: '1080p' }))).toEqual(high)
  await expect(reserve(id, clip({ resolution: '720p' }))).rejects.toMatchObject({ code: 'HUA_BILLING_HOLD_CONFLICT' })
  await expect(reserve(id, clip())).rejects.toMatchObject({ code: 'HUA_BILLING_HOLD_CONFLICT' })
  expect(await settle(high.holdId, 3000n)).toMatchObject({ C: 15n, releasedAmount: 10n })
  expect(await settle(holdId, 5000n)).toMatchObject({ C: 5n, releasedAmount: 0n })
}))

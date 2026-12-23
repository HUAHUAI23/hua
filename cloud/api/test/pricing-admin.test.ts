import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { PricingRule } from '../src/contracts/billing.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { PostgresPricing } from '../src/pricing/postgres.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

function pricingWriter(db: CloudDatabase, rule: PricingRule) {
  const actor = { id: uuidv7(), role: 'finance' } as const
  const app = createAdminApp(db, async () => actor, { putPricingRule })
  return (id: string, expected_version: string, changes: Partial<PricingRule> = {}) =>
    app.request('/v1/admin/pricing-rules/' + id, {
      method: 'PUT', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_version, rule: { ...rule, ...changes } }),
    }, { internal: true })
}

it.skipIf(!hasPostgres)('serializes price edits, rolls back conflicts and retains every accepted version', () => withDatabase(async db => {
  await upgrade(db)
  const rule: PricingRule = {
    provider: 'vendor', model: 'model', tier: 'free', task_kind: 'video', metric: 'milliseconds',
    unit: '1000', unit_price: '9007199254740993', starts_at: '2026-01-01T00:00:00Z', ends_at: null,
  }
  const put = pricingWriter(db, rule)

  expect((await put('a', '0', { metric: 'images' })).status).toBe(400)
  const writes = await Promise.all([put('a', '0'), put('a', '0')])
  expect(writes.map(r => r.status).sort()).toEqual([200, 409])
  expect(await writes.find(r => r.status === 409)?.json()).toMatchObject({ code: 'HUA_ADMIN_VERSION_CONFLICT' })
  const boundary = '2027-01-01T00:00:00Z'
  expect(await (await put('a', '1', { ends_at: boundary, unit_price: '2' })).json()).toEqual({ version: '2' })
  const adjacent = await Promise.all(['b', 'c'].map(id => put(id, '0', { starts_at: boundary })))
  expect(adjacent.map(r => r.status).sort()).toEqual([200, 409])
  expect(await (await put('a', '2')).json()).toMatchObject({ code: 'HUA_PRICING_CONFLICT' })
  await upgrade(db)
  const versions = await db.execute(sql`
    SELECT version::text, unit_price::text, superseded FROM billing.pricing_rules WHERE rule_key = 'a' ORDER BY version`)
  expect([...versions]).toEqual([
    { version: '1', unit_price: rule.unit_price, superseded: true },
    { version: '2', unit_price: '2', superseded: false },
  ])
  const audit = await db.execute(sql`
    SELECT status, version::text FROM ops.admin_audit_events WHERE operation = 'putPricingRule' ORDER BY status, version`)
  expect(audit.map(row => row.status)).toEqual([200, 200, 200, 400, 409, 409, 409])
  expect(audit[2]?.version).toBe('2')
}))

it.skipIf(!hasPostgres)('rejects sub-millisecond edits without changing adjacent prices or quote versions', () => withDatabase(async db => {
  await upgrade(db)
  const put = pricingWriter(db, {
    provider: 'vendor', model: 'art', tier: 'free', task_kind: 'image', metric: 'images',
    unit: '1', unit_price: '1', starts_at: '2025-01-01T00:00:00Z', ends_at: null,
  })
  const boundary = '2026-01-01T00:00:00.001000Z'
  expect((await put('old', '0', { ends_at: boundary })).status).toBe(200)
  expect((await put('new', '0', { starts_at: boundary, unit_price: '7' })).status).toBe(200)

  let now = Date.parse('2026-01-01T00:00:00.000Z')
  const pricing = new PostgresPricing(db, () => now)
  const estimate = () => pricing.estimate({
    model: 'art', task_kind: 'image', usage: [{ metric: 'images', quantity: '1' }],
  }, 'free')
  const before = await estimate()
  expect(before).toMatchObject({ total: '1', expires_at: '2026-01-01T00:00:00.001Z' })
  expect((await put('old', '1', { ends_at: '2026-01-01T00:00:00.000500Z' })).status).toBe(400)
  expect((await put('new', '1', { starts_at: '2026-01-01T00:00:00.001005Z', unit_price: '8' })).status).toBe(400)
  expect(await estimate()).toEqual(before)
  const quote = () => pricing.quote({
    model: 'art', taskKind: 'image', provider: 'vendor', priceVersion: BigInt(before.price_version),
  }, 'free', { images: 1n })
  expect((await quote()).H).toBe(1n)
  now = Date.parse(boundary)
  expect((await estimate()).total).toBe('7')
  await expect(quote()).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
}))

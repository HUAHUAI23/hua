import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createAdminApp } from '../src/ops/admin.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('serializes price edits, rolls back conflicts and retains every accepted version', () => withDatabase(async db => {
  await upgrade(db)
  const actor = { id: uuidv7(), role: 'finance' } as const
  const app = createAdminApp(db, async () => actor, { putPricingRule })
  const rule = {
    provider: 'vendor', model: 'model', tier: 'free', task_kind: 'video', metric: 'milliseconds',
    unit: '1000', unit_price: '9007199254740993', starts_at: '2026-01-01T00:00:00Z', ends_at: null,
  }
  const put = (id: string, expected_version: string, changes = {}) =>
    app.request('/v1/admin/pricing-rules/' + id, {
      method: 'PUT', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_version, rule: { ...rule, ...changes } }),
    }, { internal: true })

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

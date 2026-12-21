import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { putProduct } from '../src/growth/products.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const base = { currency: 'CNY', method_ids: ['alipay'], price_minor: '9007199254740993' }
const membership = {
  ...base, kind: 'membership', tier: 'studio', period_months: 12, features: ['video'],
  quotas: { monthly_credits: '9223372036854775807', concurrency: 3, space_quota_bytes: '0' },
}
const addon = { ...base, kind: 'space_addon', period_months: 1, space_quota_bytes: '9007199254740995' }
const credits = { ...base, kind: 'credit_top_up', credits: '100' }

function admin(db: CloudDatabase) {
  const id = uuidv7()
  const app = createAdminApp(db, async () => ({ id, role: 'finance' }), { putProduct })
  return (key: string, product: object, expected_version = '0', enabled = true) =>
    app.request('/v1/admin/products/' + key, {
      method: 'PUT',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ product, expected_version, enabled }),
    }, { internal: true })
}

it.skipIf(!hasPostgres)('serializes conflicting product versions across kinds and audits the winner', () => withDatabase(async db => {
  await upgrade(db)
  const put = admin(db)
  expect((await put('annual', { ...membership, price_minor: '0' })).status).toBe(400)
  expect(await (await put('annual', membership)).json()).toEqual({ version: '1' })
  const race = await Promise.all([put('annual', addon, '1'), put('annual', credits, '1')])
  expect(race.map(r => r.status).sort()).toEqual([200, 409])
  expect(await race.find(r => r.status === 409)?.json()).toMatchObject({ code: 'HUA_ADMIN_VERSION_CONFLICT' })
  expect((await put('annual', membership, '3')).status).toBe(409)
  expect(await (await put('annual', { ...membership, price_minor: '25' }, '2')).json()).toEqual({ version: '3' })
  expect([...await db.execute(sql`
    SELECT version::text, price_minor::text FROM growth.membership_plans ORDER BY membership_plans.version`)]).toEqual([
    { version: '1', price_minor: base.price_minor }, { version: '3', price_minor: '25' },
  ])
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(3)
  expect(await db.execute(sql`SELECT * FROM ops.admin_audit_events WHERE status = 409`)).toHaveLength(2)
}))

it.skipIf(!hasPostgres)('rolls back the reserved version and tier when the plan write fails', () => withDatabase(async db => {
  await upgrade(db)
  await db.execute(sql`ALTER TABLE growth.membership_plans ADD CONSTRAINT injected CHECK (false)`)
  const put = admin(db)
  expect((await put('annual', membership)).status).toBe(500)
  expect(await db.execute(sql`SELECT * FROM growth.membership_tiers`)).toHaveLength(0)
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(0)
  await db.execute(sql`ALTER TABLE growth.membership_plans DROP CONSTRAINT injected`)
  expect(await (await put('annual', membership)).json()).toEqual({ version: '1' })
}))

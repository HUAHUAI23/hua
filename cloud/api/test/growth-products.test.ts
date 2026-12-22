import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { commerceSchemas } from '../src/contracts/commerce.ts'
import { clientHeaders, signIn } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { productForOrder, putProduct, saleProducts } from '../src/growth/products.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const base = { currency: 'CNY' as const, method_ids: ['alipay' as const], price_minor: '9007199254740993' }
const membership = {
  ...base, kind: 'membership' as const, tier: 'studio', period_months: 12, features: ['video'],
  quotas: { monthly_credits: '9223372036854775807', concurrency: 3, space_quota_bytes: '0' },
}
const addon = { ...base, kind: 'space_addon' as const, period_months: 1, space_quota_bytes: '9007199254740995' }
const credits = { ...base, kind: 'credit_top_up' as const, credits: '100' }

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

it.skipIf(!hasPostgres)('paginates only current sale versions for anonymous devices and rechecks order prices', () => withDatabase(async db => {
  await upgrade(db)
  const put = admin(db)
  const { auth, rateLimiter } = createAuthFixture()
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true,
    clientIp: () => '192.0.2.1',
    listPlans: (after, limit) => saleProducts(db, { after, limit }),
  })
  const path = '/v1/membership/plans'
  const headers = clientHeaders
  const list = async (query = '') => {
    const response = await app.request(path + query, { headers })
    expect(response.status).toBe(200)
    return commerceSchemas.Plans.parse(await response.json())
  }
  expect((await app.request(path + '?cursor=???', { headers })).status).toBe(400)
  expect((await app.request(path + '?limit=0', { headers })).status).toBe(400)
  expect(await list()).toEqual({ items: [], next_cursor: null })
  await put('c-space', addon)
  await put('b-credits', credits)
  await put('a-annual', membership)
  expect((await list()).items.map(item => item.product_id)).toEqual(['a-annual', 'b-credits', 'c-space'])
  const first = await list('?limit=2')
  expect(first.items).toEqual([
    { ...membership, product_id: 'a-annual', version: '1' },
    { ...credits, product_id: 'b-credits', version: '1' },
  ])
  expect(first.next_cursor).toBeTruthy()
  await put('b-credits', credits, '1', false)
  expect(await list('?cursor=' + first.next_cursor)).toEqual({
    items: [{ ...addon, product_id: 'c-space', version: '1' }], next_cursor: null,
  })
  await put('c-space', addon, '1', false)
  const changed = { ...membership, price_minor: '20', features: [] }
  await put('a-annual', changed, '1')
  const current = { ...changed, product_id: 'a-annual', version: '2' }
  expect(await list()).toEqual({ items: [current], next_cursor: null })
  const lookup = (key: string, version: string) => db.transaction(tx => productForOrder(tx, key, version))
  await expect(lookup('a-annual', '1')).rejects.toThrow('HUA_PRICING_CHANGED')
  await expect(lookup('c-space', '2')).rejects.toThrow('HUA_API_BAD_REQUEST')
  expect(await lookup('a-annual', '2')).toEqual(current)
}))

it('marks only same-tier memberships on this page and counts requests per IP across sessions', async () => {
  const { auth, rateLimiter, repository } = createAuthFixture()
  for (const profile of repository.profiles.values()) profile.membershipTier = 'studio'
  let ip = '192.0.2.1'
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true,
    clientIp: () => ip,
    listPlans: async () => [
      { ...membership, product_id: 'annual', version: '1' },
      { ...membership, product_id: 'other', version: '1', tier: 'pro' },
      { ...credits, product_id: 'credits', version: '1' },
    ],
  })
  const path = '/v1/membership/plans'
  const { access_token } = await signIn(app)
  const headers = { ...clientHeaders, Authorization: 'Bearer ' + access_token }
  const page = await app.request(path, { headers })
  expect(await page.json()).toMatchObject({ current_tier: 'studio', renewable_product_ids: ['annual'] })
  for (let i = 1; i < 60; i++) {
    expect((await app.request(path, { headers: clientHeaders })).status).toBe(200)
  }
  const limited = await app.request(path, { headers })
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBe('60')
  ip = '192.0.2.2'
  expect((await app.request(path, { headers })).status).toBe(200)
})

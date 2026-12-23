import { expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { billingSchemas, type PricingRule } from '../src/contracts/billing.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { PostgresPricing } from '../src/pricing/postgres.ts'
import { clientHeaders, signIn } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('estimates on the authenticated tier, rejects ambiguous channels and never places a hold', () => withDatabase(async db => {
  await upgrade(db)
  const now = new Date('2026-12-20T00:00:00Z')
  const { auth, rateLimiter, repository } = createAuthFixture(now)
  const pricing = new PostgresPricing(db, () => now.getTime())
  const app = createApiApp({ auth, rateLimiter, pricing, publicBaseUrl: 'https://cloud.example.test', secureCookies: true })
  const { access_token } = await signIn(app)
  const metric = { metric: 'images', quantity: '9007199254740993' }
  const request = { model: 'art', task_kind: 'image', usage: [metric] }
  const post = (body: object, signed = true) => app.request('/v1/pricing/estimate', {
    method: 'POST', body: JSON.stringify(body),
    headers: { ...clientHeaders, 'Content-Type': 'application/json', ...(signed && { Authorization: 'Bearer ' + access_token }) },
  })
  const rule: PricingRule = {
    model: 'default', provider: 'vendor', task_kind: 'image', metric: 'images', tier: 'pro',
    unit: '1', unit_price: '2', starts_at: now.toISOString(), ends_at: null,
  }
  const add = (id: string, changes: Partial<PricingRule>) => db.transaction(tx =>
    putPricingRule(tx, id, { expected_version: '0', rule: { ...rule, ...changes } }))
  await add('base', {})
  expect((await post(request, false)).status).toBe(401)
  expect((await post({ ...request, tier: 'pro' })).status).toBe(400)
  expect((await post({ ...request, usage: [metric, metric] })).status).toBe(400)
  expect((await post(request)).status).toBe(422)
  for (const profile of repository.profiles.values()) profile.membershipTier = 'pro'
  const estimate = billingSchemas.Estimate.parse(await (await post(request)).json())
  expect(estimate).toMatchObject({
    total: '18014398509481986', items: [{ ...metric, amount: '18014398509481986' }],
    expires_at: '2026-12-20T00:01:00.000Z',
  })
  const quote = await pricing.quote({
    model: request.model, taskKind: request.task_kind, provider: rule.provider, priceVersion: BigInt(estimate.price_version),
  }, 'pro', { images: BigInt(metric.quantity) })
  expect(String(quote.H)).toBe(estimate.total)
  await add('other', { provider: 'other' })
  const conflict = await post(request)
  expect(conflict.status).toBe(422)
  expect(await conflict.json()).toMatchObject({ code: 'HUA_PRICING_MISSING', retryable: false })
  await add('exact', { model: 'art', unit_price: '1' })
  expect(await (await post(request)).json()).toMatchObject({ total: metric.quantity })
  expect(await db.execute(sql`SELECT id FROM billing.billing_holds`)).toHaveLength(0)
  expect(await db.execute(sql`SELECT id FROM billing.billing_transactions`)).toHaveLength(0)
}))

it.skipIf(!hasPostgres)('uses live membership tier instead of stale auth profile tier when estimating', () => withDatabase(async db => {
  await upgrade(db)
  const now = new Date('2026-12-20T00:00:00Z')
  const { auth, rateLimiter } = createAuthFixture(now)
  const pricing = new PostgresPricing(db, () => now.getTime())
  const app = createApiApp({
    auth,
    rateLimiter,
    pricing,
    membership: async () => ({
      tier: 'pro',
      starts_at: now.toISOString(),
      ends_at: '2027-01-20T00:00:00.000Z',
      next_grant_at: null,
      addons: [],
    }),
    publicBaseUrl: 'https://cloud.example.test',
    secureCookies: true,
  })
  const { access_token } = await signIn(app)
  await db.transaction(tx => putPricingRule(tx, 'pro-only', {
    expected_version: '0',
    rule: {
      model: 'art', provider: 'vendor', task_kind: 'image', metric: 'images', tier: 'pro',
      unit: '1', unit_price: '3', starts_at: now.toISOString(), ends_at: null,
    },
  }))
  const res = await app.request('/v1/pricing/estimate', {
    method: 'POST',
    body: JSON.stringify({ model: 'art', task_kind: 'image', usage: [{ metric: 'images', quantity: '2' }] }),
    headers: { ...clientHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${access_token}` },
  })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ total: '6' })
}))

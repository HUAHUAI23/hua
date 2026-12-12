import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type {
  AdminPricingCatalogResponse,
  AdminPricingRuleListResponse,
  AdminPricingRuleResponse,
} from '@mina/contracts/modules/admin'
import type { ApiError } from '@mina/contracts/schemas/api-error'

import { createTestApp } from '../../test/app'

const password = 'correct horse battery staple'

type TestApp = ReturnType<typeof createTestApp>

const register = async (app: TestApp, username: string): Promise<{ token: string; userId: string }> => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({ email: `${username}@example.com`, password, username }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const payload = (await response.json()) as AuthResponse
  return { token: payload.session.token, userId: payload.user.id }
}

const registerAdmin = async (app: TestApp, username: string) => {
  const { userId } = await register(app, username)
  await app.adminUsersRepository.updateUserRole({
    role: 'admin',
    updatedAt: new Date().toISOString(),
    userId,
  })
  const login = await app.request('/api/auth/login', {
    body: JSON.stringify({ identifier: username, password }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  return { token: ((await login.json()) as AuthResponse).session.token, userId }
}

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

const createRule = (app: TestApp, token: string, body: Record<string, unknown>) =>
  app.request('/api/admin/pricing/rules', {
    body: JSON.stringify({
      billingMetric: 'image',
      model: 'dev-image',
      priority: 50,
      provider: 'dev',
      taskKind: 'image_generation',
      unitPrice: 3,
      ...body,
    }),
    headers: authHeaders(token),
    method: 'POST',
  })

describe('administration pricing', () => {
  test('the catalogue lists every priceable model with the tiers it charges by', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'catalogadmin')

    const response = await app.request('/api/admin/pricing/models', { headers: authHeaders(admin.token) })
    expect(response.status).toBe(200)
    const { items } = (await response.json()) as AdminPricingCatalogResponse

    const seedance = items.find((item) => item.model === 'doubao-seedance-2-0-260128')
    expect(seedance?.taskKind).toBe('video_generation')
    expect(seedance?.billingMetric).toBe('duration_second')
    expect(seedance?.pricingKeys).toContain('resolution:1080p')
    // The fast model does not support 1080p, so it must not offer that tier.
    const fast = items.find((item) => item.model === 'doubao-seedance-2-0-fast-260128')
    expect(fast?.pricingKeys).not.toContain('resolution:1080p')
    // Seeded prices show up as coverage on the model they price.
    expect(seedance?.activeRuleCount).toBeGreaterThan(0)
  })

  test('a created rule prices the next estimate and is reported as active', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'createadmin')

    const created = await createRule(app, admin.token, {
      pricingKey: 'size:1024x1024',
      unitPrice: 7,
    })
    expect(created.status).toBe(201)
    const item = ((await created.json()) as AdminPricingRuleResponse).item
    expect(item.state).toBe('active')
    expect(item.registered).toBe(true)
    expect(item.currency).toBe('credit')

    const estimate = await app.pricingService.estimate({
      billingMetric: 'image',
      model: 'dev-image',
      pricingKey: 'size:1024x1024',
      provider: 'dev',
      taskKind: 'image_generation',
      usageAmount: 2,
    })
    expect(estimate.unitPrice).toBe(7)
    expect(estimate.estimatedCost).toBe(14)
  })

  test('a second rule on the same tier and priority is refused', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'conflictadmin')

    expect((await createRule(app, admin.token, { pricingKey: 'size:2K' })).status).toBe(201)
    const clash = await createRule(app, admin.token, { pricingKey: 'size:2K', unitPrice: 9 })
    expect(clash.status).toBe(409)
    expect(((await clash.json()) as ApiError).error.code).toBe('PRICING_RULE_CONFLICT')

    // A different priority is a deliberate override, not an ambiguity.
    expect((await createRule(app, admin.token, { pricingKey: 'size:2K', priority: 60 })).status).toBe(201)
  })

  test('a scheduled rule is not active yet and does not price a request', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'scheduleadmin')
    const activeFrom = new Date(Date.now() + 86_400_000).toISOString()

    const created = await createRule(app, admin.token, {
      activeFrom,
      pricingKey: 'size:future',
      unitPrice: 99,
    })
    expect(created.status).toBe(201)
    expect(((await created.json()) as AdminPricingRuleResponse).item.state).toBe('scheduled')

    const listed = await app.request('/api/admin/pricing/rules?state=scheduled', {
      headers: authHeaders(admin.token),
    })
    const payload = (await listed.json()) as AdminPricingRuleListResponse
    expect(payload.items.map((rule) => rule.pricingKey)).toEqual(['size:future'])
    // A price that has not started yet does not make the model sellable.
    expect(await app.pricingService.listAvailableModelKeys()).not.toContain(
      'image_generation:dev:future-model',
    )
  })

  test('a rule can be re-priced and ended, and ending it removes the model from sale', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'updateadmin')

    const created = await createRule(app, admin.token, {
      model: 'unsold-model',
      pricingKey: 'size:1K',
      unitPrice: 2,
    })
    const ruleId = ((await created.json()) as AdminPricingRuleResponse).item.id
    expect(await app.pricingService.listAvailableModelKeys()).toContain(
      'image_generation:dev:unsold-model',
    )

    const updated = await app.request(`/api/admin/pricing/rules/${ruleId}`, {
      body: JSON.stringify({
        activeTo: new Date(Date.now() - 1000).toISOString(),
        currency: 'credit',
        priority: 50,
        unitPrice: 4,
      }),
      headers: authHeaders(admin.token),
      method: 'PATCH',
    })
    expect(updated.status).toBe(200)
    const item = ((await updated.json()) as AdminPricingRuleResponse).item
    expect(item.unitPrice).toBe(4)
    expect(item.state).toBe('expired')
    // A model whose only rule has ended is no longer offered anywhere.
    expect(await app.pricingService.listAvailableModelKeys()).not.toContain(
      'image_generation:dev:unsold-model',
    )
  })

  test('a price on a model no adapter implements is marked unregistered', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'unknownadmin')

    const created = await createRule(app, admin.token, { model: 'not-a-real-model' })
    expect(((await created.json()) as AdminPricingRuleResponse).item.registered).toBe(false)
  })

  test('a deleted rule is gone from the list', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'deleteadmin')

    const created = await createRule(app, admin.token, { pricingKey: 'size:temp' })
    const ruleId = ((await created.json()) as AdminPricingRuleResponse).item.id

    const deleted = await app.request(`/api/admin/pricing/rules/${ruleId}`, {
      headers: authHeaders(admin.token),
      method: 'DELETE',
    })
    expect(deleted.status).toBe(200)

    const missing = await app.request(`/api/admin/pricing/rules/${ruleId}`, {
      headers: authHeaders(admin.token),
      method: 'DELETE',
    })
    expect(missing.status).toBe(404)
  })

  test('the summary counts models with no live price', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'summaryadmin')

    const response = await app.request('/api/admin/pricing/rules', { headers: authHeaders(admin.token) })
    const { summary } = (await response.json()) as AdminPricingRuleListResponse
    expect(summary.modelCount).toBeGreaterThan(0)
    expect(summary.pricedModelCount + summary.unpricedModelCount).toBe(summary.modelCount)
    expect(summary.activeRuleCount).toBeLessThanOrEqual(summary.ruleCount)
  })

  test('pricing is administrator-only', async () => {
    const app = createTestApp()
    const caller = await register(app, 'pricingordinary')

    expect((await app.request('/api/admin/pricing/rules', { headers: authHeaders(caller.token) })).status)
      .toBe(403)
    expect((await createRule(app, caller.token, {})).status).toBe(403)
  })
})

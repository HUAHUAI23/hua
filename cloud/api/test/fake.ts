import { uuidv7 } from '@hua/ids'
import { Hono } from 'hono'
import { setCookie } from 'hono/cookie'
import { generateKeyPair, SignJWT } from 'jose'
import { AuthError } from '../src/auth/errors.ts'
import { accountSchemas, clientHeaders, pagination } from '../src/contracts/account.ts'
import { commerceSchemas, idempotencyKey, orderQuery, type Order, type Plan } from '../src/contracts/commerce.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { billingSchemas, transactionQuery } from '../src/contracts/billing.ts'
import { createFakePlatform, failure } from './fake-platform.ts'
import { FakeLedger } from './fake-ledger.ts'

const initialPlans: Plan[] = [
  {
    product_id: 'studio', kind: 'membership', version: '9007199254740993', tier: 'studio',
    period_months: 12, features: ['video'], price_minor: '9900', currency: 'CNY', method_ids: ['alipay'],
    quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '10737418240' },
  },
  {
    product_id: 'space', kind: 'space_addon', version: '1', period_months: 1, space_quota_bytes: '1073741824',
    price_minor: '500', currency: 'CNY', method_ids: ['alipay'],
  },
  {
    product_id: 'credits', kind: 'credit_top_up', version: '1', credits: '100',
    price_minor: '100', currency: 'CNY', method_ids: ['alipay'],
  },
]

function list<T>(rows: T[], query: ReturnType<typeof pagination.parse>) {
  const offset = query.cursor ? Number(query.cursor) : 0
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length) return failure(400)
  const items = rows.slice(offset, offset + Number(query.limit ?? 20))
  const end = offset + items.length
  return Response.json({ items, next_cursor: end < rows.length ? String(end) : null })
}

/** In-process test provider. Reuses M0 consent and session validation, never contacts SMS or payment services. */
export function createFakeCloud(now = new Date()) {
  const { app, auth, repository } = createAuthFixture(now)
  const plans = structuredClone(initialPlans)
  const ledger = new FakeLedger(now)
  for (const { accountId, membershipTier } of repository.profiles.values()) {
    ledger.entitlements.set(accountId, { version: 1n, tier: membershipTier })
  }
  const platform = createFakePlatform(now, plans, ledger.pricing)
  app.route('/v1/admin', platform.admin)
  const keys = generateKeyPair('EdDSA')
  const phones = new Map<string, string>()
  const nextSmsAt = new Map<string, number>()
  const challenges = new Map<string, { phone: string; purpose: string; expires: number }>()
  const accounts = new Map<string, Map<string, Order>>()
  const operations = new Map<string, { request: string; order: Order }>()

  app.use('/auth/sms/*', async (c, next) => {
    if (c.req.header('Origin') !== 'https://cloud.example.test') return failure(403)
    await next()
  })
  app.post('/auth/sms/code', async c => {
    const parsed = accountSchemas.SendSmsCode.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return failure(400)
    const { phone, purpose } = parsed.data
    const key = purpose + ':' + phone
    const retryAt = nextSmsAt.get(key)
    if (retryAt !== undefined && retryAt > now.getTime()) {
      const seconds = Math.ceil((retryAt - now.getTime()) / 1000)
      throw new AuthError('HUA_AUTH_RATE_LIMITED', 429, 'Wait before requesting another code', true, seconds)
    }
    nextSmsAt.set(key, now.getTime() + 60_000)
    const challenge_id = uuidv7()
    const expires = now.getTime() + 300_000
    challenges.set(challenge_id, { phone, purpose, expires })
    return c.json({ challenge_id, expires_at: new Date(expires).toISOString() })
  })
  app.post('/auth/sms/verify', async c => {
    const parsed = accountSchemas.VerifySms.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return failure(400)
    const { challenge_id, code, user_code, confirm_registration } = parsed.data
    await auth.assertPendingDevice(user_code)
    const challenge = challenges.get(challenge_id)
    if (!challenge || challenge.expires <= now.getTime() || code !== '123456') return failure(401, 'HUA_AUTH_SMS_INVALID')
    let userId = phones.get(challenge.phone)
    if (challenge.purpose === 'register') {
      if (userId || !confirm_registration) return failure(400)
      userId = uuidv7()
      phones.set(challenge.phone, userId)
      const accountId = uuidv7()
      ledger.entitlements.set(accountId, { version: 1n, tier: 'free' })
      repository.profiles.set(userId, {
        userId, accountId, displayName: 'SMS Test', avatarUrl: null, membershipTier: 'free',
      })
    }
    if (!userId) return failure(401, 'HUA_AUTH_SMS_INVALID')
    challenges.delete(challenge_id)
    setCookie(c, 'hua_browser_auth', await auth.createBrowserSession({ userId }), {
      httpOnly: true, secure: true, sameSite: 'Lax', path: '/auth', maxAge: 900,
    })
    return c.json({ user_id: userId })
  })

  const api = new Hono<{ Variables: {
    deviceId: string
    profile: Awaited<ReturnType<typeof auth.currentAccount>>
    orders: Map<string, Order>
  } }>()
  api.use('*', async (c, next) => {
    const headers = clientHeaders.safeParse({
      'X-Client-Platform': c.req.header('X-Client-Platform'),
      'X-Client-Version': c.req.header('X-Client-Version'),
      'X-Hua-Device-Id': c.req.header('X-Hua-Device-Id'),
    })
    if (!headers.success) return failure(400)
    c.set('deviceId', headers.data['X-Hua-Device-Id'])
    await next()
  })
  api.route('/', platform.catalog)
  api.use('*', async (c, next) => {
    const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
    if (!token) return failure(401, 'HUA_AUTH_TOKEN_INVALID')
    const profile = await auth.currentAccount(token, c.get('deviceId'))
    const orders = accounts.get(profile.accountId) ?? new Map<string, Order>()
    accounts.set(profile.accountId, orders)
    c.set('profile', profile)
    c.set('orders', orders)
    await next()
  })

  api.get('/membership', c => c.json({
    tier: c.var.profile.membershipTier, starts_at: null, ends_at: null, next_grant_at: null, addons: [],
  }))
  api.get('/membership/plans', c => {
    const query = pagination.safeParse(c.req.query())
    return query.success ? list(plans, query.data) : failure(400)
  })
  api.get('/entitlements', async c => {
    const { accountId, userId, membershipTier } = c.var.profile
    const iat = Math.floor(now.getTime() / 1000)
    const kid = 'fake-ed25519'
    const token = await new SignJWT({
      sub: userId, account_id: accountId, plan: membershipTier, features: [], kid,
      quotas: { monthly_credits: '0', concurrency: 1, space_quota_bytes: '0' },
      iat, exp: iat + 86400, grace_until: iat + 8 * 86400,
    }).setProtectedHeader({ alg: 'EdDSA', kid }).sign((await keys).privateKey)
    return c.json({ token })
  })

  api.get('/billing/overview', c => c.json(ledger.overview(c.var.profile.accountId)))
  api.get('/billing/transactions', c => {
    const parsed = transactionQuery.safeParse(c.req.query())
    if (!parsed.success) return failure(400)
    const { from, to, type, model } = parsed.data
    const rows = ledger.transactions(c.var.profile.accountId).reverse().filter(row =>
      (!from || Date.parse(row.occurred_at) >= Date.parse(from)) && (!to || Date.parse(row.occurred_at) < Date.parse(to)) &&
      (!type || row.type === type) && (!model || row.model === model))
    return list(rows, parsed.data)
  })
  api.post('/pricing/estimate', async c => {
    const parsed = billingSchemas.EstimateRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return failure(400)
    const { usage, model, task_kind } = parsed.data
    const limits = Object.fromEntries(usage.map(item => [item.metric, BigInt(item.quantity)]))
    if (Object.keys(limits).length !== usage.length) return failure(400)
    const access = ledger.entitlements.get(c.var.profile.accountId)
    if (!access) return failure(401, 'HUA_AUTH_TOKEN_INVALID')
    const quote = await ledger.pricing.quote(
      { model, provider: 'fake', taskKind: task_kind }, access.tier, limits,
    ).catch(() => null)
    if (!quote) return failure(409, 'HUA_PRICING_UNAVAILABLE')
    return c.json({
      items: quote.items.map(({ metric, quantity, amount }) => ({ metric, quantity: String(quantity), amount: String(amount) })),
      total: String(quote.H), price_version: String(quote.priceVersion), expires_at: quote.expiresAt.toISOString(),
    })
  })

  api.get('/orders', c => {
    const query = orderQuery.safeParse(c.req.query())
    if (!query.success) return failure(400)
    const rows = [...c.var.orders.values()].filter(row => !query.data.status || row.status === query.data.status)
    return list(rows, query.data)
  })
  api.get('/orders/:id', c => {
    const order = c.var.orders.get(c.req.param('id'))
    return order ? c.json(order) : failure(404, 'HUA_ORDER_NOT_FOUND')
  })
  api.post('/orders', async c => {
    const key = idempotencyKey.safeParse(c.req.header('Idempotency-Key'))
    const parsed = commerceSchemas.CreateOrder.safeParse(await c.req.json().catch(() => null))
    if (!key.success || !parsed.success) return failure(400)
    const operation = c.var.profile.accountId + ':create:' + key.data
    const request = JSON.stringify(parsed.data)
    const cached = operations.get(operation)
    if (cached) return cached.request === request ? c.json(cached.order, 201) : failure(409, 'HUA_ORDER_KEY_CONFLICT')
    const { product_id, product_version, method_id } = parsed.data
    const plan = plans.find(row => row.product_id === product_id)
    if (!plan || !plan.method_ids.includes(method_id)) return failure(400)
    if (plan.version !== product_version) return failure(409, 'HUA_PRICING_CHANGED')
    if (plan.kind === 'membership' && [...c.var.orders.values()].some(row => row.product_id === product_id)) {
      return failure(409, 'HUA_ORDER_PENDING')
    }
    const order: Order = {
      ...parsed.data, order_id: uuidv7(), amount_minor: plan.price_minor, currency: plan.currency,
      status: 'pending', payment_status: 'unpaid', grant_status: 'pending',
      expires_at: new Date(now.getTime() + 900_000).toISOString(),
      checkout: { url: 'https://checkout.example.test/' },
    }
    c.var.orders.set(order.order_id, order)
    operations.set(operation, { request, order })
    return c.json(order, 201)
  })
  api.post('/orders/:id/cancel', c => {
    const key = idempotencyKey.safeParse(c.req.header('Idempotency-Key'))
    if (!key.success) return failure(400)
    const operation = c.var.profile.accountId + ':cancel:' + key.data
    const request = c.req.param('id')
    const cached = operations.get(operation)
    if (cached) return cached.request === request ? c.json(cached.order) : failure(409, 'HUA_ORDER_KEY_CONFLICT')
    const order = c.var.orders.get(request)
    if (!order) return failure(404, 'HUA_ORDER_NOT_FOUND')
    order.status = 'cancel_requested'
    delete order.checkout
    operations.set(operation, { request, order })
    return c.json(order)
  })
  app.route('/v1', api)
  return { app, ledger, platform, publicKey: keys.then(pair => pair.publicKey) }
}

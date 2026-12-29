import { describe, expect, it } from 'bun:test'
import type { Hono } from 'hono'
import { jwtVerify } from 'jose'
import type { DeviceInfo } from '../src/auth/contracts.ts'
import { pkceS256 } from '../src/auth/crypto.ts'
import { accountSchemas as account } from '../src/contracts/account.ts'
import { commerceSchemas as commerce, summarizeOrderProduct, type Order } from '../src/contracts/commerce.ts'
import { clientHeaders, device, laptop, signIn, verifier } from './auth-contract.ts'

type App = Pick<Hono, 'request'>
type Provider = { app: App; publicKey: Promise<CryptoKey> }

export function client(app: App, accessToken: string, target = device) {
  const headers = { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, Authorization: 'Bearer ' + accessToken }
  return {
    get: (path: string) => app.request('/v1' + path, { headers }),
    post: (path: string, key?: string, body?: object) => app.request('/v1' + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
      ...(body && { body: JSON.stringify(body) }),
    }),
  }
}

async function error(response: Response, status: number) {
  expect(response.status).toBe(status)
  return account.ApiError.parse(await response.json())
}

export async function registerBySms(app: App, readCode = () => '123456', target = device) {
  const Origin = 'https://cloud.example.test'
  const post = (path: string, body: object) => app.request(path, {
    method: 'POST', headers: { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, Origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const attempt = await post('/v1/auth/device', { pkce_challenge: pkceS256(verifier) })
  const { user_code } = account.CreateDeviceAuthorizationResponse.parse(await attempt.json())
  const send = () => post('/auth/sms/code', { phone: '+12025550123', purpose: 'register', captcha: 'test' })
  const challenge = await send()
  expect(challenge.status).toBe(200)
  const { challenge_id } = account.SmsChallenge.parse(await challenge.json())
  const repeated = await send()
  expect((await error(repeated, 429)).code).toBe('HUA_AUTH_RATE_LIMITED')
  expect(repeated.headers.get('Retry-After')).toMatch(/^[1-9][0-9]*$/)
  const verification = { challenge_id, code: readCode(), user_code }
  await error(await post('/auth/sms/verify', verification), 400)
  const confirmed = { ...verification, confirm_registration: true }
  const verified = await post('/auth/sms/verify', confirmed)
  expect(verified.status).toBe(200)
  account.BrowserIdentity.parse(await verified.json())
  await error(await post('/auth/sms/verify', confirmed), 401)
  expect(verified.headers.get('set-cookie')).toContain('HttpOnly')
  expect(verified.headers.get('set-cookie')).toContain('Secure')
  expect(verified.headers.get('set-cookie')).toContain('SameSite=Lax')
  const Cookie = verified.headers.get('set-cookie')?.split(';')[0]
  if (!Cookie) throw new Error('Expected browser session')
  const consent = await app.request('/auth/authorize', {
    method: 'POST', headers: { Origin, Cookie }, body: new URLSearchParams({ user_code }),
  })
  expect(consent.status).toBe(303)
  const code = new URL(consent.headers.get('location') ?? '').searchParams.get('code')
  const token = await post('/v1/auth/token', { code, pkce_verifier: verifier, device_info: target })
  return account.TokenSet.parse(await token.json())
}

/** Needs an account without orders and a first catalog page offering a membership for this channel. */
export async function checkoutContract(app: App, method_id: Order['method_id']) {
  const user = client(app, (await signIn(app)).access_token)
  const page = commerce.Plans.parse(await (await user.get('/membership/plans')).json())
  const plan = page.items.find(item => item.kind === 'membership' && item.method_ids.includes(method_id))
  if (!plan) throw new Error('Expected a membership supporting ' + method_id)
  const request = { product_id: plan.product_id, product_version: plan.version, method_id }
  const response = await user.post('/orders', 'qr', request)
  expect(response.status).toBe(201)
  const order = commerce.Order.parse(await response.json())
  expect(order.method_id).toBe(method_id)
  if (!order.checkout) throw new Error('Expected QR checkout')
  expect(order.checkout.kind).toBe('qr')
  expect(order.checkout.content).toMatch(method_id === 'wechat' ? /^weixin:\/\/wxpay\// : /^https:\/\//)
  expect(Date.parse(order.checkout.expires_at)).toBeLessThanOrEqual(Date.parse(order.expires_at))
  const retry = await user.post('/orders', 'qr', request)
  expect(commerce.Order.parse(await retry.json())).toEqual(order)
}

/** Needs at least two products. `signInOther` signs a second account into a separate device. */
export async function orderContract(app: App, signInOther: (target: DeviceInfo) => Promise<string>) {
  const user = client(app, (await signIn(app)).access_token)
  const page = commerce.Plans.parse(await (await user.get('/membership/plans?limit=1')).json())
  const plan = page.items[0]
  if (!plan || !page.next_cursor) throw new Error('Expected a paged product catalog')
  const next = commerce.Plans.parse(await (await user.get('/membership/plans?cursor=' + encodeURIComponent(page.next_cursor))).json())
  expect(next.items.length).toBeGreaterThan(0)
  expect(next.items.map(item => item.product_id)).not.toContain(plan.product_id)
  const body = { product_id: plan.product_id, product_version: plan.version, method_id: plan.method_ids[0] }
  const stale = { ...body, product_version: plan.version === '1' ? '2' : '1' }
  await error(await user.post('/orders', undefined, body), 400)
  const repriced = await error(await user.post('/orders', 'other', stale), 409)
  expect(repriced.code).toBe('HUA_PRICING_CHANGED')
  const rejected = await user.post('/orders', 'key', { ...body, amount_minor: '1', account_id: 'sensitive' })
  expect(JSON.stringify(await error(rejected, 400))).not.toContain('sensitive')
  const created = await user.post('/orders', 'key', body)
  expect(created.status).toBe(201)
  const order = commerce.Order.parse(await created.json())
  expect(order.amount_minor).toBe(plan.price_minor)
  expect(order.currency).toBe(plan.currency)
  expect(order.product).toEqual(summarizeOrderProduct(plan))
  const retry = await user.post('/orders', 'key', body)
  expect(commerce.Order.parse(await retry.json())).toEqual(order)
  const conflict = await error(await user.post('/orders', 'key', stale), 409)
  expect(conflict.code).toBe('HUA_ORDER_KEY_CONFLICT')
  const orders = commerce.Orders.parse(await (await user.get('/orders?status=' + order.status)).json())
  expect(orders.items).toEqual([order])
  const detail = '/orders/' + order.order_id
  expect(commerce.Order.parse(await (await user.get(detail)).json())).toEqual(order)
  const other = client(app, await signInOther(laptop), laptop)
  expect((await user.get(detail)).status).toBe(200)
  await error(await other.get(detail), 404)
  expect(commerce.Orders.parse(await (await other.get('/orders')).json()).items).toEqual([])
  const independent = commerce.Order.parse(await (await other.post('/orders', 'key', body)).json())
  expect(independent.order_id).not.toBe(order.order_id)
  return { user, other, order, body }
}

/** Continues `orderContract`. The provider has not confirmed the closure yet. */
export async function cancelContract({ user, other, order, body }: Awaited<ReturnType<typeof orderContract>>) {
  const path = '/orders/' + order.order_id + '/cancel'
  await error(await other.post(path, 'key'), 404)
  await error(await user.post(path), 400)
  const cancel = () => user.post(path, 'key')
  const response = await cancel()
  expect(response.status).toBe(200)
  const result = commerce.Order.parse(await response.json())
  expect(result).toMatchObject({ status: 'cancel_requested', payment_status: 'unpaid', grant_status: 'pending' })
  expect(result.checkout).toBeUndefined()
  expect(commerce.Order.parse(await (await cancel()).json())).toEqual(result)
  expect(commerce.Order.parse(await (await user.post('/orders', 'key', body)).json())).toEqual(result)
  return result
}

/** Run against an isolated provider with a free account, a fresh SMS number and at least two products. */
export function cloudContract(name: string, setup: () => Provider) {
  describe(name, () => {
    it('checks session and device binding, and revokes the desktop session', async () => {
      const { app } = setup()
      const { access_token, refresh_token } = await signIn(app)
      const user = client(app, access_token)
      const devices = account.Devices.parse(await (await user.get('/devices')).json())
      expect(devices.items.map(item => item.device_id)).toContain(device.device_id)
      for (const path of ['/devices', '/membership', '/orders', '/entitlements']) {
        await error(await app.request('/v1' + path, { headers: clientHeaders }), 401)
      }
      await error(await app.request('/v1/membership', {
        headers: { ...clientHeaders, 'X-Hua-Device-Id': '019b0000-0000-7000-8000-000000000004', Authorization: 'Bearer ' + access_token },
      }), 401)
      expect((await user.post('/devices/' + device.device_id + '/revoke')).status).toBe(204)
      await error(await user.get('/entitlements'), 401)
      await error(await user.post('/auth/refresh', undefined, { refresh_token }), 401)
    })

    it('exposes sale prices without account data and personalizes only for a valid session', async () => {
      const { app } = setup()
      const path = '/membership/plans'
      const response = await app.request('/v1' + path, { headers: clientHeaders })
      expect(response.status).toBe(200)
      const raw = await response.json()
      const page = commerce.Plans.parse(raw)
      expect(page.items.length).toBeGreaterThan(0)
      expect(raw).toEqual({ items: page.items, next_cursor: page.next_cursor })
      const invalid = await client(app, 'invalid').get(path)
      expect(invalid.status).toBe(200)
      expect(await invalid.json()).toEqual(raw)
      const user = client(app, (await signIn(app)).access_token)
      const personalized = await user.get(path)
      expect(personalized.headers.get('Cache-Control')).toBe('no-store')
      expect(await personalized.json()).toEqual({ ...page, current_tier: 'free', renewable_product_ids: [] })
      await user.post('/devices/' + device.device_id + '/revoke')
      expect(await (await user.get(path)).json()).toEqual(raw)
    })

    for (const method_id of ['alipay', 'wechat'] as const) {
      it('returns an expiring QR checkout for ' + method_id, () => checkoutContract(setup().app, method_id))
    }

    it('quotes server prices, scopes idempotency, and isolates orders across accounts', async () => {
      const { app } = setup()
      await cancelContract(await orderContract(app, async target => (await registerBySms(app, undefined, target)).access_token))
    })

    it('verifies entitlement signatures, membership, quotas and the local grace window', async () => {
      const { app, publicKey } = setup()
      const user = client(app, (await signIn(app)).access_token)
      const me = account.CurrentAccount.parse(await (await user.get('/me')).json())
      const membership = commerce.Membership.parse(await (await user.get('/membership')).json())
      expect(membership.tier).toBe(me.membership.tier)
      async function read() {
        const { token } = commerce.Entitlements.parse(await (await user.get('/entitlements')).json())
        const { payload, protectedHeader } = await jwtVerify(token, await publicKey, { algorithms: ['EdDSA'] })
        const claims = commerce.EntitlementClaims.parse(payload)
        expect(claims.kid).toBe(protectedHeader.kid!)
        expect(claims.sub).toBe(me.user.id)
        expect(claims.account_id).toBe(me.account.id)
        expect(claims.plan).toBe(membership.tier)
        expect(claims.exp - claims.iat).toBe(86400)
        expect(claims.grace_until - claims.exp).toBe(7 * 86400)
        return claims.quotas
      }
      expect(await read()).toEqual(await read())
    })
  })
}

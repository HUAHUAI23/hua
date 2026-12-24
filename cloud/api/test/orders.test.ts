import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { BillingGrants } from '../src/billing/grant.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { commerceSchemas, type Plan } from '../src/contracts/commerce.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { grantMembershipPeriod } from '../src/growth/periods.ts'
import { productForOrder, putProduct, saleProducts } from '../src/growth/products.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { Orders } from '../src/orders/service.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { WechatGateway } from '../src/payments/wechat/gateway.ts'
import { alipayServer, credential, merchant_id } from './alipay-fixture.ts'
import { signIn } from './auth-contract.ts'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'
import { checkoutContract, client, orderContract } from './cloud-contract.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'
import { wechatCredential, wechatMerchantId, wechatServer } from './wechat-fixture.ts'

const sale = { currency: 'CNY' as const, method_ids: ['alipay' as const, 'wechat' as const], price_minor: '9900' }
const membership = {
  ...sale, kind: 'membership' as const, tier: 'studio', period_months: 1, features: ['video'],
  quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '0' },
}
const products = {
  studio: membership,
  pro: { ...membership, tier: 'pro' },
  space: { ...sale, kind: 'space_addon' as const, period_months: 1, space_quota_bytes: '1073741824' },
  credits: { ...sale, kind: 'credit_top_up' as const, credits: '9007199254740993', price_minor: '9999999999' },
}

type Answer = Parameters<typeof alipayServer>[0]
const missing = { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
const accepts: Answer = call => call.method === 'alipay.trade.query' ? missing : {
  code: '10000', msg: 'Success', qr_code: 'https://qr.alipay.com/' + String(call.biz.out_trade_no),
}
const unreachable: Answer = () => { throw new Error('offline') }
type WechatAnswer = Parameters<typeof wechatServer>[0]
const wechatAccepts: WechatAnswer = call => call.path === '/v3/pay/transactions/native'
  ? { json: { code_url: 'weixin://wxpay/bizpayurl?pr=' + String(call.body?.out_trade_no) } }
  : { status: 404, json: { code: 'ORDER_NOT_EXIST', message: 'Missing order' } }

/** The production routes and services on PostgreSQL. Only the providers' servers are simulated. */
async function setup(db: CloudDatabase) {
  await upgrade(db)
  const provider = { answer: accepts, wechatAnswer: wechatAccepts, gate: Promise.resolve() }
  const server = alipayServer(call => provider.answer(call))
  const wechat = wechatServer(call => provider.wechatAnswer(call), { now: Date.now() })
  const secrets = new SecretBox('1', new Map([['1', randomBytes(32)]]))
  const methods = new PaymentMethods({
    gateways: { wechat: new WechatGateway({ fetch: wechat.fetch }), alipay: new AlipayGateway({ fetch: async (url, init) => {
      const response = await server.fetch(url, init)
      await provider.gate
      return response
    } }) },
    credentials: new Map<string, object>([['alipay', credential], ['wechat', wechatCredential]]),
    secrets, publicBaseUrl: 'https://cloud.example.test',
  })
  const channel = (name: 'alipay' | 'wechat', expected_version = '0', enabled = true) => db.transaction(tx =>
    methods.put(tx, name, {
      provider: name, key_ref: name, merchant_id: name === 'wechat' ? wechatMerchantId : merchant_id, expected_version, enabled,
    }))
  await channel('alipay')
  await channel('wechat')
  const publish = (id: string, product: typeof products[keyof typeof products], expected_version = '0', enabled = true) =>
    db.transaction(tx => putProduct(tx, id, { expected_version, enabled, product }))
  for (const [id, product] of Object.entries(products)) await publish(id, product)

  const repository = new RouteRepository()
  const [owner] = repository.profiles.values()
  if (!owner) throw new Error('Expected a test account')
  let current = owner.userId
  repository.findCredential = async () => ({ userId: current, passwordHash: 'test-password-hash' })
  const second = { ...owner, userId: uuidv7(), accountId: uuidv7() }
  repository.profiles.set(second.userId, second)
  for (const { userId, accountId } of [owner, second]) {
    await db.insert(users).values({ id: userId, email: userId + '@example.test', displayName: 'Buyer' })
    await db.insert(accounts).values({ id: accountId, ownerUserId: userId })
  }
  const orders = new Orders(db, methods)
  const { auth, rateLimiter } = createAuthApp(repository, new Date())
  const app = createApiApp({
    auth, rateLimiter, orders, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    listPlans: (after, limit) => saleProducts(db, { after, limit }),
  })
  async function signInOther() {
    current = second.userId
    return (await signIn(app)).access_token
  }
  return {
    app, orders, provider, server, wechat, secrets, channel, publish, signInOther,
    accountId: owner.accountId, otherId: second.accountId,
  }
}

const request = (product_id: keyof typeof products, method_id: 'alipay' | 'wechat' = 'alipay') =>
  ({ product_id, product_version: '1', method_id })

function trades(server: ReturnType<typeof alipayServer>) {
  return server.calls.map(call => [call.method.replace('alipay.trade.', ''), call.biz.out_trade_no])
}

/** Counts of keys, orders and payments. */
async function written(db: CloudDatabase) {
  const [row] = await db.execute(sql`
    SELECT (SELECT count(*)::int FROM ops.idempotency_keys) AS keys,
           (SELECT count(*)::int FROM growth.membership_orders) AS memberships,
           (SELECT count(*)::int FROM billing.billing_top_ups) AS top_ups,
           (SELECT count(*)::int FROM payments.payments) AS payments`)
  return row
}

const expireLease = (db: CloudDatabase) => db.execute(sql`UPDATE payments.payments SET lease_until = now() - interval '1 second'`)

for (const method of ['alipay', 'wechat'] as const) {
  it.skipIf(!hasPostgres)('serves the shared checkout contract for ' + method, () => withDatabase(async db => {
    await checkoutContract((await setup(db)).app, method)
  }))
}

it.skipIf(!hasPostgres)('serves the shared order contract with isolated accounts', () => withDatabase(async db => {
  const { app, signInOther } = await setup(db)
  const { user, order } = await orderContract(app, signInOther)
  const yearZero = Buffer.from('0000-01-01T00:00:00.000000Z/' + order.order_id).toString('base64url')
  for (const path of ['/orders/invalid', '/orders?cursor=invalid', '/orders?cursor=' + yearZero, '/orders?status=unknown', '/orders?account_id=other']) {
    const response = await user.get(path)
    expect(response.status).toBe(400)
    accountSchemas.ApiError.parse(await response.json())
  }
  const upper = await user.get('/orders/' + order.order_id.toUpperCase())
  expect(commerceSchemas.Order.parse(await upper.json())).toEqual(order)
  expect(upper.headers.get('Cache-Control')).toBe('no-store')
  const codes = []
  for (let i = 0; i < 31; i++) codes.push((await user.post('/orders', 'limit', {})).status)
  expect(codes).toContain(429)
}))

it.skipIf(!hasPostgres)('creates one order and one trade for concurrent repeats and one open membership per account', () => withDatabase(async db => {
  const { orders, server, accountId, otherId } = await setup(db)
  const repeats = await Promise.all(Array.from({ length: 6 }, () => orders.create(accountId, 'same', request('studio'))))
  expect(new Set(repeats.map(order => order.order_id)).size).toBe(1)
  expect(server.calls).toHaveLength(1)
  expect(await written(db)).toEqual({ keys: 1, memberships: 1, top_ups: 0, payments: 1 })

  const race = await Promise.allSettled(['a', 'b', 'c'].map((key, i) =>
    orders.create(otherId, key, request(i === 1 ? 'pro' : 'studio'))))
  expect(race.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  for (const result of race) {
    if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'HUA_ORDER_PENDING', status: 409 })
  }
  await expect(db.execute(sql`
    INSERT INTO growth.membership_orders (id, account_id, product_id, snapshot, amount_minor, idempotency_key, request_digest, expires_at)
    SELECT ${uuidv7()}, account_id, product_id, snapshot, amount_minor, 'direct', request_digest, expires_at
    FROM growth.membership_orders WHERE account_id = ${accountId}`).execute()).rejects.toThrow()
  for (const [key, product] of [['s1', 'space'], ['s2', 'space'], ['c1', 'credits'], ['c2', 'credits']] as const) {
    expect(await orders.create(accountId, key, request(product))).toMatchObject({ status: 'pending' })
  }
}))

it.skipIf(!hasPostgres)('rejects before contacting the provider and leaves the key unused', () => withDatabase(async db => {
  const { orders, server, channel, publish, accountId } = await setup(db)
  const create = (input: ReturnType<typeof request>) => orders.create(accountId, 'key', input)
  await publish('space', { ...products.space, method_ids: ['alipay'] } as typeof products.space, '1')
  await expect(create({ ...request('space', 'wechat'), product_version: '2' })).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST', field: 'method_id' })
  await expect(create(request('space'))).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
  await publish('space', products.space, '2', false)
  await expect(create({ ...request('space'), product_version: '3' })).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
  const studio = await db.transaction(tx => productForOrder(tx, 'studio', '1'))
  if (studio.kind !== 'membership') throw new Error('Expected a membership')
  await db.transaction(tx => grantMembershipPeriod(tx, { accountId, product: studio, source: { kind: 'gift', sourceId: uuidv7() } }))
  await expect(create(request('pro'))).rejects.toMatchObject({ code: 'HUA_ORDER_TIER_CONFLICT', status: 409 })
  await channel('alipay', '1', false)
  await expect(create(request('studio'))).rejects.toMatchObject({ code: 'HUA_PAYMENT_UNAVAILABLE', status: 503 })
  await db.execute(sql`ALTER TABLE payments.payments ADD CONSTRAINT injected CHECK (false)`)
  await expect(create(request('credits', 'wechat'))).rejects.toThrow()
  await db.execute(sql`ALTER TABLE payments.payments DROP CONSTRAINT injected`)
  expect(await written(db)).toEqual({ keys: 0, memberships: 0, top_ups: 0, payments: 0 })
  expect(server.calls).toHaveLength(0)
  expect(await create(request('studio', 'wechat'))).toMatchObject({ status: 'pending' })
}))

it.skipIf(!hasPostgres)('keeps the order after an unknown answer and continues with the same trade', () => withDatabase(async db => {
  const { app, orders, provider, server, accountId } = await setup(db)
  const user = client(app, (await signIn(app)).access_token)
  provider.answer = unreachable
  const accepted = await user.post('/orders', 'key', request('studio'))
  expect(accepted.status).toBe(202)
  const { order_id } = commerceSchemas.ProcessingOrder.parse(await accepted.json())
  const waiting = await orders.get(accountId, order_id)
  expect(waiting).toMatchObject({ status: 'pending', payment_status: 'unpaid', grant_status: 'pending' })
  expect(waiting.checkout).toBeUndefined()

  provider.answer = accepts
  const retry = await user.post('/orders', 'key', request('studio'))
  expect(retry.status).toBe(201)
  const order = commerceSchemas.Order.parse(await retry.json())
  expect(order.order_id).toBe(order_id)
  const tradeNo = server.calls[0]!.biz.out_trade_no
  expect(order.checkout?.content).toBe('https://qr.alipay.com/' + String(tradeNo))
  expect(trades(server)).toEqual([['precreate', tradeNo], ['query', tradeNo], ['precreate', tradeNo]])
  expect([...await db.execute(sql`SELECT kind, error_code FROM payments.payment_events ORDER BY occurred_at`)]).toEqual([
    { kind: 'create_failed', error_code: 'ALIPAY_NETWORK_ERROR' }, { kind: 'created', error_code: null },
  ])

  await db.execute(sql`UPDATE payments.payments SET expires_at = now()`)
  const expired = await orders.get(accountId, order_id)
  expect(expired.status).toBe('pending')
  expect(expired.checkout).toBeUndefined()
}))

it.skipIf(!hasPostgres)('continues a WeChat order with the same trade after an unknown answer', () => withDatabase(async db => {
  const { orders, provider, wechat, accountId } = await setup(db)
  provider.wechatAnswer = () => { throw new Error('offline') }
  const accepted = await orders.create(accountId, 'key', request('studio', 'wechat'))
  expect(accepted).toEqual({ order_id: expect.any(String) })
  const tradeNo = String(wechat.calls[0]?.body?.out_trade_no)

  provider.wechatAnswer = wechatAccepts
  expect(await orders.create(accountId, 'key', request('studio', 'wechat'))).toMatchObject({
    order_id: accepted.order_id, checkout: { content: 'weixin://wxpay/bizpayurl?pr=' + tradeNo },
  })
  expect(wechat.calls.map(call => call.method)).toEqual(['POST', 'GET', 'POST'])
  expect(wechat.calls[1]?.path).toContain('/out-trade-no/' + tradeNo)
  expect(wechat.calls[2]?.body?.out_trade_no).toBe(tradeNo)
}))

it.skipIf(!hasPostgres)('stores nothing for an enabled channel this process has no adapter for', () => withDatabase(async db => {
  const { secrets, accountId } = await setup(db)
  const partial = new Orders(db, new PaymentMethods({
    gateways: { alipay: new AlipayGateway() }, credentials: new Map(), secrets, publicBaseUrl: 'https://cloud.example.test',
  }))
  await expect(partial.create(accountId, 'key', request('studio', 'wechat')))
    .rejects.toMatchObject({ code: 'HUA_PAYMENT_UNAVAILABLE', status: 503 })
  expect(await written(db)).toEqual({ keys: 0, memberships: 0, top_ups: 0, payments: 0 })
}))

it.skipIf(!hasPostgres)('leaves a trade the provider already moved to the settlement handler', () => withDatabase(async db => {
  const { orders, provider, server, accountId } = await setup(db)
  provider.answer = unreachable
  const created = await orders.create(accountId, 'key', request('credits'))
  provider.answer = () => ({ code: '10000', trade_status: 'TRADE_CLOSED', trade_no: 'receipt' })
  expect(await orders.create(accountId, 'key', request('credits'))).toEqual({ order_id: created.order_id })
  expect(trades(server).map(([method]) => method)).toEqual(['precreate', 'query'])
  expect((await orders.get(accountId, created.order_id)).payment_status).toBe('unpaid')
}))

it.skipIf(!hasPostgres)('lets one request at a time create a trade and ignores an answer that outlived its lease', () => withDatabase(async db => {
  const { orders, provider, server, accountId } = await setup(db)
  let open = () => {}
  provider.gate = new Promise(resolve => { open = resolve })
  const slow = orders.create(accountId, 'key', request('studio'))
  while (!server.calls.length) await Bun.sleep(5)
  expect(await orders.create(accountId, 'key', request('studio'))).toEqual({ order_id: expect.any(String) })
  expect(server.calls).toHaveLength(1)

  await expireLease(db)
  provider.gate = Promise.resolve()
  const resumed = await orders.create(accountId, 'key', request('studio'))
  expect(resumed).toMatchObject({ status: 'pending', checkout: { kind: 'qr' } })
  open()
  expect(await slow).toEqual(resumed)
  expect([...await db.execute(sql`SELECT kind FROM payments.payment_events`)]).toEqual([{ kind: 'created' }])
}))

it.skipIf(!hasPostgres)('closes a refused order, frees the membership slot and keeps the refusal on repeats', () => withDatabase(async db => {
  const { orders, provider, server, accountId } = await setup(db)
  provider.answer = () => ({ code: '40004', msg: 'Business Failed', sub_code: 'ACQ.ACCESS_FORBIDDEN' })
  const refused = await orders.create(accountId, 'first', request('studio'))
  expect(refused).toMatchObject({ status: 'closed', payment_status: 'closed', grant_status: 'pending' })
  provider.answer = accepts
  expect(await orders.create(accountId, 'first', request('studio'))).toEqual(refused)
  expect(server.calls).toHaveLength(1)
  expect(await orders.create(accountId, 'second', request('studio'))).toMatchObject({ status: 'pending' })
  expect([...await db.execute(sql`SELECT status, last_error_code FROM payments.payments ORDER BY created_at`)]).toEqual([
    { status: 'failed', last_error_code: 'ACQ.ACCESS_FORBIDDEN' }, { status: 'pending', last_error_code: null },
  ])
}))

it.skipIf(!hasPostgres)('pages both kinds of order by time and fulfils the snapshot confirmed at purchase', () => withDatabase(async db => {
  const { orders, publish, accountId } = await setup(db)
  const ids: string[] = []
  for (const [key, product] of [['1', 'credits'], ['2', 'studio'], ['3', 'space'], ['4', 'credits'], ['5', 'space']] as const) {
    ids.unshift((await orders.create(accountId, key, request(product))).order_id)
  }
  await publish('credits', { ...products.credits, credits: '1', price_minor: '1' }, '1')
  const seen: string[] = []
  let cursor: string | undefined
  do {
    const page = commerceSchemas.Orders.parse(await orders.list(accountId, { limit: '2', cursor }))
    expect(page.items.length).toBeLessThanOrEqual(2)
    seen.push(...page.items.map(item => item.order_id))
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  expect(seen).toEqual(ids)

  const topUp = ids.at(-1)!
  await db.execute(sql`UPDATE billing.billing_top_ups SET status = 'paid' WHERE id = ${topUp}`)
  expect((await orders.list(accountId, { status: 'paid' })).items.map(item => item.order_id)).toEqual([topUp])
  expect((await orders.list(accountId, { status: 'pending' })).items).toHaveLength(4)
  const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
  expect((await db.transaction(tx => grants.grant(tx, accountId, { kind: 'top_up', orderId: topUp }))).balance)
    .toBe(BigInt(products.credits.credits))
  expect(await orders.get(accountId, topUp)).toMatchObject({
    product_version: '1', amount_minor: products.credits.price_minor, status: 'paid', grant_status: 'granted',
  })
  const [row] = await db.execute<{ snapshot: Plan }>(sql`SELECT snapshot FROM growth.membership_orders WHERE id = ${ids[3]!}`)
  expect(row?.snapshot).toEqual({ ...products.studio, product_id: 'studio', version: '1' })
}))

it('rejects an invalid order lifetime', () => {
  const methods = { current: async () => '', open: async () => { throw new Error('unused') } }
  for (const ttlMs of [0, 1.5]) expect(() => new Orders({} as CloudDatabase, methods, { ttlMs })).toThrow(RangeError)
})

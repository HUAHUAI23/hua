import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingGrants } from '../src/billing/grant.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { commerceSchemas, type Plan } from '../src/contracts/commerce.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { grantMembershipPeriod } from '../src/growth/periods.ts'
import { productForOrder } from '../src/growth/products.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { Orders } from '../src/orders/service.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import type { alipayServer } from './alipay-fixture.ts'
import { signIn } from './auth-contract.ts'
import { cancelContract, checkoutContract, client, orderContract } from './cloud-contract.ts'
import { accepts, products, request, setupOrders as setup, unreachable, wechatAccepts } from './orders-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'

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
  const contract = await orderContract(app, signInOther)
  const { user, order } = contract
  const yearZero = Buffer.from('0000-01-01T00:00:00.000000Z/' + order.order_id).toString('base64url')
  for (const path of ['/orders/invalid', '/orders?cursor=invalid', '/orders?cursor=' + yearZero, '/orders?status=unknown', '/orders?account_id=other']) {
    const response = await user.get(path)
    expect(response.status).toBe(400)
    accountSchemas.ApiError.parse(await response.json())
  }
  const upper = await user.get('/orders/' + order.order_id.toUpperCase())
  expect(commerceSchemas.Order.parse(await upper.json())).toEqual(order)
  expect(upper.headers.get('Cache-Control')).toBe('no-store')

  expect((await user.post('/orders/invalid/cancel', 'key')).status).toBe(400)
  await cancelContract(contract)
  const path = '/orders/' + order.order_id
  expect((await user.post(path.toUpperCase().replace('ORDERS', 'orders') + '/cancel', 'key')).status).toBe(200)
  const conflict = await user.post('/orders/' + uuidv7() + '/cancel', 'key')
  expect([conflict.status, await conflict.json()]).toMatchObject([409, { code: 'HUA_ORDER_KEY_CONFLICT' }])
  const cancels = []
  for (let i = 0; i < 31; i++) cancels.push((await user.post(path + '/cancel', 'key')).status)
  expect(cancels).toContain(429)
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
  const { secrets, payments, accountId } = await setup(db)
  const partial = new Orders(db, new PaymentMethods({
    gateways: { alipay: new AlipayGateway() }, credentials: new Map(), secrets, publicBaseUrl: 'https://cloud.example.test',
  }), payments)
  await expect(partial.create(accountId, 'key', request('studio', 'wechat')))
    .rejects.toMatchObject({ code: 'HUA_PAYMENT_UNAVAILABLE', status: 503 })
  expect(await written(db)).toEqual({ keys: 0, memberships: 0, top_ups: 0, payments: 0 })
}))

it.skipIf(!hasPostgres)('closes the order when a repeated request finds its trade closed', () => withDatabase(async db => {
  const { orders, provider, server, accountId } = await setup(db)
  provider.answer = unreachable
  const created = await orders.create(accountId, 'key', request('credits'))
  provider.answer = () => ({ code: '10000', trade_status: 'TRADE_CLOSED', trade_no: 'receipt' })
  expect(await orders.create(accountId, 'key', request('credits'))).toMatchObject({
    order_id: created.order_id, status: 'closed', payment_status: 'closed', grant_status: 'pending',
  })
  expect(trades(server).map(([method]) => method)).toEqual(['precreate', 'query'])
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
    product_version: '1', product: { kind: 'credit_top_up', credits: products.credits.credits },
    amount_minor: products.credits.price_minor, status: 'paid', grant_status: 'granted',
  })
  expect((await orders.list(accountId, { status: 'paid' })).items[0]?.product)
    .toEqual({ kind: 'credit_top_up', credits: products.credits.credits })
  const listed = (await orders.list(accountId, { status: 'pending' })).items
  expect(listed.find(item => item.order_id === ids[3])?.product)
    .toEqual({ kind: 'membership', tier: 'studio', period_months: 1 })
  expect(listed.find(item => item.order_id === ids[0])?.product)
    .toEqual({ kind: 'space_addon', space_quota_bytes: products.space.space_quota_bytes, period_months: 1 })
  const [row] = await db.execute<{ snapshot: Plan }>(sql`SELECT snapshot FROM growth.membership_orders WHERE id = ${ids[3]!}`)
  expect(row?.snapshot).toEqual({ ...products.studio, product_id: 'studio', version: '1' })
}))

it('rejects an invalid order lifetime', () => {
  const methods = { current: async () => '', open: async () => { throw new Error('unused') } }
  for (const ttlMs of [0, 1.5]) expect(() => new Orders({} as CloudDatabase, methods, { apply: async () => {} }, { ttlMs })).toThrow(RangeError)
})

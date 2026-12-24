import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { formatMinorAmount } from '../src/payments/alipay/gateway.ts'
import { credential, keyPair, merchant_id, signedNotification } from './alipay-fixture.ts'
import { accepts, products, request, setupOrders, unreachable, wechatAccepts } from './orders-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'
import { wechatNotification, wechatTradePayload } from './wechat-fixture.ts'

type Provider = 'alipay' | 'wechat'
type Product = keyof typeof products
type Setup = Awaited<ReturnType<typeof setupOrders>>
interface Trade { tradeNo: string; amount: string; receipt?: string; event?: string; state?: 'paid' | 'closed' }

/** The form Alipay posts for a face-to-face trade. */
function alipayFields({ tradeNo, amount, receipt = '2026122422001400001', event = 'notify-1', state = 'paid' }: Trade) {
  const total = formatMinorAmount(BigInt(amount))
  return {
    app_id: credential.app_id, auth_app_id: credential.app_id, seller_id: merchant_id, buyer_id: '2088000000000002',
    notify_id: event, notify_type: 'trade_status_sync', notify_time: '2026-12-24 12:00:05', charset: 'utf-8', version: '1.0',
    out_trade_no: tradeNo, trade_no: receipt, trade_status: state === 'paid' ? 'TRADE_SUCCESS' : 'TRADE_CLOSED',
    subject: 'Hua 会员', total_amount: total, receipt_amount: total,
    gmt_create: '2026-12-24 12:00:00', gmt_payment: '2026-12-24 12:00:04',
  }
}

function wechatTrade({ tradeNo, amount, receipt = '4200000000000001' }: Trade) {
  return wechatTradePayload({ out_trade_no: tradeNo, transaction_id: receipt, amount: { total: Number(amount), currency: 'CNY' } })
}

function callback(provider: Provider, trade: Trade) {
  return provider === 'alipay'
    ? { body: signedNotification(alipayFields(trade)), headers: {} }
    : wechatNotification(wechatTrade(trade), { id: trade.event ?? 'evt-1' }, { now: Date.now() })
}

function deliver({ app }: Setup, provider: string, { body, headers }: { body: string; headers: Record<string, string> }) {
  return app.request('/v1/payments/notify/' + provider, { method: 'POST', body, headers })
}

const accepted = async (response: Response) => [response.status, await response.text()]
const success = { alipay: [200, 'success'], wechat: [200, ''] }

async function payment(db: CloudDatabase, orderId: string) {
  const [row] = await db.execute<{ id: string; trade_no: string; status: string; provider_trade_id: string | null; last_error_code: string | null }>(sql`
    SELECT id, trade_no, status, provider_trade_id, last_error_code FROM payments.payments WHERE subject_id = ${orderId}`)
  if (!row) throw new Error('Missing payment')
  return row
}

/** Creates an order and returns the trade a payer would complete. */
async function buy(setup: Setup, db: CloudDatabase, product: Product, provider: Provider = 'alipay', accountId = setup.accountId) {
  const { order_id } = await setup.orders.create(accountId, uuidv7(), request(product, provider))
  const { id, trade_no } = await payment(db, order_id)
  return { orderId: order_id, paymentId: id, trade: { tradeNo: trade_no, amount: products[product].price_minor } }
}

/** Everything a payment may grant, across all accounts. */
async function granted(db: CloudDatabase) {
  const [row] = await db.execute(sql`
    SELECT (SELECT count(*)::int FROM growth.membership_periods) AS periods,
           (SELECT count(*)::int FROM growth.account_addons) AS addons,
           (SELECT count(*)::int FROM billing.billing_transactions) AS transactions,
           (SELECT coalesce(sum(balance), 0)::text FROM billing.credit_balances) AS balance,
           (SELECT count(*)::int FROM ops.domain_events WHERE payload->>'type' = 'payments.changed') AS changes`)
  return row
}
const nothing = { periods: 0, addons: 0, transactions: 0, balance: '0', changes: 0 }

async function events(db: CloudDatabase, paymentId: string) {
  const rows = await db.execute<{ kind: string; source: string }>(sql`
    SELECT kind, source FROM payments.payment_events WHERE payment_id = ${paymentId} ORDER BY occurred_at, id`)
  return rows.map(row => row.kind + ' ' + row.source)
}

/** Answers queries with a paid trade. */
function pays(setup: Setup, provider: Provider, trade: Trade) {
  if (provider === 'alipay') setup.provider.answer = () => ({ code: '10000', msg: 'Success', ...alipayFields(trade) })
  else setup.provider.wechatAnswer = () => ({ json: wechatTrade(trade) })
}

const grants: Record<Product, object> = {
  studio: { periods: 1, transactions: 1, balance: '1000' },
  pro: { periods: 1, transactions: 1, balance: '1000' },
  space: { addons: 1 },
  credits: { transactions: 1, balance: products.credits.credits },
}

for (const provider of ['alipay', 'wechat'] as const) {
  for (const product of ['studio', 'space', 'credits'] as const) {
    it.skipIf(!hasPostgres)(`grants ${product} once for repeated and concurrent ${provider} notifications and queries`, () => withDatabase(async db => {
      const setup = await setupOrders(db)
      const { orderId, paymentId, trade } = await buy(setup, db, product, provider)
      pays(setup, provider, trade)
      const [first, ...others] = await Promise.all([
        ...['a', 'a', 'b', 'c'].map(event => deliver(setup, provider, callback(provider, { ...trade, event }))),
        ...[1, 2].map(() => setup.payments.sync(paymentId, 'sync')),
      ])
      for (const reply of [first, ...others.slice(0, 3)]) expect(await accepted(reply!)).toEqual(success[provider])
      expect(await accepted(await deliver(setup, provider, callback(provider, { ...trade, event: 'late' })))).toEqual(success[provider])

      expect(await granted(db)).toEqual({ ...nothing, changes: 1, ...grants[product] })
      const order = await setup.orders.get(setup.accountId, orderId)
      expect(order).toMatchObject({ status: 'paid', payment_status: 'paid', grant_status: 'granted' })
      expect(order.checkout).toBeUndefined()
      const journal = await events(db, paymentId)
      expect(journal.filter(event => event.startsWith('succeeded'))).toHaveLength(1)
      expect(journal.filter(event => event === 'notified notify')).toHaveLength(4)
      expect(journal.filter(event => event.startsWith('queried'))).toHaveLength(1)
      const [event] = await db.execute<{ payload: object }>(sql`
        SELECT payload FROM ops.domain_events WHERE payload->>'type' = 'payments.changed'`)
      expect(event?.payload).toMatchObject({ payment_id: paymentId, order_id: orderId, status: 'paid' })
    }))
  }

  it.skipIf(!hasPostgres)(`settles a ${provider} callback that arrives before the checkout response`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    // Leaves the payment without a checkout, as if the response were still on its way.
    if (provider === 'alipay') setup.provider.answer = unreachable
    else setup.provider.wechatAnswer = () => { throw new Error('offline') }
    const { orderId, trade } = await buy(setup, db, 'studio', provider)
    expect((await payment(db, orderId)).status).toBe('creating')
    expect(await accepted(await deliver(setup, provider, callback(provider, trade)))).toEqual(success[provider])
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', grant_status: 'granted' })
  }))

  it.skipIf(!hasPostgres)(`refuses ${provider} payments of another amount or an already used receipt`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    const { orderId, paymentId, trade } = await buy(setup, db, 'studio', provider)
    for (const amount of ['9899', '9901']) {
      const wrong = { ...trade, amount, event: 'amount-' + amount }
      expect((await deliver(setup, provider, callback(provider, wrong))).status).toBe(500)
      pays(setup, provider, wrong)
      await expect(setup.payments.sync(paymentId, 'sync')).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })
    }
    expect(await granted(db)).toEqual(nothing)
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'pending', payment_status: 'unpaid', grant_status: 'pending' })
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', last_error_code: 'HUA_PAYMENT_MISMATCH' })
    expect((await events(db, paymentId)).filter(event => event.startsWith('mismatch'))).toHaveLength(4)

    expect((await deliver(setup, provider, callback(provider, { ...trade, event: 'right' }))).status).toBe(200)
    const after = await granted(db)
    setup.provider.answer = accepts
    setup.provider.wechatAnswer = wechatAccepts
    const other = await buy(setup, db, 'credits', provider, setup.otherId)
    expect((await deliver(setup, provider, callback(provider, { ...other.trade, event: 'reused' }))).status).toBe(500)
    expect(await granted(db)).toEqual(after)
    expect((await payment(db, other.orderId)).status).toBe('pending')
  }))
}

it.skipIf(!hasPostgres)('refuses forged, foreign and unknown notifications', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const alipayOrder = await buy(setup, db, 'credits')
  const wechatOrder = await buy(setup, db, 'credits', 'wechat')
  const fields = alipayFields(alipayOrder.trade)
  const now = Date.now()
  const refused = [
    ['alipay', signedNotification(fields, keyPair().privateKey)],
    ['alipay', callback('alipay', alipayOrder.trade).body.replace('TRADE_SUCCESS', 'TRADE_FINISHED')],
    ['alipay', signedNotification({ ...fields, seller_id: '2088000000000009' })],
    ['alipay', signedNotification({ ...fields, app_id: '2021000000000009' })],
    ['alipay', signedNotification({ ...fields, out_trade_no: 'P20261224000000000000000000' })],
    // A trade number belongs to the channel it was opened with.
    ['alipay', signedNotification({ ...fields, out_trade_no: wechatOrder.trade.tradeNo })],
    ['wechat', wechatNotification(wechatTrade(wechatOrder.trade), {}, { now, signer: keyPair().privateKey })],
    ['wechat', wechatNotification({ ...wechatTrade(wechatOrder.trade), mchid: '1900000009' }, {}, { now })],
    ['wechat', wechatNotification({ ...wechatTrade(wechatOrder.trade), appid: 'wx0000000000000000' }, {}, { now })],
    ['wechat', wechatNotification({ ...wechatTrade(wechatOrder.trade), amount: { total: 1, currency: 'USD' } }, {}, { now })],
    ['alipay', ''],
    ['wechat', '{'],
  ] as const
  for (const [provider, input] of refused) {
    const response = await deliver(setup, provider, typeof input === 'string' ? { body: input, headers: {} } : input)
    expect(response.status).toBe(500)
    expect(await response.text()).toBe(provider === 'alipay'
      ? 'fail' : JSON.stringify({ code: 'FAIL', message: 'Payment notification could not be processed' }))
  }
  expect((await deliver(setup, 'stripe', { body: '', headers: {} })).status).toBe(404)
  expect((await deliver(setup, 'alipay', { body: 'a'.repeat(64 * 1024 + 1), headers: {} })).status).toBe(413)
  expect(await granted(db)).toEqual(nothing)
  for (const { orderId } of [alipayOrder, wechatOrder]) expect((await payment(db, orderId)).status).toBe('pending')
}))

it.skipIf(!hasPostgres)('verifies a callback with the channel version the payment was opened with', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId, paymentId, trade } = await buy(setup, db, 'credits')
  // The next version belongs to another app of the same merchant, which shares the provider's key.
  setup.credentials.set('alipay', { ...credential, app_id: '2021000000000002' })
  await setup.channel('alipay', '1')
  const foreign = signedNotification({ ...alipayFields({ ...trade, event: 'foreign' }), app_id: '2021000000000002' })
  expect((await deliver(setup, 'alipay', { body: foreign, headers: {} })).status).toBe(500)
  expect(await events(db, paymentId)).toEqual(['created request', 'mismatch notify'])
  expect(await granted(db)).toEqual(nothing)

  await setup.channel('alipay', '2', false)
  expect((await deliver(setup, 'alipay', callback('alipay', trade))).status).toBe(200)
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', grant_status: 'granted' })
}))

it.skipIf(!hasPostgres)('keeps the first final outcome when a contradicting one follows', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const closing = await buy(setup, db, 'studio')
  const closed = callback('alipay', { ...closing.trade, state: 'closed', event: 'closed' })
  expect((await deliver(setup, 'alipay', closed)).status).toBe(200)
  expect((await deliver(setup, 'alipay', closed)).status).toBe(200)
  expect(await setup.orders.get(setup.accountId, closing.orderId)).toMatchObject({ status: 'closed', payment_status: 'closed' })
  expect((await deliver(setup, 'alipay', callback('alipay', closing.trade))).status).toBe(500)
  expect(await granted(db)).toEqual({ ...nothing, changes: 1 })
  expect(await events(db, closing.paymentId)).toEqual([
    'created request', 'notified notify', 'closed notify', 'notified notify', 'mismatch notify',
  ])

  const paying = await buy(setup, db, 'studio')
  const trade = { ...paying.trade, receipt: 'receipt-2' }
  expect((await deliver(setup, 'alipay', callback('alipay', { ...trade, event: 'paid-2' }))).status).toBe(200)
  const after = await granted(db)
  for (const change of [{ state: 'closed' as const }, { receipt: 'receipt-3' }]) {
    const event = JSON.stringify(change)
    expect((await deliver(setup, 'alipay', callback('alipay', { ...trade, ...change, event }))).status).toBe(500)
  }
  expect(await granted(db)).toEqual(after)
  expect(await payment(db, paying.orderId)).toMatchObject({ status: 'succeeded', provider_trade_id: 'receipt-2' })
}))

it.skipIf(!hasPostgres)('pays an order whose cancellation the provider has not confirmed', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId, trade } = await buy(setup, db, 'studio')
  await db.execute(sql`UPDATE growth.membership_orders SET status = 'cancel_requested' WHERE id = ${orderId}`)
  await db.execute(sql`
    UPDATE payments.payments SET close_requested_at = now(), close_reason = 'cancelled', expires_at = now() WHERE subject_id = ${orderId}`)
  expect((await deliver(setup, 'alipay', callback('alipay', trade))).status).toBe(200)
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', payment_status: 'paid', grant_status: 'granted' })
}))

it.skipIf(!hasPostgres)('rolls everything back when a grant fails and settles on the next delivery', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const failures = [
    ['studio', 'billing.billing_transactions'], ['space', 'growth.entitlement_states'], ['credits', 'ops.domain_events'],
  ] as const
  for (const [product, table] of failures) {
    const before = await granted(db)
    const { orderId, paymentId, trade } = await buy(setup, db, product)
    const notification = callback('alipay', { ...trade, receipt: 'receipt-' + product, event: product })
    await db.execute(sql.raw(`ALTER TABLE ${table} ADD CONSTRAINT injected CHECK (false) NOT VALID`))
    expect((await deliver(setup, 'alipay', notification)).status).toBe(500)
    await db.execute(sql.raw(`ALTER TABLE ${table} DROP CONSTRAINT injected`))
    expect(await granted(db)).toEqual(before)
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', provider_trade_id: null, last_error_code: 'HUA_API_INTERNAL' })
    expect(await events(db, paymentId)).toEqual(['created request'])
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'pending', grant_status: 'pending' })

    expect((await deliver(setup, 'alipay', notification)).status).toBe(200)
    expect(await payment(db, orderId)).toMatchObject({ status: 'succeeded', last_error_code: null })
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', grant_status: 'granted' })
  }
}))

it.skipIf(!hasPostgres)('queues a renewal without granting its credits early', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  for (const receipt of ['first', 'second']) {
    const { orderId, trade } = await buy(setup, db, 'studio')
    expect((await deliver(setup, 'alipay', callback('alipay', { ...trade, receipt, event: receipt }))).status).toBe(200)
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', grant_status: 'granted' })
  }
  expect(await granted(db)).toMatchObject({ periods: 2, transactions: 1, balance: '1000', changes: 2 })
}))

it.skipIf(!hasPostgres)('settles a trade that a repeated order request finds paid', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  setup.provider.answer = unreachable
  const { order_id } = await setup.orders.create(setup.accountId, 'key', request('credits'))
  const { id, trade_no } = await payment(db, order_id)
  pays(setup, 'alipay', { tradeNo: trade_no, amount: products.credits.price_minor })
  expect(await setup.orders.create(setup.accountId, 'key', request('credits'))).toMatchObject({
    order_id, status: 'paid', payment_status: 'paid', grant_status: 'granted',
  })
  expect(await events(db, id)).toEqual(['create_failed request', 'queried request', 'succeeded request'])
}))

it.skipIf(!hasPostgres)('rechecks a payment for finance and replays the original answer', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId, paymentId, trade } = await buy(setup, db, 'credits')
  const actor = uuidv7()
  const admin = createAdminApp(db, async () => ({ id: actor, role: 'finance' }), { syncPayment: setup.payments.syncPayment })
  const recheck = async (key: string, id = paymentId) => {
    const response = await admin.request('/v1/admin/payments/' + id + '/sync', {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Idempotency-Key': key },
    }, { internal: true })
    return [response.status, await response.json()]
  }
  const answer = (status: string) => [200, { payment_id: paymentId, order_id: orderId, status }]
  setup.provider.answer = unreachable
  expect(await recheck('first')).toMatchObject([503, { code: 'HUA_PAYMENT_UNAVAILABLE', retryable: true }])
  expect((await payment(db, orderId)).last_error_code).toBe('ALIPAY_NETWORK_ERROR')
  setup.provider.answer = accepts
  expect(await recheck('first')).toEqual(answer('unpaid'))
  pays(setup, 'alipay', { ...trade, amount: '1' })
  expect(await recheck('second')).toMatchObject([409, { code: 'HUA_PAYMENT_MISMATCH' }])
  pays(setup, 'alipay', trade)
  expect(await recheck('second')).toEqual(answer('paid'))
  const calls = setup.server.calls.length
  expect(await recheck('first')).toEqual(answer('unpaid'))
  expect(await recheck('second')).toEqual(answer('paid'))
  expect(setup.server.calls).toHaveLength(calls)
  expect(await recheck('third', uuidv7())).toMatchObject([404, { code: 'HUA_PAYMENT_NOT_FOUND' }])
  expect(await granted(db)).toMatchObject({ transactions: 1, changes: 1 })
}))

import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { PaymentChecks } from '../src/payments/checks.ts'
import { accepts, missing, request, setupOrders, unreachable, wechatAccepts } from './orders-fixture.ts'
import {
  accepted, alipayFields, buy, callback, deliver, events, granted, nothing, payment, pays, success, type Setup, type Trade,
} from './payments-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'

/** One worker process. Everything it knows comes from the database, so a new one stands for a restart. */
function worker(db: CloudDatabase, setup: Setup, maxAttempts = 3) {
  const alerts: string[][] = []
  const checks = new PaymentChecks(db, setup.payments, {
    maxAttempts, async alert(...input) { alerts.push(input) },
  })
  return { alerts, advance: () => checks.advance() }
}

const makeDue = (db: CloudDatabase) => db.execute(sql`UPDATE payments.payments SET next_check_at = clock_timestamp()`)
/** Moves the deadline into the past. */
const expire = (db: CloudDatabase, seconds = 31) => db.execute(sql`
  UPDATE payments.payments SET expires_at = clock_timestamp() - ${seconds} * interval '1 second', next_check_at = clock_timestamp()`)

async function schedule(db: CloudDatabase, orderId: string) {
  const [row] = await db.execute<{ delay: number; check_count: number; leased: boolean; close_reason: string | null }>(sql`
    SELECT round(extract(epoch FROM next_check_at - clock_timestamp()))::int AS delay, check_count,
           lease_token IS NOT NULL AS leased, close_reason
    FROM payments.payments WHERE subject_id = ${orderId}`)
  if (!row) throw new Error('Missing payment')
  return row
}

const cancel = (setup: Setup, orderId: string) => setup.orders.cancel(setup.accountId, uuidv7(), orderId)

/** Provider methods called since the last call to this function. */
function calls({ server, wechat }: Setup) {
  return [
    ...server.calls.splice(0).map(call => call.method.replace('alipay.trade.', '')),
    ...wechat.calls.splice(0).map(call => call.method + (call.path.endsWith('/close') ? ' close' : '')),
  ]
}

/** An unpaid trade that Alipay knows because someone scanned the code. */
const scanned = (setup: Setup, trade: Trade, close: Record<string, unknown>) => {
  setup.provider.answer = call => call.method === 'alipay.trade.query'
    ? { ...alipayFields(trade), code: '10000', trade_status: 'WAIT_BUYER_PAY' } : close
}

for (const provider of ['alipay', 'wechat'] as const) {
  it.skipIf(!hasPostgres)(`closes a cancelled ${provider} order at the provider and frees the membership slot`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    const { orderId, paymentId } = await buy(setup, db, 'studio', provider)
    calls(setup)
    expect(await cancel(setup, orderId)).toMatchObject({ status: 'cancel_requested', payment_status: 'unpaid' })
    expect(calls(setup)).toEqual([])
    await expect(setup.orders.create(setup.accountId, 'next', request('studio', provider))).rejects.toMatchObject({ code: 'HUA_ORDER_PENDING' })

    expect(await worker(db, setup).advance()).toBe(1)
    expect(calls(setup)).toEqual(provider === 'alipay' ? ['query', 'close'] : ['GET', 'POST close'])
    const cancelled = { status: 'cancelled', payment_status: 'closed', grant_status: 'pending' }
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject(cancelled)
    expect(await cancel(setup, orderId)).toMatchObject(cancelled)
    expect(await schedule(db, orderId)).toMatchObject({ close_reason: 'cancelled', leased: false })
    expect(await events(db, paymentId)).toEqual(['created request', 'withdrawn scheduler', 'closed scheduler'])
    expect(await granted(db)).toEqual({ ...nothing, changes: 1 })
    expect(await worker(db, setup).advance()).toBe(0)
    expect(await setup.orders.create(setup.accountId, 'next', request('studio', provider))).toMatchObject({ status: 'pending' })
  }))

  it.skipIf(!hasPostgres)(`closes an expired ${provider} order after the grace period`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    const { orderId } = await buy(setup, db, 'credits', provider)
    await expire(db, 5)
    await worker(db, setup).advance()
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'pending' })
    await expire(db)
    await worker(db, setup).advance()
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'closed', payment_status: 'closed', grant_status: 'pending' })
    expect((await schedule(db, orderId)).close_reason).toBe('expired')
  }))

  it.skipIf(!hasPostgres)(`grants a paid ${provider} order whose notification was lost, even when cancelled or expired`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    for (const [product, late] of [['space', 'waiting'], ['studio', 'cancelled'], ['credits', 'expired']] as const) {
      setup.provider.answer = accepts
      setup.provider.wechatAnswer = wechatAccepts
      const { orderId, paymentId, trade } = await buy(setup, db, product, provider)
      if (late === 'cancelled') await cancel(setup, orderId)
      if (late === 'expired') await expire(db)
      else await makeDue(db)
      pays(setup, provider, { ...trade, receipt: 'receipt-' + product })
      await worker(db, setup).advance()
      const paid = { status: 'paid', payment_status: 'paid', grant_status: 'granted' }
      expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject(paid)
      // A paid order cannot be cancelled into a refund.
      expect(await cancel(setup, orderId)).toMatchObject(paid)
      expect(await events(db, paymentId)).toEqual(['created request', 'queried scheduler', 'succeeded scheduler'])
    }
    expect(await granted(db)).toMatchObject({ periods: 1, addons: 1, transactions: 2, changes: 3 })
  }))

  it.skipIf(!hasPostgres)(`settles a ${provider} payment that beats the closing request`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    const { orderId, trade } = await buy(setup, db, 'studio', provider)
    await cancel(setup, orderId)
    if (provider === 'alipay') scanned(setup, trade, { code: '40004', sub_code: 'ACQ.TRADE_STATUS_ERROR' })
    else {
      setup.provider.wechatAnswer = call => call.method === 'POST'
        ? { status: 400, json: { code: 'ORDERPAID', message: 'Paid' } } : wechatAccepts(call)
    }
    const { advance } = worker(db, setup)
    await advance()
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancel_requested', payment_status: 'unpaid' })
    expect(await schedule(db, orderId)).toMatchObject({ delay: 5, leased: false })
    pays(setup, provider, trade)
    await makeDue(db)
    await advance()
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'paid', grant_status: 'granted' })
  }))

  it.skipIf(!hasPostgres)(`isolates a ${provider} payment that arrives after the closure was confirmed`, () => withDatabase(async db => {
    const setup = await setupOrders(db)
    const { orderId, trade } = await buy(setup, db, 'studio', provider)
    await cancel(setup, orderId)
    await worker(db, setup).advance()
    expect((await deliver(setup, provider, callback(provider, trade))).status).toBe(500)
    expect(await payment(db, orderId)).toMatchObject({ status: 'closed', last_error_code: 'HUA_PAYMENT_MISMATCH' })
    expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled', grant_status: 'pending' })
    expect(await granted(db)).toEqual({ ...nothing, changes: 1 })
  }))
}

it.skipIf(!hasPostgres)('ends in one outcome when cancellation, closure and payment race', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  for (let round = 0; round < 6; round++) {
    const { orderId, trade } = await buy(setup, db, 'studio')
    await makeDue(db)
    const before = await granted(db)
    await Promise.all([
      cancel(setup, orderId), cancel(setup, orderId), worker(db, setup).advance(),
      deliver(setup, 'alipay', callback('alipay', { ...trade, receipt: 'receipt-' + round, event: 'event-' + round })),
    ])
    for (let pass = 0; pass < 2; pass++) await worker(db, setup).advance()
    const order = await setup.orders.get(setup.accountId, orderId)
    expect([['paid', 'granted'], ['cancelled', 'pending']]).toContainEqual([order.status, order.grant_status])
    expect(Number((await granted(db))?.periods) - Number(before?.periods)).toBe(order.status === 'paid' ? 1 : 0)
    expect(await schedule(db, orderId)).toMatchObject({ leased: false })
  }
}))

it.skipIf(!hasPostgres)('closes without granting when Alipay refunds a payment that beat the withdrawal', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const refunds = () => {
    setup.provider.answer = call => call.method === 'alipay.trade.cancel'
      ? { code: '10000', retry_flag: 'N', action: 'refund' } : missing
  }
  const { orderId, paymentId, trade } = await buy(setup, db, 'studio')
  await cancel(setup, orderId)
  refunds()
  const { advance, alerts } = worker(db, setup)
  await advance()
  expect(await payment(db, orderId)).toMatchObject({ status: 'refunded' })
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled', payment_status: 'closed', grant_status: 'pending' })
  expect(await events(db, paymentId)).toEqual(['created request', 'withdrawn scheduler', 'refunded scheduler'])
  expect(await accepted(await deliver(setup, 'alipay', callback('alipay', trade)))).toEqual(success.alipay)
  expect(await granted(db)).toEqual({ ...nothing, changes: 1 })
  expect(alerts).toEqual([])

  // The notification settles between the query and the refund, so the order was already granted.
  setup.provider.answer = accepts
  const granting = await buy(setup, db, 'credits')
  await cancel(setup, granting.orderId)
  let settled: Promise<Response> | undefined
  setup.provider.answer = call => {
    if (call.method === 'alipay.trade.close') {
      settled = Promise.resolve(deliver(setup, 'alipay', callback('alipay', { ...granting.trade, receipt: 'receipt-2', event: 'late' })))
      setup.provider.gate = settled.then(() => {})
    }
    return call.method === 'alipay.trade.cancel' ? { code: '10000', retry_flag: 'N', action: 'refund' } : missing
  }
  await advance()
  expect((await settled)?.status).toBe(200)
  expect(await payment(db, granting.orderId)).toMatchObject({ status: 'succeeded', last_error_code: 'HUA_PAYMENT_MISMATCH' })
  expect(alerts).toEqual([[granting.paymentId, 'HUA_PAYMENT_MISMATCH']])
}))

it.skipIf(!hasPostgres)('lets one of several workers check a payment and resumes after a worker disappears', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId } = await buy(setup, db, 'studio')
  await cancel(setup, orderId)
  calls(setup)
  let open = () => {}
  setup.provider.gate = new Promise(resolve => { open = resolve })
  const stalled = worker(db, setup).advance()
  while (!setup.server.calls.length) await Bun.sleep(5)
  expect(await Promise.all([1, 2, 3].map(() => worker(db, setup).advance()))).toEqual([0, 0, 0])
  expect(calls(setup)).toEqual(['query'])

  await db.execute(sql`UPDATE payments.payments SET lease_until = clock_timestamp()`)
  await makeDue(db)
  setup.provider.gate = Promise.resolve()
  expect((await Promise.all([1, 2, 3].map(() => worker(db, setup).advance()))).sort()).toEqual([0, 0, 1])
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled' })
  open()
  await stalled
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled', payment_status: 'closed' })
  expect(await granted(db)).toEqual({ ...nothing, changes: 1 })
}))

it.skipIf(!hasPostgres)('does not let a worker that lost its lease postpone the next check', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId } = await buy(setup, db, 'studio')
  await makeDue(db)
  let open = () => {}
  setup.provider.gate = new Promise(resolve => { open = resolve })
  const stalled = worker(db, setup).advance()
  while (setup.server.calls.length < 2) await Bun.sleep(5)
  const token = uuidv7()
  await db.execute(sql`UPDATE payments.payments SET lease_token = ${token}`)
  open()
  await stalled
  expect([...await db.execute(sql`SELECT lease_token FROM payments.payments WHERE subject_id = ${orderId}`)]).toEqual([{ lease_token: token }])
}))

it.skipIf(!hasPostgres)('handles a cancellation that arrives during a check in the next pass', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId } = await buy(setup, db, 'studio')
  await makeDue(db)
  let open = () => {}
  setup.provider.gate = new Promise(resolve => { open = resolve })
  const { advance } = worker(db, setup)
  const checking = advance()
  while (setup.server.calls.length < 2) await Bun.sleep(5)
  await cancel(setup, orderId)
  open()
  await checking
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancel_requested' })
  await advance()
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled' })
}))

it.skipIf(!hasPostgres)('cancels an order whose creation is still running or never answered', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  let open = () => {}
  setup.provider.gate = new Promise(resolve => { open = resolve })
  const creating = setup.orders.create(setup.accountId, 'running', request('studio'))
  while (!setup.server.calls.length) await Bun.sleep(5)
  const [running] = (await setup.orders.list(setup.accountId, {})).items
  if (!running) throw new Error('Expected an order')
  await cancel(setup, running.order_id)
  // The creation holds the lease.
  expect(await worker(db, setup).advance()).toBe(0)
  open()
  const created = await creating
  expect(created).toMatchObject({ status: 'cancel_requested' })
  expect(created).not.toHaveProperty('checkout')

  setup.provider.answer = unreachable
  const lost = await setup.orders.create(setup.accountId, 'lost', request('credits'))
  await cancel(setup, lost.order_id)
  setup.provider.answer = accepts
  await makeDue(db)
  await worker(db, setup).advance()
  for (const { order_id } of [running, lost]) {
    expect(await setup.orders.get(setup.accountId, order_id)).toMatchObject({ status: 'cancelled', payment_status: 'closed' })
  }
}))

it.skipIf(!hasPostgres)('asks less often as an unpaid order ages', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId } = await buy(setup, db, 'studio')
  for (const [age, delay] of [[0, 10], [130, 30], [610, 60]] as const) {
    await db.execute(sql`UPDATE payments.payments SET created_at = clock_timestamp() - ${age} * interval '1 second', next_check_at = clock_timestamp()`)
    expect(await worker(db, setup).advance()).toBe(1)
    expect(await schedule(db, orderId)).toMatchObject({ delay, check_count: 0, leased: false })
    expect(await worker(db, setup).advance()).toBe(0)
  }
}))

it.skipIf(!hasPostgres)('backs off while the provider fails, alerts at the limit and recovers', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId, paymentId } = await buy(setup, db, 'studio')
  await cancel(setup, orderId)
  const { advance, alerts } = worker(db, setup)
  setup.provider.answer = unreachable
  for (const [check_count, delay] of [[1, 15], [2, 30], [3, 60], [4, 120]] as const) {
    await makeDue(db)
    await advance()
    expect(await schedule(db, orderId)).toMatchObject({ check_count, delay, leased: false })
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', last_error_code: 'ALIPAY_NETWORK_ERROR' })
  }
  expect(alerts).toEqual(Array(2).fill([paymentId, 'HUA_PAYMENT_UNAVAILABLE']))
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancel_requested' })
  setup.provider.answer = accepts
  await makeDue(db)
  await advance()
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'cancelled' })
  expect(await payment(db, orderId)).toMatchObject({ last_error_code: null })
}))

it.skipIf(!hasPostgres)('alerts at once and keeps the order open when the paid facts do not match', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId, paymentId, trade } = await buy(setup, db, 'credits')
  await expire(db)
  pays(setup, 'alipay', { ...trade, amount: '1' })
  const { advance, alerts } = worker(db, setup)
  await advance()
  expect(alerts).toEqual([[paymentId, 'HUA_PAYMENT_MISMATCH']])
  expect(await schedule(db, orderId)).toMatchObject({ delay: 300, leased: false })
  expect(await setup.orders.get(setup.accountId, orderId)).toMatchObject({ status: 'pending', grant_status: 'pending' })
  expect(await granted(db)).toEqual(nothing)
}))

it('rejects an invalid attempt limit', () => {
  const settlement = { sync: async () => ({ state: 'waiting' as const, exists: true }), withdraw: async () => true }
  for (const maxAttempts of [0, 1.5]) {
    expect(() => new PaymentChecks({} as CloudDatabase, settlement, { maxAttempts, alert: async () => {} })).toThrow(RangeError)
  }
})

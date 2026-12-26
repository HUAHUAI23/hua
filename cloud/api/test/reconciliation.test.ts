import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import { BillingGrants } from '../src/billing/grant.ts'
import { BillingReserves } from '../src/billing/reserve.ts'
import { BillingSettlements } from '../src/billing/settle.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { grantMembershipPeriod } from '../src/growth/periods.ts'
import { productForOrder, putProduct } from '../src/growth/products.ts'
import { GrowthSchedule } from '../src/growth/schedule.ts'
import { createOperatorAlerts } from '../src/ops/alerts.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import {
  createMethodTradeQuery,
  DailyReconciliation,
  dueReconciliationDate,
  parseReportDate,
  type ReconciliationOptions,
} from '../src/ops/reconciliation.ts'
import { Orders } from '../src/orders/service.ts'
import { orderSubjects } from '../src/orders/subjects.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import { PaymentChecks } from '../src/payments/checks.ts'
import { PaymentGatewayError, type TradeState } from '../src/payments/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { PaymentSettlement } from '../src/payments/settlement.ts'
import { WechatGateway } from '../src/payments/wechat/gateway.ts'
import { createAccount, seedDefaultRules } from './billing-fixture.ts'
import { FakeAlertChannel } from './fake-alerts.ts'
import { credentialsFor, merchants, newKeys, startFakeChannels } from './fake-channels.ts'
import { image } from './ledger-contract.ts'
import { accepts, products, request, setupOrders, unreachable, wechatAccepts } from './orders-fixture.ts'
import { buy, callback, deliver, payment, type Setup, type Trade } from './payments-fixture.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

/**
 * Reads a deterministic posting timestamp and a subsequent fixed reconciliation timestamp on the
 * same UTC calendar day so tests never rely on elapsed wall-clock time between SQL statements.
 */
async function deterministicWindow(db: CloudDatabase): Promise<{
  reportDate: string
  postedMicrosIso: string
  reconcileAt: Date
}> {
  const [row] = await db.execute<{ base_ms: Date | string }>(sql`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS base_ms`)
  const base = row ? new Date(row.base_ms) : new Date()
  const reportDate = base.toISOString().slice(0, 10)
  const { dayEnd } = parseReportDate(reportDate)
  const safeBaseMs = Math.min(base.getTime(), dayEnd.getTime() - 10)
  const safeBaseIso = new Date(safeBaseMs).toISOString()
  return {
    reportDate,
    // 100 microseconds past the whole millisecond reproduces PostgreSQL sub-ms `occurred_at`.
    postedMicrosIso: safeBaseIso.slice(0, -1) + '100Z',
    reconcileAt: new Date(safeBaseMs + 2),
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createHarness(
  db: CloudDatabase,
  setup?: Pick<Setup, 'methods'>,
  overrides?: {
    maxAttempts?: number
    settleLagMs?: number
    leaseClock?: ReconciliationOptions['leaseClock']
    leaseMs?: number
    onQueryTrade?: (tradeNo: string) => void
    trades?: Map<string, TradeState | (() => Promise<TradeState>)>
  },
) {
  const channel = new FakeAlertChannel()
  const alerts = createOperatorAlerts(channel)
  const baseQuery = setup ? createMethodTradeQuery(db, setup.methods) : undefined
  const reconciliation = new DailyReconciliation(db, {
    maxAttempts: overrides?.maxAttempts ?? 3,
    ...(overrides?.settleLagMs !== undefined && { settleLagMs: overrides.settleLagMs }),
    ...(overrides?.leaseClock && { leaseClock: overrides.leaseClock }),
    ...(overrides?.leaseMs !== undefined && { leaseMs: overrides.leaseMs }),
    ...((overrides?.trades || overrides?.onQueryTrade || baseQuery) && {
      queryTrade: async ref => {
        overrides?.onQueryTrade?.(ref.tradeNo)
        const custom = overrides?.trades?.get(ref.tradeNo)
        if (typeof custom === 'function') return custom()
        if (custom) return custom
        if (baseQuery) return baseQuery(ref)
        return { state: 'waiting', exists: false }
      },
    }),
    alerts,
  })
  return { channel, alerts, reconciliation }
}

it('validates report dates and respects the midnight settlement lag across leap years', () => {
  expect(parseReportDate('2028-02-29')).toEqual({
    reportDate: '2028-02-29',
    dayStart: new Date('2028-02-29T00:00:00.000Z'),
    dayEnd: new Date('2028-03-01T00:00:00.000Z'),
  })
  for (const invalid of ['2026-2-1', '2026-02-30', '2026-13-01', 'not-a-date']) {
    expect(() => parseReportDate(invalid)).toThrow(RangeError)
  }

  expect(dueReconciliationDate(new Date('2026-12-25T00:19:59.999Z'))).toBe('2026-12-23')
  expect(dueReconciliationDate(new Date('2026-12-25T00:20:00.000Z'))).toBe('2026-12-24')
  expect(dueReconciliationDate(new Date('2028-03-01T00:20:00.000Z'))).toBe('2028-02-29')
  expect(() => dueReconciliationDate(new Date('2026-12-25T00:00:00.000Z'), -1)).toThrow(RangeError)

  const alerts = createOperatorAlerts(new FakeAlertChannel())
  for (const maxAttempts of [0, 1.5]) {
    expect(() => new DailyReconciliation({} as CloudDatabase, { maxAttempts, alerts })).toThrow(RangeError)
  }
  expect(() => new DailyReconciliation({} as CloudDatabase, { maxAttempts: 1, settleLagMs: -5, alerts })).toThrow(RangeError)
  for (const leaseMs of [0, -10, 1.5]) {
    expect(() => new DailyReconciliation({} as CloudDatabase, { maxAttempts: 1, leaseMs, alerts })).toThrow(RangeError)
  }
})

it.skipIf(!hasPostgres)('upgrades from empty and M0 databases idempotently and enforces append-only audit runs', () => withDatabase(async db => {
  const folder = await mkdtemp(join(tmpdir(), 'hua-reconcile-m0-'))
  try {
    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }))
    await copyFile(join(migrationsFolder, '0001_identity.sql'), join(folder, '0001_identity.sql'))
    await migrate(db, { migrationsFolder: folder })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const userId = uuidv7()
  await db.execute(sql`INSERT INTO identity.users (id, email, display_name) VALUES (${userId}, 'm0@example.test', 'M0')`)
  await db.execute(sql`INSERT INTO identity.accounts (id, owner_user_id) VALUES (${uuidv7()}, ${userId})`)

  await upgrade(db)
  const history = () => db.execute(sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY id`)
  const first = await history()
  await upgrade(db)
  expect(await history()).toEqual(first)

  const runId = uuidv7()
  await db.execute(sql`
    INSERT INTO ops.reconciliation_runs (id, report_date, source, summary, findings)
    VALUES (${runId}, '2026-12-24', 'manual', '{"payments_checked":0}'::jsonb, '[]'::jsonb)`)
  await expect((async () => db.execute(sql`UPDATE ops.reconciliation_runs SET source = 'scheduler' WHERE id = ${runId}`))())
    .rejects.toThrow()
  await expect((async () => db.execute(sql`DELETE FROM ops.reconciliation_runs WHERE id = ${runId}`))())
    .rejects.toThrow()
  await expect((async () => db.execute(sql`
    INSERT INTO ops.reconciliation_days (report_date, status, last_run_id)
    VALUES ('2026-12-24', 'clean', NULL)`))()).rejects.toThrow()
  await expect((async () => db.execute(sql`
    INSERT INTO ops.reconciliation_days (report_date, status, last_run_id, trade_progress)
    VALUES ('2026-12-24', 'clean', ${runId}, '{"leftover":true}'::jsonb)`))()).rejects.toThrow()
}))

it.skipIf(!hasPostgres)('reports clean with zero alerts when Alipay, WeChat, grants and ledger settlements agree', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  await seedDefaultRules(db)
  const trades = new Map<string, TradeState>()

  // Paid Alipay membership, WeChat space add-on, Alipay credit top-up.
  for (const [product, provider] of [['studio', 'alipay'], ['space', 'wechat'], ['credits', 'alipay']] as const) {
    const { trade } = await buy(setup, db, product, provider)
    const receipt = `${provider}-${product}`
    expect((await deliver(setup, provider, callback(provider, { ...trade, receipt, event: 'evt-' + receipt }))).status).toBe(200)
    trades.set(trade.tradeNo, {
      state: 'paid',
      providerTradeId: receipt,
      paidAmountMinor: BigInt(trade.amount),
      currency: 'CNY',
      providerState: 'SUCCESS',
    })
  }

  // Cancelled unscanned Alipay order and expired closed WeChat order.
  const cancelled = await buy(setup, db, 'pro', 'alipay', setup.otherId)
  await setup.orders.cancel(setup.otherId, uuidv7(), cancelled.orderId)
  const expired = await buy(setup, db, 'credits', 'wechat', setup.otherId)
  await db.execute(sql`
    UPDATE payments.payments
    SET expires_at = clock_timestamp() - interval '35 seconds', next_check_at = clock_timestamp()
    WHERE id = ${expired.paymentId}`)
  setup.provider.wechatAnswer = call => call.method === 'POST'
    ? { status: 204 }
    : { status: 404, json: { code: 'ORDER_NOT_EXIST', message: 'Missing order' } }
  const { alerts, channel, reconciliation } = createHarness(db, setup, { trades })
  const checks = new PaymentChecks(db, setup.payments, { maxAttempts: 3, alert: alerts.payment })
  await checks.advance()
  trades.set(cancelled.trade.tradeNo, { state: 'waiting', exists: false })
  trades.set(expired.trade.tradeNo, { state: 'closed', providerState: 'CLOSED' })

  // Settle one hold and release another on the funded account.
  const reserves = new BillingReserves({ entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent })
  const settlements = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 600_000 })
  const settledHold = await db.transaction(tx =>
    reserves.reserve(tx, setup.accountId, { kind: 'media', id: uuidv7() }, 1n, image, { images: 12n }))
  await db.transaction(tx => settlements.settle(tx, settledHold.holdId, { images: 9n }, 'provider-media-1'))
  const releasedHold = await db.transaction(tx =>
    reserves.reserve(tx, setup.accountId, { kind: 'media', id: uuidv7() }, 1n, image, { images: 5n }))
  await db.transaction(tx => settlements.release(tx, releasedHold.holdId, 'cancelled_unbilled'))

  const { reportDate, reconcileAt } = await deterministicWindow(db)
  const report = await reconciliation.reconcile(reportDate, reconcileAt)
  expect(report.findings).toEqual([])
  expect(report.summary).toMatchObject({
    payments_checked: 5,
    orders_checked: 5,
    payment_discrepancies: 0,
    grant_discrepancies: 0,
    ledger_discrepancies: 0,
  })
  expect(channel.sent).toEqual([])
}))

it.skipIf(!hasPostgres)('delivers #746 payment check and callback mismatch alerts to the configured fake channel', () => withDatabase(async db => {
  const channel = new FakeAlertChannel()
  const alerts = createOperatorAlerts(channel)
  const setup = await setupOrders(db, { alert: alerts.payment })
  const checks = new PaymentChecks(db, setup.payments, { maxAttempts: 2, alert: alerts.payment })

  // 1. Provider unreachable hits maxAttempts (2) in PaymentChecks -> delivers to fake channel.
  const stuck = await buy(setup, db, 'credits')
  setup.provider.answer = unreachable
  for (let pass = 0; pass < 2; pass++) {
    await db.execute(sql`UPDATE payments.payments SET next_check_at = clock_timestamp() WHERE id = ${stuck.paymentId}`)
    await checks.advance()
  }

  // 2. Closed payment receives a late paid callback -> PaymentSettlement delivers mismatch alert to fake channel.
  setup.provider.answer = accepts
  const closed = await buy(setup, db, 'studio')
  await setup.orders.cancel(setup.accountId, uuidv7(), closed.orderId)
  await checks.advance()
  expect((await deliver(setup, 'alipay', callback('alipay', closed.trade))).status).toBe(500)

  const deduplicated = channel.deduplicated()
  expect(deduplicated.get('payment:' + stuck.paymentId)).toMatchObject({
    kind: 'payment',
    payment_id: stuck.paymentId,
    code: 'HUA_PAYMENT_UNAVAILABLE',
  })
  expect(deduplicated.get('payment:' + closed.paymentId)).toMatchObject({
    kind: 'payment',
    payment_id: closed.paymentId,
    code: 'HUA_PAYMENT_MISMATCH',
  })
}))

it.skipIf(!hasPostgres)('locates injected payment discrepancies by trade_no without altering orders or balances', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const trades = new Map<string, TradeState>()
  const { channel, alerts, reconciliation } = createHarness(db, setup, { trades })
  const checks = new PaymentChecks(db, setup.payments, { maxAttempts: 3, alert: alerts.payment })

  // 1. Provider collected payment, but local payment stayed pending (lost notification, worker did not settle).
  const unsettled = await buy(setup, db, 'credits', 'alipay')
  trades.set(unsettled.trade.tradeNo, {
    state: 'paid',
    providerTradeId: 'ali-unsettled',
    paidAmountMinor: BigInt(unsettled.trade.amount),
    currency: 'CNY',
    providerState: 'TRADE_SUCCESS',
  })

  // 2. Local payment closed, yet provider reports paid + mismatch event recorded.
  const closedButPaid = await buy(setup, db, 'space', 'wechat')
  setup.provider.wechatAnswer = call => call.method === 'POST'
    ? { status: 204 }
    : { status: 404, json: { code: 'ORDER_NOT_EXIST', message: 'Missing' } }
  await setup.orders.cancel(setup.accountId, uuidv7(), closedButPaid.orderId)
  await checks.advance()
  setup.provider.wechatAnswer = wechatAccepts
  expect((await deliver(setup, 'wechat', callback('wechat', closedButPaid.trade))).status).toBe(500)
  trades.set(closedButPaid.trade.tradeNo, {
    state: 'paid',
    providerTradeId: 'wx-late-paid',
    paidAmountMinor: BigInt(closedButPaid.trade.amount),
    currency: 'CNY',
    providerState: 'SUCCESS',
  })

  // 3. Local payment succeeded, but provider reports a different paid amount AND local order was tampered back to pending.
  const wrongAmount = await buy(setup, db, 'studio', 'alipay')
  expect((await deliver(setup, 'alipay', callback('alipay', { ...wrongAmount.trade, receipt: 'ali-paid-1' }))).status).toBe(200)
  await db.execute(sql`UPDATE growth.membership_orders SET status = 'pending' WHERE id = ${wrongAmount.orderId}`)
  trades.set(wrongAmount.trade.tradeNo, {
    state: 'paid',
    providerTradeId: 'ali-paid-1',
    paidAmountMinor: 1n,
    currency: 'CNY',
    providerState: 'TRADE_SUCCESS',
  })

  // 4. Local payment succeeded, but provider has no paid trade.
  const phantomPaid = await buy(setup, db, 'space', 'alipay', setup.otherId)
  expect((await deliver(setup, 'alipay', callback('alipay', { ...phantomPaid.trade, receipt: 'ali-phantom', event: 'evt-phantom' }))).status).toBe(200)
  trades.set(phantomPaid.trade.tradeNo, { state: 'waiting', exists: false })

  // 5. Order inserted directly without any payment row.
  const orphanOrderId = uuidv7()
  await db.execute(sql`
    INSERT INTO billing.billing_top_ups
      (id, account_id, product_id, snapshot, amount_minor, status, idempotency_key, request_digest, expires_at)
    VALUES (${orphanOrderId}, ${setup.otherId}, 'credits', ${JSON.stringify({
      kind: 'credit_top_up', product_id: 'credits', version: '1', price_minor: '100',
      currency: 'CNY', method_ids: ['alipay'], credits: '50',
    })}::jsonb, 100, 'pending', ${orphanOrderId}, 'digest', now() + interval '10 minutes')`)

  const [balanceBefore] = await db.execute<{ balance: string }>(sql`
    SELECT balance::text FROM billing.credit_balances WHERE account_id = ${setup.accountId}`)

  const { reportDate, reconcileAt } = await deterministicWindow(db)
  const report = await reconciliation.reconcile(reportDate, reconcileAt)
  expect(report.summary.payment_discrepancies).toBeGreaterThanOrEqual(6)
  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({
      category: 'payment', code: 'provider_paid_unsettled',
      trade_no: unsettled.trade.tradeNo, payment_id: unsettled.paymentId, order_id: unsettled.orderId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'provider_paid_mismatch',
      trade_no: closedButPaid.trade.tradeNo, payment_id: closedButPaid.paymentId, order_id: closedButPaid.orderId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'payment_event_mismatch',
      trade_no: closedButPaid.trade.tradeNo, payment_id: closedButPaid.paymentId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'provider_amount_mismatch',
      trade_no: wrongAmount.trade.tradeNo, payment_id: wrongAmount.paymentId, order_id: wrongAmount.orderId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'payment_order_mismatch',
      trade_no: wrongAmount.trade.tradeNo, payment_id: wrongAmount.paymentId, order_id: wrongAmount.orderId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'provider_state_mismatch',
      trade_no: phantomPaid.trade.tradeNo, payment_id: phantomPaid.paymentId, order_id: phantomPaid.orderId,
    }),
    expect.objectContaining({
      category: 'payment', code: 'missing_payment',
      order_id: orphanOrderId, account_id: setup.otherId,
    }),
  ]))

  expect(channel.sent).toContainEqual(expect.objectContaining({
    kind: 'reconciliation',
    run_id: report.runId,
    code: 'HUA_RECONCILIATION_MISMATCH',
  }))

  // Audit never alters orders, payments or balances.
  expect((await payment(db, unsettled.orderId)).status).toBe('pending')
  const [balanceAfter] = await db.execute<{ balance: string }>(sql`
    SELECT balance::text FROM billing.credit_balances WHERE account_id = ${setup.accountId}`)
  expect(balanceAfter).toEqual(balanceBefore)
}))

it.skipIf(!hasPostgres)('locates injected grant discrepancies across membership, add-on, top-up and annual months', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const trades = new Map<string, TradeState>()
  const settlePaid = async (bought: { trade: Trade }, provider: 'alipay' | 'wechat', receipt: string) => {
    expect((await deliver(setup, provider, callback(provider, { ...bought.trade, receipt, event: 'evt-' + receipt }))).status).toBe(200)
    trades.set(bought.trade.tradeNo, {
      state: 'paid',
      providerTradeId: receipt,
      paidAmountMinor: BigInt(bought.trade.amount),
      currency: 'CNY',
      providerState: 'SUCCESS',
    })
  }

  // 1. Paid membership order whose period row disappeared and grant_status is failed.
  const membership = await buy(setup, db, 'studio', 'alipay')
  await settlePaid(membership, 'alipay', 'grant-mem-1')
  await db.execute(sql`DELETE FROM growth.membership_periods WHERE order_id = ${membership.orderId}`)
  await db.execute(sql`UPDATE growth.membership_orders SET grant_status = 'failed' WHERE id = ${membership.orderId}`)

  // 2. Paid space add-on order whose account_addons row disappeared.
  const addon = await buy(setup, db, 'space', 'wechat')
  await settlePaid(addon, 'wechat', 'grant-space-1')
  await db.execute(sql`DELETE FROM growth.account_addons WHERE order_id = ${addon.orderId}`)

  // 3. Paid top-up order without any grant ledger transaction.
  const missingTopUpId = uuidv7()
  const topUpSnapshot = {
    kind: 'credit_top_up' as const, product_id: 'credits', version: '1', price_minor: '500',
    currency: 'CNY' as const, method_ids: ['alipay' as const], credits: '250',
  }
  const missingTopUpPaymentId = uuidv7()
  const missingTopUpTradeNo = 'T20261225TOPUP1'
  await db.execute(sql`
    INSERT INTO billing.billing_top_ups
      (id, account_id, product_id, snapshot, amount_minor, status, grant_status, idempotency_key, request_digest, expires_at)
    VALUES (${missingTopUpId}, ${setup.otherId}, 'credits', ${JSON.stringify(topUpSnapshot)}::jsonb,
            500, 'paid', 'pending', ${missingTopUpId}, 'digest', now() + interval '10 minutes')`)
  const [method] = await db.execute<{ id: string }>(sql`
    SELECT id FROM payments.payment_methods WHERE provider = 'alipay' AND enabled`)
  await db.execute(sql`
    INSERT INTO payments.payments
      (id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor, currency, description,
       status, provider_trade_id, paid_amount_minor, paid_at, expires_at)
    VALUES (${missingTopUpPaymentId}, ${missingTopUpTradeNo}, ${setup.otherId}, 'credit_top_up', ${missingTopUpId},
            ${method!.id}, 'alipay', 500, 'CNY', 'TopUp', 'succeeded', 'ali-topup-missing', 500, now(), now())`)
  trades.set(missingTopUpTradeNo, {
    state: 'paid', providerTradeId: 'ali-topup-missing', paidAmountMinor: 500n, currency: 'CNY', providerState: 'TRADE_SUCCESS',
  })

  // 4. Annual membership period started 45 days ago with month 1 granted but due month 2 missing.
  const annualAccount = await createAccount(db)
  const annualProduct = await db.transaction(async tx => {
    const { version } = await putProduct(tx, 'annual-pro', {
      expected_version: '0',
      enabled: true,
      product: {
        kind: 'membership', tier: 'pro', period_months: 12, features: ['video'], price_minor: '12000',
        currency: 'CNY', method_ids: ['alipay'],
        quotas: { monthly_credits: '300', concurrency: 3, space_quota_bytes: '0' },
      },
    })
    return productForOrder(tx, 'annual-pro', version)
  })
  if (annualProduct.kind !== 'membership') throw new Error('Expected membership plan')
  const startedAt = new Date(Date.now() - 45 * 86_400_000)
  const { periodId } = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId: annualAccount,
    product: annualProduct,
    source: { kind: 'gift', sourceId: uuidv7() },
    now: startedAt,
  }))
  const grants = new BillingGrants({ dueMembership: async () => annualProduct, enqueueEvent })
  await db.transaction(tx => grants.grant(tx, annualAccount, { kind: 'monthly', periodId, month: 1 }))

  // 5. Orphan top-up grant transaction with explicit sub-millisecond occurred_at (+100us) before fixed reconcileAt.
  const { reportDate, postedMicrosIso, reconcileAt } = await deterministicWindow(db)
  const orphanOrderRef = uuidv7()
  const orphanTxId = uuidv7()
  await db.execute(sql`
    UPDATE billing.credit_balances SET balance = balance + 40 WHERE account_id = ${annualAccount}`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after, occurred_at)
    VALUES (${orphanTxId}, ${annualAccount}, 'grant', 'top_up', ${orphanOrderRef}, 0, 40, 340,
            ${postedMicrosIso}::timestamptz)`)

  const { channel, reconciliation } = createHarness(db, setup, { trades })
  const report = await reconciliation.reconcile(reportDate, reconcileAt)

  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({
      category: 'grant', code: 'order_grant_status_mismatch',
      trade_no: membership.trade.tradeNo, order_id: membership.orderId, account_id: setup.accountId,
    }),
    expect.objectContaining({
      category: 'grant', code: 'order_grant_missing',
      trade_no: membership.trade.tradeNo, order_id: membership.orderId, account_id: setup.accountId,
    }),
    expect.objectContaining({
      category: 'grant', code: 'order_grant_missing',
      trade_no: addon.trade.tradeNo, order_id: addon.orderId, account_id: setup.accountId,
    }),
    expect.objectContaining({
      category: 'grant', code: 'order_grant_missing',
      trade_no: missingTopUpTradeNo, order_id: missingTopUpId, account_id: setup.otherId,
    }),
    expect.objectContaining({
      category: 'grant', code: 'monthly_grant_missing',
      account_id: annualAccount, period_id: periodId, month_index: 2, expected: '300',
    }),
    expect.objectContaining({
      category: 'grant', code: 'orphan_grant',
      account_id: annualAccount, order_id: orphanOrderRef, transaction_id: orphanTxId,
    }),
  ]))
  expect(channel.sent).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('locates injected ledger balance, hold and quota usage discrepancies without overwriting balances', () => withDatabase(async db => {
  await upgrade(db)
  await seedDefaultRules(db)
  const [tamperedAccount, overdrawnAccount, holdMismatchAccount] = [
    await createAccount(db), await createAccount(db), await createAccount(db),
  ]

  const reserves = new BillingReserves({ entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent })
  const settlements = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 600_000 })

  // Fund all three accounts legitimately first.
  for (const account of [tamperedAccount, overdrawnAccount, holdMismatchAccount]) {
    await db.execute(sql`INSERT INTO billing.credit_balances (account_id, balance, version) VALUES (${account}, 100, 1)`)
    const orderId = uuidv7()
    const snapshot = {
      kind: 'credit_top_up', product_id: 'pack', version: '1', price_minor: '100',
      currency: 'CNY', method_ids: ['alipay'], credits: '100',
    }
    await db.execute(sql`
      INSERT INTO billing.billing_top_ups
        (id, account_id, product_id, snapshot, amount_minor, status, grant_status, idempotency_key, request_digest, expires_at)
      VALUES (${orderId}, ${account}, 'pack', ${JSON.stringify(snapshot)}::jsonb, 100, 'paid', 'granted', ${orderId}, 'digest', now())`)
    await db.execute(sql`
      INSERT INTO billing.billing_transactions
        (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after)
      VALUES (${uuidv7()}, ${account}, 'grant', 'top_up', ${orderId}, 0, 100, 100)`)
  }

  // 1. Tamper credit_balances.balance directly (100 -> 999) without a matching ledger entry.
  await db.execute(sql`UPDATE billing.credit_balances SET balance = 999 WHERE account_id = ${tamperedAccount}`)

  // 2. Reserve 80, then tamper balance to 30 (and match delta with an extra settle) so open held (80) > balance (30) + orphan settle.
  const openHold = await db.transaction(tx =>
    reserves.reserve(tx, overdrawnAccount, { kind: 'media', id: uuidv7() }, 1n, image, { images: 80n }))
  expect(openHold.H).toBe(80n)
  const orphanCallId = uuidv7()
  const orphanSettleTxId = uuidv7()
  await db.execute(sql`UPDATE billing.credit_balances SET balance = 30 WHERE account_id = ${overdrawnAccount}`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after)
    VALUES (${orphanSettleTxId}, ${overdrawnAccount}, 'settle', 'media', ${orphanCallId}, 0, -70, 30)`)

  // 3. One hold marked settled without any settle transaction, plus one legitimate settlement with tampered quota usage.
  const unbilledSettled = await db.transaction(tx =>
    reserves.reserve(tx, holdMismatchAccount, { kind: 'media', id: uuidv7() }, 1n, image, { images: 10n }))
  await db.execute(sql`
    UPDATE billing.billing_holds
    SET status = 'settled', closed_at = now(), outcome = '{"usage":{"images":"10"},"provider_ref":"broken"}'::jsonb
    WHERE id = ${unbilledSettled.holdId}`)

  const validHold = await db.transaction(tx =>
    reserves.reserve(tx, holdMismatchAccount, { kind: 'media', id: uuidv7() }, 1n, image, { images: 15n }))
  await db.transaction(tx => settlements.settle(tx, validHold.holdId, { images: 12n }, 'receipt-ok'))
  await db.execute(sql`UPDATE billing.account_quota_usage SET credits = 99 WHERE account_id = ${holdMismatchAccount}`)

  const { channel, reconciliation } = createHarness(db)
  const { reportDate, reconcileAt } = await deterministicWindow(db)
  const report = await reconciliation.reconcile(reportDate, reconcileAt)

  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({
      category: 'ledger', code: 'balance_mismatch',
      account_id: tamperedAccount, expected: '100', actual: '999',
    }),
    expect.objectContaining({
      category: 'ledger', code: 'hold_exceeds_balance',
      account_id: overdrawnAccount, expected: '30', actual: '80',
    }),
    expect.objectContaining({
      category: 'ledger', code: 'hold_settlement_mismatch',
      account_id: overdrawnAccount, transaction_id: orphanSettleTxId, call_id: orphanCallId,
    }),
    expect.objectContaining({
      category: 'ledger', code: 'hold_settlement_mismatch',
      account_id: holdMismatchAccount, hold_id: unbilledSettled.holdId, actual: 'missing',
    }),
    expect.objectContaining({
      category: 'ledger', code: 'quota_usage_mismatch',
      account_id: holdMismatchAccount, expected: '12', actual: '99',
    }),
  ]))
  expect(channel.sent).toHaveLength(1)

  // Balances are strictly read-only during reconciliation.
  const [tamperedAfter] = await db.execute<{ balance: string }>(sql`
    SELECT balance::text FROM billing.credit_balances WHERE account_id = ${tamperedAccount}`)
  expect(tamperedAfter?.balance).toBe('999')
}))

it.skipIf(!hasPostgres)('catches up missed days across concurrent workers, retries failed alerts, and alerts on repeated provider failure', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { paymentId, trade } = await buy(setup, db, 'credits', 'alipay')
  await db.execute(sql`
    UPDATE payments.payments
    SET created_at = '2026-12-22T10:00:00.000Z', updated_at = '2026-12-22T10:00:00.000Z',
        expires_at = '2026-12-22T10:15:00.000Z'
    WHERE id = ${paymentId}`)
  await db.execute(sql`
    UPDATE billing.billing_top_ups
    SET created_at = '2026-12-22T10:00:00.000Z', expires_at = '2026-12-22T10:15:00.000Z'
    WHERE id = (SELECT subject_id FROM payments.payments WHERE id = ${paymentId})`)

  let providerFails = true
  const trades = new Map<string, () => Promise<TradeState>>([
    [trade.tradeNo, async () => {
      if (providerFails) throw new PaymentGatewayError('ALIPAY_NETWORK_ERROR', true)
      return {
        state: 'paid',
        providerTradeId: 'ali-catchup',
        paidAmountMinor: BigInt(trade.amount),
        currency: 'CNY',
        providerState: 'TRADE_SUCCESS',
      }
    }],
  ])

  const first = createHarness(db, setup, { maxAttempts: 2, trades })
  const second = createHarness(db, setup, { maxAttempts: 2, trades })

  // 1. Drain 2026-12-25T00:25:00Z: 2026-12-22 fails attempt 1 and backs off, without holding back 12-23 and 12-24.
  while (await first.reconciliation.advance(new Date('2026-12-25T00:25:00.000Z')) > 0) {
    // Drain all due days at t=0.
  }
  expect(first.channel.sent).toEqual([])

  // 2. Attempt 2 on 2026-12-22 after 15s backoff hits maxAttempts (2) -> emits reconciliation_failed.
  await first.reconciliation.advance(new Date('2026-12-25T00:25:20.000Z'))
  expect(first.channel.sent).toEqual([
    expect.objectContaining({
      kind: 'reconciliation_failed',
      dedupe_key: 'reconciliation_failed:2026-12-22',
      report_date: '2026-12-22',
      code: 'ALIPAY_NETWORK_ERROR',
      attempts: 2,
    }),
  ])

  // 3. Provider recovers, but the discrepancy alert fails on its first delivery -> stays alert_pending with 1 audit run.
  providerFails = false
  first.channel.failNext(1)
  await first.reconciliation.advance(new Date('2026-12-25T00:26:00.000Z'))
  const [pendingDay] = await db.execute<{ status: string; last_run_id: string }>(sql`
    SELECT status, last_run_id FROM ops.reconciliation_days WHERE report_date = '2026-12-22'`)
  expect(pendingDay?.status).toBe('alert_pending')

  // 4. Next day (2026-12-26T00:35:00Z): concurrent workers retry the pending alert for 12-22 and reconcile 12-25 once each.
  const t0 = Date.parse('2026-12-26T00:35:00.000Z')
  for (let step = 0; step < 4; step++) {
    const now = new Date(t0 + step * 1000)
    await Promise.all([first.reconciliation.advance(now), second.reconciliation.advance(now)])
  }

  const days = await db.execute<{ report_date: string; status: string }>(sql`
    SELECT to_char(report_date, 'YYYY-MM-DD') AS report_date, status
    FROM ops.reconciliation_days ORDER BY report_date`)
  expect([...days]).toEqual([
    { report_date: '2026-12-22', status: 'discrepancy' },
    { report_date: '2026-12-23', status: 'clean' },
    { report_date: '2026-12-24', status: 'clean' },
    { report_date: '2026-12-25', status: 'clean' },
  ])

  const runsFor22 = await db.execute(sql`SELECT id FROM ops.reconciliation_runs WHERE report_date = '2026-12-22'`)
  expect(runsFor22).toHaveLength(1)

  const deliveredAlerts = [...first.channel.sent, ...second.channel.sent].filter(a => a.kind === 'reconciliation')
  expect(deliveredAlerts).toEqual([
    expect.objectContaining({
      kind: 'reconciliation',
      dedupe_key: 'reconciliation:' + pendingDay!.last_run_id,
      run_id: pendingDay!.last_run_id,
      report_date: '2026-12-22',
    }),
  ])
}))

it.skipIf(!hasPostgres)('locates multi-account over-grants across top-up orders and monthly membership grants', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const trades = new Map<string, TradeState>()

  // 1. Another account gets credited with the same top-up order first (and syncs its balance),
  //    then the rightful buyer pays and settles normally.
  const wrongTopUpAccount = await createAccount(db)
  const sharedTopUp = await buy(setup, db, 'credits', 'alipay', setup.accountId)
  const [topUpOrder] = await db.execute<{ credits: string }>(sql`
    SELECT snapshot->>'credits' AS credits FROM billing.billing_top_ups WHERE id = ${sharedTopUp.orderId}`)
  const topUpCredits = BigInt(topUpOrder!.credits)
  const wrongTopUpTxId = uuidv7()
  await db.execute(sql`
    INSERT INTO billing.credit_balances (account_id, balance, version)
    VALUES (${wrongTopUpAccount}, ${String(topUpCredits)}, 1)`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after, occurred_at)
    VALUES (${wrongTopUpTxId}, ${wrongTopUpAccount}, 'grant', 'top_up', ${sharedTopUp.orderId}, 0,
            ${String(topUpCredits)}, ${String(topUpCredits)}, clock_timestamp())`)

  expect((await deliver(setup, 'alipay', callback('alipay', {
    ...sharedTopUp.trade,
    receipt: 'ali-shared-topup',
    event: 'evt-shared-topup',
  }))).status).toBe(200)
  trades.set(sharedTopUp.trade.tradeNo, {
    state: 'paid',
    providerTradeId: 'ali-shared-topup',
    paidAmountMinor: BigInt(sharedTopUp.trade.amount),
    currency: 'CNY',
    providerState: 'TRADE_SUCCESS',
  })

  // 2. Same monthly grant (periodId, month 1) credited both to the member account and to another account.
  const memberAccount = await createAccount(db)
  const wrongMonthlyAccount = await createAccount(db)
  const monthlyProduct = await db.transaction(async tx => productForOrder(tx, 'studio', '1'))
  if (monthlyProduct.kind !== 'membership') throw new Error('Expected membership plan')
  const { reportDate, postedMicrosIso, reconcileAt } = await deterministicWindow(db)
  const { periodId } = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId: memberAccount,
    product: monthlyProduct,
    source: { kind: 'gift', sourceId: uuidv7() },
    now: new Date(reconcileAt.getTime() - 1_000),
  }))
  const grants = new BillingGrants({ dueMembership: async () => monthlyProduct, enqueueEvent })
  await db.transaction(tx => grants.grant(tx, memberAccount, { kind: 'monthly', periodId, month: 1 }))

  const monthlyCredits = monthlyProduct.quotas.monthly_credits
  const wrongMonthlyTxId = uuidv7()
  await db.execute(sql`
    INSERT INTO billing.credit_balances (account_id, balance, version)
    VALUES (${wrongMonthlyAccount}, ${monthlyCredits}, 1)`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after, occurred_at)
    VALUES (${wrongMonthlyTxId}, ${wrongMonthlyAccount}, 'grant', 'monthly', ${periodId}, 1,
            ${monthlyCredits}, ${monthlyCredits}, ${postedMicrosIso}::timestamptz)`)

  const { channel, reconciliation } = createHarness(db, setup, { trades })
  const report = await reconciliation.reconcile(reportDate, reconcileAt)

  expect(report.summary).toMatchObject({
    orders_checked: 1,
    payments_checked: 1,
    payment_discrepancies: 0,
    ledger_discrepancies: 0,
    grant_discrepancies: 2,
  })
  expect(report.findings).toEqual([
    {
      category: 'grant',
      code: 'grant_account_mismatch',
      trade_no: sharedTopUp.trade.tradeNo,
      payment_id: sharedTopUp.paymentId,
      order_id: sharedTopUp.orderId,
      account_id: wrongTopUpAccount,
      transaction_id: wrongTopUpTxId,
      expected: setup.accountId,
      actual: wrongTopUpAccount,
    },
    {
      category: 'grant',
      code: 'grant_account_mismatch',
      account_id: wrongMonthlyAccount,
      period_id: periodId,
      transaction_id: wrongMonthlyTxId,
      month_index: 1,
      expected: memberAccount,
      actual: wrongMonthlyAccount,
    },
  ])
  expect(channel.sent).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('backfills historical dates without misreporting subsequent monthly grants while catching premature grants', () => withDatabase(async db => {
  await upgrade(db)
  const accountId = await createAccount(db)
  const annualProduct = await db.transaction(async tx => {
    const { version } = await putProduct(tx, 'annual-studio', {
      expected_version: '0',
      enabled: true,
      product: {
        kind: 'membership', tier: 'studio', period_months: 12, features: ['video'], price_minor: '12000',
        currency: 'CNY', method_ids: ['alipay'],
        quotas: { monthly_credits: '300', concurrency: 3, space_quota_bytes: '0' },
      },
    })
    return productForOrder(tx, 'annual-studio', version)
  })
  if (annualProduct.kind !== 'membership') throw new Error('Expected membership plan')

  const { reconcileAt: initialNow } = await deterministicWindow(db)
  const startedAt = new Date(initialNow.getTime() - 45 * 86_400_000)
  const thirtyDaysAgoAt = new Date(initialNow.getTime() - 30 * 86_400_000)
  const thirtyDaysAgoDate = thirtyDaysAgoAt.toISOString().slice(0, 10)

  const { periodId } = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: annualProduct,
    source: { kind: 'gift', sourceId: uuidv7() },
    now: startedAt,
  }))

  const { alerts, channel, reconciliation } = createHarness(db)
  const growth = new GrowthSchedule(db, { maxAttempts: 3, alert: alerts.growth })
  // Let GrowthSchedule post both due months (month 1 at -45d and month 2 at ~-15d).
  while (await growth.advance(initialNow) > 0) {
    // Drain due monthly grants and entitlement announcements.
  }

  const postGrowthWindow = await deterministicWindow(db)
  const todayReport = await reconciliation.reconcile(postGrowthWindow.reportDate, postGrowthWindow.reconcileAt)
  expect(todayReport.findings).toEqual([])

  // Backfilling 30 days ago (between month 1 and month 2) must not misreport month 2 as unexpected.
  const historicalClean = await reconciliation.reconcile(thirtyDaysAgoDate, postGrowthWindow.reconcileAt)
  expect(historicalClean.findings).toEqual([])
  expect(channel.sent).toEqual([])

  // Injecting a genuinely premature month 3 transaction posted 30 days ago IS caught on both reports.
  const prematureTxId = uuidv7()
  await db.execute(sql`
    UPDATE billing.credit_balances SET balance = balance + 300 WHERE account_id = ${accountId}`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after, occurred_at)
    VALUES (${prematureTxId}, ${accountId}, 'grant', 'monthly', ${periodId}, 3, 300, 900,
            ${thirtyDaysAgoAt.toISOString()}::timestamptz)`)

  const historicalPremature = await reconciliation.reconcile(thirtyDaysAgoDate, postGrowthWindow.reconcileAt)
  expect(historicalPremature.findings).toEqual([
    {
      category: 'grant',
      code: 'monthly_grant_unexpected',
      account_id: accountId,
      period_id: periodId,
      transaction_id: prematureTxId,
      month_index: 3,
      expected: 'not_due',
      actual: '300',
    },
  ])
}))

function manualLeaseClock() {
  let elapsed = 0
  let pending: { due: number; renew: () => Promise<void> } | undefined
  return {
    now: () => elapsed,
    schedule(delayMs: number, renew: () => Promise<void>) {
      pending = { due: elapsed + delayMs, renew }
      return () => { pending = undefined }
    },
    async advance(ms: number) {
      const end = elapsed + ms
      while (pending && pending.due <= end) {
        const { due, renew } = pending
        pending = undefined
        elapsed = due
        await renew()
      }
      elapsed = end
    },
    stall(ms: number) {
      elapsed += ms
    },
  }
}

it.skipIf(!hasPostgres)('abandons an expired claim at commit and records exactly one audit on the next poll', () => withDatabase(async db => {
  await upgrade(db)
  const clock = manualLeaseClock()
  const start = Date.parse('2026-12-25T00:30:00.000Z')
  const stalled = createHarness(db, undefined, {
    leaseMs: 60,
    leaseClock: {
      ...clock,
      schedule(delayMs, renew) {
        const cancel = clock.schedule(delayMs, renew)
        // The worker stalls after claiming the day, before its first heartbeat.
        clock.stall(100)
        return cancel
      },
    },
  })
  const runs = () => db.execute(sql`
    SELECT id FROM ops.reconciliation_runs WHERE report_date = '2026-12-24'`)
  expect(await stalled.reconciliation.advance(new Date(start))).toBe(1)
  expect(await runs()).toHaveLength(0)
  const next = createHarness(db, undefined, { leaseMs: 60, leaseClock: clock })
  expect(await next.reconciliation.advance(new Date(start + 100))).toBe(1)
  expect(await runs()).toHaveLength(1)
  expect(await next.reconciliation.advance(new Date(start + 200))).toBe(0)
  expect(await runs()).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('queries only report-day trades, renews leases and checkpoints progress so slow dual-instance runs persist one audit', () => withDatabase(async db => {
  const setup = await setupOrders(db)

  // 1. Seed historical settled membership and top-up orders on 2026-12-10; their old payments are grant locators only.
  const oldMembership = await buy(setup, db, 'studio', 'alipay')
  expect((await deliver(setup, 'alipay', callback('alipay', {
    ...oldMembership.trade, receipt: 'ali-old-mem', event: 'evt-old-mem',
  }))).status).toBe(200)
  const oldTopUp = await buy(setup, db, 'credits', 'wechat')
  expect((await deliver(setup, 'wechat', callback('wechat', {
    ...oldTopUp.trade, receipt: 'wx-old-topup', event: 'evt-old-topup',
  }))).status).toBe(200)

  const oldIso = '2026-12-10T09:00:00.000Z'
  await db.execute(sql`
    UPDATE payments.payments
    SET created_at = ${oldIso}, updated_at = ${oldIso}, paid_at = ${oldIso}, expires_at = '2026-12-10T09:15:00.000Z'
    WHERE id IN (${oldMembership.paymentId}, ${oldTopUp.paymentId})`)
  await db.execute(sql`
    UPDATE growth.membership_orders SET created_at = ${oldIso}, expires_at = '2026-12-10T09:15:00.000Z'
    WHERE id = ${oldMembership.orderId}`)
  await db.execute(sql`
    UPDATE growth.membership_periods SET starts_at = ${oldIso}, ends_at = '2027-01-10T09:00:00.000Z'
    WHERE order_id = ${oldMembership.orderId}`)
  await db.execute(sql`
    UPDATE billing.billing_top_ups SET created_at = ${oldIso}, expires_at = '2026-12-10T09:15:00.000Z'
    WHERE id = ${oldTopUp.orderId}`)
  // Mark 2026-12-10..2026-12-22 already reconciled so the scheduler targets 2026-12-23 and 2026-12-24.
  for (let day = 10; day <= 22; day++) {
    const date = `2026-12-${String(day).padStart(2, '0')}`
    const runId = uuidv7()
    await db.execute(sql`
      INSERT INTO ops.reconciliation_runs (id, report_date, source, checked_at, summary, findings)
      VALUES (${runId}, ${date}::date, 'scheduler', ${date + 'T23:59:00.000Z'}::timestamptz, '{}'::jsonb, '[]'::jsonb)`)
    await db.execute(sql`
      INSERT INTO ops.reconciliation_days (report_date, status, last_run_id, retry_at)
      VALUES (${date}::date, 'clean', ${runId}, ${date + 'T23:59:00.000Z'}::timestamptz)`)
  }

  // 2. Seed 3 trades on 2026-12-23 (with controllable preemption gates; 1 unsettled paid discrepancy)
  //    and 2 trades on 2026-12-24 (with simulated queryTrade exceeding a 60ms lease).
  const day23Trades: Awaited<ReturnType<typeof buy>>[] = []
  for (let i = 0; i < 3; i++) {
    const bought = await buy(setup, db, 'credits', 'alipay', setup.otherId)
    if (i < 2) {
      expect((await deliver(setup, 'alipay', callback('alipay', {
        ...bought.trade, receipt: `ali-23-${i}`, event: `evt-23-${i}`,
      }))).status).toBe(200)
    }
    const ts = `2026-12-23T10:0${i}:00.000Z`
    await db.execute(sql`
      UPDATE payments.payments
      SET created_at = ${ts}, updated_at = ${ts},
          paid_at = CASE WHEN status = 'succeeded' THEN ${ts}::timestamptz ELSE NULL END,
          expires_at = '2026-12-23T10:20:00.000Z'
      WHERE id = ${bought.paymentId}`)
    await db.execute(sql`
      UPDATE billing.billing_top_ups SET created_at = ${ts}, expires_at = '2026-12-23T10:20:00.000Z'
      WHERE id = ${bought.orderId}`)
    day23Trades.push(bought)
  }

  const day24Trades: Awaited<ReturnType<typeof buy>>[] = []
  for (let i = 0; i < 2; i++) {
    const bought = await buy(setup, db, 'credits', 'alipay', setup.accountId)
    expect((await deliver(setup, 'alipay', callback('alipay', {
      ...bought.trade, receipt: `ali-24-${i}`, event: `evt-24-${i}`,
    }))).status).toBe(200)
    const ts = `2026-12-24T11:0${i}:00.000Z`
    await db.execute(sql`
      UPDATE payments.payments
      SET created_at = ${ts}, updated_at = ${ts}, paid_at = ${ts}, expires_at = '2026-12-24T11:20:00.000Z'
      WHERE id = ${bought.paymentId}`)
    await db.execute(sql`
      UPDATE billing.billing_top_ups SET created_at = ${ts}, expires_at = '2026-12-24T11:20:00.000Z'
      WHERE id = ${bought.orderId}`)
    day24Trades.push(bought)
  }

  const queriedTradeNos: string[] = []
  const enteredS2Round1 = deferred()
  const clock = manualLeaseClock()
  const t24 = Date.parse('2026-12-25T00:30:00.000Z')
  const peer = createHarness(db, setup, { leaseMs: 60, leaseClock: manualLeaseClock() })
  const polls: number[] = []
  const releaseS2Round1 = deferred()
  const enteredS3Round2 = deferred()
  const releaseS3Round2 = deferred()
  const enteredS3Round3 = deferred()
  let s2Calls = 0
  let s3Calls = 0

  const trades = new Map<string, () => Promise<TradeState>>([
    [day23Trades[0]!.trade.tradeNo, async () => ({
      state: 'paid',
      providerTradeId: 'ali-23-0',
      paidAmountMinor: BigInt(day23Trades[0]!.trade.amount),
      currency: 'CNY',
      providerState: 'TRADE_SUCCESS',
    })],
    [day23Trades[1]!.trade.tradeNo, async () => {
      s2Calls += 1
      if (s2Calls === 1) {
        enteredS2Round1.resolve()
        await releaseS2Round1.promise
      }
      return {
        state: 'paid',
        providerTradeId: 'ali-23-1',
        paidAmountMinor: BigInt(day23Trades[1]!.trade.amount),
        currency: 'CNY',
        providerState: 'TRADE_SUCCESS',
      }
    }],
    [day23Trades[2]!.trade.tradeNo, async () => {
      s3Calls += 1
      if (s3Calls === 1) {
        enteredS3Round2.resolve()
        await releaseS3Round2.promise
      } else if (s3Calls === 2) {
        enteredS3Round3.resolve()
      }
      return {
        state: 'paid',
        providerTradeId: 'ali-23-unsettled',
        paidAmountMinor: BigInt(day23Trades[2]!.trade.amount),
        currency: 'CNY',
        providerState: 'TRADE_SUCCESS',
      }
    }],
    ...day24Trades.map((bought, index) => [bought.trade.tradeNo, async (): Promise<TradeState> => {
      // Exceeds the 60ms lease on each call so heartbeat + progress renewal is required.
      await clock.advance(90)
      polls.push(await peer.reconciliation.advance(new Date(t24 + clock.now())))
      return {
        state: 'paid',
        providerTradeId: `ali-24-${index}`,
        paidAmountMinor: BigInt(bought.trade.amount),
        currency: 'CNY',
        providerState: 'TRADE_SUCCESS',
      }
    }] as const),
  ])

  // Part A & C: Dual-instance 121-second preemption on 2026-12-23 converges using saved trade_progress
  // and alerts when prior lease timeouts reach maxAttempts (2).
  const onQueryTrade = (tradeNo: string) => { queriedTradeNos.push(tradeNo) }
  const workerA = createHarness(db, setup, { maxAttempts: 2, trades, onQueryTrade })
  const workerB = createHarness(db, setup, { maxAttempts: 2, trades, onQueryTrade })

  const t0 = Date.parse('2026-12-25T00:25:00.000Z')
  const round1 = workerA.reconciliation.advance(new Date(t0))
  await enteredS2Round1.promise

  // Simulate lease takeover 121 seconds later while workerA is mid-query on trade 2.
  const round2 = workerB.reconciliation.advance(new Date(t0 + 121_000))
  await enteredS3Round2.promise
  // workerA's delayed trade 2 finishes after takeover; workerA saves trade 2 and stops without querying trade 3.
  releaseS2Round1.resolve()
  await round1

  // Simulate second takeover at +242s (after 2 expired leases == maxAttempts): workerA alerts, skips trades 1 & 2,
  // queries only trade 3, and commits the single audit run.
  const round3 = workerA.reconciliation.advance(new Date(t0 + 242_000))
  await enteredS3Round3.promise
  releaseS3Round2.resolve()
  await Promise.all([round2, round3])

  // Historical grant payments from 2026-12-10 must never be queried.
  expect(queriedTradeNos).not.toContain(oldMembership.trade.tradeNo)
  expect(queriedTradeNos).not.toContain(oldTopUp.trade.tradeNo)
  // Trade 1 was saved in trade_progress during round 1 and never re-queried by round 2 or round 3.
  expect(queriedTradeNos.filter(no => no === day23Trades[0]!.trade.tradeNo)).toHaveLength(1)
  // Trade 2 was saved in trade_progress and skipped by round 3.
  expect(queriedTradeNos.filter(no => no === day23Trades[1]!.trade.tradeNo)).toHaveLength(2)

  expect(workerA.channel.sent).toContainEqual(expect.objectContaining({
    kind: 'reconciliation_failed',
    report_date: '2026-12-23',
    code: 'HUA_RECONCILIATION_LEASE_EXPIRED',
    attempts: 2,
  }))

  const runs23 = await db.execute<{ id: string }>(sql`
    SELECT id FROM ops.reconciliation_runs WHERE report_date = '2026-12-23'`)
  expect(runs23).toHaveLength(1)
  const [day23Row] = await db.execute<{ status: string; trade_progress: Record<string, unknown> }>(sql`
    SELECT status, trade_progress FROM ops.reconciliation_days WHERE report_date = '2026-12-23'`)
  expect(day23Row).toEqual({ status: 'discrepancy', trade_progress: {} })
  const alerts23 = [...workerA.channel.sent, ...workerB.channel.sent].filter(
    item => item.kind === 'reconciliation' && item.report_date === '2026-12-23',
  )
  expect(alerts23).toHaveLength(1)

  // Part B: the peer polls inside each query, after the previous checkpoint's lease expires.
  const fastLeaseA = createHarness(db, setup, { leaseMs: 60, leaseClock: clock, trades, onQueryTrade })
  const slowRun = fastLeaseA.reconciliation.advance(new Date(t24))
  await slowRun
  expect(polls).toEqual([0, 0])

  const runs24 = await db.execute<{ id: string }>(sql`
    SELECT id FROM ops.reconciliation_runs WHERE report_date = '2026-12-24'`)
  expect(runs24).toHaveLength(1)
  const [day24Row] = await db.execute<{ status: string; attempts: number; trade_progress: Record<string, unknown> }>(sql`
    SELECT status, attempts, trade_progress FROM ops.reconciliation_days WHERE report_date = '2026-12-24'`)
  expect(day24Row).toEqual({ status: 'clean', attempts: 1, trade_progress: {} })
}))

for (const provider of ['alipay', 'wechat'] as const) {
  it.skipIf(!hasPostgres)(`reconciles ${provider} payments cleanly after rotating channel keys`, () => withDatabase(async db => {
    await upgrade(db)
    const channels = startFakeChannels()
    try {
      const secrets = new SecretBox('1', new Map([['1', randomBytes(32)]]))
      const credentials = new Map<string, object>(Object.entries(credentialsFor(channels.keys)))
      const rewrite = (input: string, init: RequestInit) => {
        const parsed = new URL(input)
        return fetch(channels.url + parsed.pathname + parsed.search, init)
      }
      const methods = new PaymentMethods({
        gateways: {
          alipay: new AlipayGateway({ fetch: rewrite }),
          wechat: new WechatGateway({ fetch: rewrite }),
        },
        credentials,
        secrets,
        publicBaseUrl: 'https://cloud.example.test',
      })
      const putChannel = (expected_version: string, enabled = true) => db.transaction(tx =>
        methods.put(tx, provider, {
          provider, key_ref: provider + '-main', merchant_id: merchants[provider], expected_version, enabled,
        }))
      await putChannel('0')
      await db.transaction(tx => putProduct(tx, 'credits', {
        expected_version: '0',
        enabled: true,
        product: products.credits,
      }))

      const userId = uuidv7()
      const accountId = uuidv7()
      await db.insert(users).values({ id: userId, email: userId + '@example.test', displayName: 'Buyer' })
      await db.insert(accounts).values({ id: accountId, ownerUserId: userId })

      const settlement = new PaymentSettlement(db, methods, orderSubjects)
      const orders = new Orders(db, methods, settlement)
      const { order_id } = await orders.create(accountId, uuidv7(), request('credits', provider))
      const [paidRow] = await db.execute<{ id: string; method_id: string; trade_no: string }>(sql`
        SELECT id, method_id, trade_no FROM payments.payments WHERE subject_id = ${order_id}`)
      expect(paidRow).toBeDefined()
      expect(channels.pay(paidRow!.trade_no)).toBe(true)
      const { body, headers } = channels.callback(paidRow!.trade_no)
      await settlement.notify(provider, body, headers)

      // Rotate provider keys so the pinned v1 channel version can no longer authenticate queries.
      const nextKeys = newKeys(2)
      channels.rotate(nextKeys)
      for (const [keyRef, value] of Object.entries(credentialsFor(nextKeys))) credentials.set(keyRef, value)
      await putChannel('1')

      const pinned = await methods.open(db, paidRow!.method_id)
      const expectedCode = provider === 'alipay' ? 'isv.invalid-signature' : 'WECHAT_SIGN_ERROR'
      await expect(pinned.query(paidRow!.trade_no)).rejects.toMatchObject({ code: expectedCode })

      const [dayRow] = await db.execute<{ report_date: string }>(sql`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS report_date
        FROM payments.payments WHERE id = ${paidRow!.id}`)
      const reportDate = dayRow!.report_date
      const { dayEnd } = parseReportDate(reportDate)

      const { channel, reconciliation } = createHarness(db, { methods })
      expect(await reconciliation.advance(new Date(dayEnd.getTime() + 20 * 60_000))).toBe(1)

      const [reconciled] = await db.execute<{ status: string; attempts: number; last_error_code: string | null }>(sql`
        SELECT status, attempts, last_error_code FROM ops.reconciliation_days WHERE report_date = ${reportDate}`)
      expect(reconciled).toEqual({ status: 'clean', attempts: 1, last_error_code: null })
      const runs = await db.execute<{ summary: Record<string, number> }>(sql`
        SELECT summary FROM ops.reconciliation_runs WHERE report_date = ${reportDate}`)
      expect(runs).toHaveLength(1)
      expect(runs[0]?.summary).toMatchObject({
        payment_discrepancies: 0,
        grant_discrepancies: 0,
        ledger_discrepancies: 0,
      })
      expect(channel.sent).toEqual([])
    } finally {
      await channels.stop()
    }
  }))
}

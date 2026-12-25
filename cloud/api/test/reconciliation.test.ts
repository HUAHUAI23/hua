import { expect, it } from 'bun:test'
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
import { grantMembershipPeriod } from '../src/growth/periods.ts'
import { productForOrder, putProduct } from '../src/growth/products.ts'
import { createOperatorAlerts } from '../src/ops/alerts.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import {
  createMethodTradeQuery,
  DailyReconciliation,
  dueReconciliationDate,
  parseReportDate,
} from '../src/ops/reconciliation.ts'
import { PaymentChecks } from '../src/payments/checks.ts'
import { PaymentGatewayError, type TradeState } from '../src/payments/gateway.ts'
import { createAccount, seedDefaultRules } from './billing-fixture.ts'
import { FakeAlertChannel } from './fake-alerts.ts'
import { image } from './ledger-contract.ts'
import { accepts, setupOrders, unreachable, wechatAccepts } from './orders-fixture.ts'
import { buy, callback, deliver, payment, type Setup, type Trade } from './payments-fixture.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

const utcToday = () => new Date().toISOString().slice(0, 10)

function createHarness(
  db: CloudDatabase,
  setup?: Pick<Setup, 'methods'>,
  overrides?: {
    maxAttempts?: number
    settleLagMs?: number
    trades?: Map<string, TradeState | (() => Promise<TradeState>)>
  },
) {
  const channel = new FakeAlertChannel()
  const alerts = createOperatorAlerts(channel)
  const baseQuery = setup ? createMethodTradeQuery(db, setup.methods) : undefined
  const reconciliation = new DailyReconciliation(db, {
    maxAttempts: overrides?.maxAttempts ?? 3,
    ...(overrides?.settleLagMs !== undefined && { settleLagMs: overrides.settleLagMs }),
    ...((overrides?.trades || baseQuery) && {
      queryTrade: async ref => {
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

  const report = await reconciliation.reconcile(utcToday())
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

  const report = await reconciliation.reconcile(utcToday())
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

  // 5. Orphan top-up grant transaction referencing a non-existent order.
  const orphanOrderRef = uuidv7()
  const orphanTxId = uuidv7()
  await db.execute(sql`
    UPDATE billing.credit_balances SET balance = balance + 40 WHERE account_id = ${annualAccount}`)
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after)
    VALUES (${orphanTxId}, ${annualAccount}, 'grant', 'top_up', ${orphanOrderRef}, 0, 40, 340)`)

  const { channel, reconciliation } = createHarness(db, setup, { trades })
  const report = await reconciliation.reconcile(utcToday())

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
  const report = await reconciliation.reconcile(utcToday())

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

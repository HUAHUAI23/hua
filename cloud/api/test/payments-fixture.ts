import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { formatMinorAmount } from '../src/payments/alipay/gateway.ts'
import { credential, merchant_id, signedNotification } from './alipay-fixture.ts'
import { products, request, type setupOrders } from './orders-fixture.ts'
import { wechatNotification, wechatTradePayload } from './wechat-fixture.ts'

export type Provider = 'alipay' | 'wechat'
export type Product = keyof typeof products
export type Setup = Awaited<ReturnType<typeof setupOrders>>
export interface Trade { tradeNo: string; amount: string; receipt?: string; event?: string; state?: 'paid' | 'closed' }

/** The form Alipay posts for a face-to-face trade. */
export function alipayFields({ tradeNo, amount, receipt = '2026122422001400001', event = 'notify-1', state = 'paid' }: Trade) {
  const total = formatMinorAmount(BigInt(amount))
  return {
    app_id: credential.app_id, auth_app_id: credential.app_id, seller_id: merchant_id, buyer_id: '2088000000000002',
    notify_id: event, notify_type: 'trade_status_sync', notify_time: '2026-12-24 12:00:05', charset: 'utf-8', version: '1.0',
    out_trade_no: tradeNo, trade_no: receipt, trade_status: state === 'paid' ? 'TRADE_SUCCESS' : 'TRADE_CLOSED',
    subject: 'Hua 会员', total_amount: total, receipt_amount: total,
    gmt_create: '2026-12-24 12:00:00', gmt_payment: '2026-12-24 12:00:04',
  }
}

export function wechatTrade({ tradeNo, amount, receipt = '4200000000000001' }: Trade) {
  return wechatTradePayload({ out_trade_no: tradeNo, transaction_id: receipt, amount: { total: Number(amount), currency: 'CNY' } })
}

export function callback(provider: Provider, trade: Trade) {
  return provider === 'alipay'
    ? { body: signedNotification(alipayFields(trade)), headers: {} }
    : wechatNotification(wechatTrade(trade), { id: trade.event ?? 'evt-1' }, { now: Date.now() })
}

export function deliver({ app }: Setup, provider: string, { body, headers }: { body: string; headers: Record<string, string> }) {
  return app.request('/v1/payments/notify/' + provider, { method: 'POST', body, headers })
}

export const accepted = async (response: Response) => [response.status, await response.text()]
export const success = { alipay: [200, 'success'], wechat: [200, ''] }

export async function payment(db: CloudDatabase, orderId: string) {
  const [row] = await db.execute<{ id: string; trade_no: string; status: string; provider_trade_id: string | null; last_error_code: string | null }>(sql`
    SELECT id, trade_no, status, provider_trade_id, last_error_code FROM payments.payments WHERE subject_id = ${orderId}`)
  if (!row) throw new Error('Missing payment')
  return row
}

/** Creates an order and returns the trade a payer would complete. */
export async function buy(setup: Setup, db: CloudDatabase, product: Product, provider: Provider = 'alipay', accountId = setup.accountId) {
  const { order_id } = await setup.orders.create(accountId, uuidv7(), request(product, provider))
  const { id, trade_no } = await payment(db, order_id)
  return { orderId: order_id, paymentId: id, trade: { tradeNo: trade_no, amount: products[product].price_minor } }
}

/** Everything a payment may grant, across all accounts. */
export async function granted(db: CloudDatabase) {
  const [row] = await db.execute(sql`
    SELECT (SELECT count(*)::int FROM growth.membership_periods) AS periods,
           (SELECT count(*)::int FROM growth.account_addons) AS addons,
           (SELECT count(*)::int FROM billing.billing_transactions) AS transactions,
           (SELECT coalesce(sum(balance), 0)::text FROM billing.credit_balances) AS balance,
           (SELECT count(*)::int FROM ops.domain_events WHERE payload->>'type' = 'payments.changed') AS changes`)
  return row
}
export const nothing = { periods: 0, addons: 0, transactions: 0, balance: '0', changes: 0 }

export async function events(db: CloudDatabase, paymentId: string) {
  const rows = await db.execute<{ kind: string; source: string }>(sql`
    SELECT kind, source FROM payments.payment_events WHERE payment_id = ${paymentId} ORDER BY occurred_at, id`)
  return rows.map(row => row.kind + ' ' + row.source)
}

/** Answers queries with a paid trade. */
export function pays(setup: Setup, provider: Provider, trade: Trade) {
  if (provider === 'alipay') setup.provider.answer = () => ({ code: '10000', msg: 'Success', ...alipayFields(trade) })
  else setup.provider.wechatAnswer = () => ({ json: wechatTrade(trade) })
}

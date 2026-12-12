/**
 * Alipay face-to-face payment (当面付, `alipay.trade.precreate`): we create a code, the payer scans
 * it. Facts this gateway encodes (docs/design/payments):
 * - The trade exists at Alipay only once someone scans; before that query and close answer
 *   `ACQ.TRADE_NOT_EXIST`, which means "waiting", not "failed".
 * - A code is withdrawn with `trade.close` when the trade exists and `trade.cancel` when it does
 *   not, so a later scan fails. `cancel` refunds a trade paid in the meantime: reported as refunded.
 */
import { createHash, createPublicKey } from 'node:crypto'

import { AlipayMethodConfigSchema, formatMinorAmount, parseMinorAmount, type AlipayMethodConfig } from '@mina/contracts/modules/payments'
import { z } from 'zod'

import { PaymentGatewayError, type GatewaySession, type PaymentGateway, type TradeState, type WithdrawOutcome } from '../../payment-gateway'
import { ALIPAY_GATEWAY_URLS, AlipayClient, loadPrivateKey, loadPublicKey, parseAlipayTime, type AlipayFetch, type AlipayResponse } from './alipay-client'

export const AlipaySecretSchema = z.object({
  privateKey: z.string().min(64),
  alipayPublicKey: z.string().min(64),
})
export type AlipaySecret = z.infer<typeof AlipaySecretSchema>

const SUCCESS = '10000'
/** Alipay's "busy, try again" answers. */
const RETRYABLE_CODES = new Set(['20000', '20001'])
const RETRYABLE_SUB_CODES = new Set(['ACQ.SYSTEM_ERROR', 'aop.ACQ.SYSTEM_ERROR', 'isp.unknow-error', 'ACQ.PAYMENT_REQUEST_HAS_RISK'])
const NOT_FOUND = 'ACQ.TRADE_NOT_EXIST'

const failure = (response: AlipayResponse): PaymentGatewayError => {
  const code = response.sub_code ?? `ALIPAY_${response.code}`
  return new PaymentGatewayError(code, {
    retryable: RETRYABLE_CODES.has(response.code) || RETRYABLE_SUB_CODES.has(response.sub_code ?? ''),
    detail: [response.msg, response.sub_msg].filter(Boolean).join(': '),
  })
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined

/** The trade as `trade.query` or a notification describes it. */
const tradeFrom = (fields: Record<string, unknown>): TradeState => {
  const status = text(fields.trade_status) ?? 'UNKNOWN'
  if (status === 'TRADE_SUCCESS' || status === 'TRADE_FINISHED') {
    const providerTradeId = text(fields.trade_no)
    const paid = parseMinorAmount(text(fields.total_amount) ?? '')
    if (!providerTradeId || paid === undefined) throw new PaymentGatewayError('ALIPAY_RESPONSE_INVALID', { retryable: true, detail: 'A paid trade without trade_no or total_amount.' })
    const paidAt = parseAlipayTime(fields.send_pay_date) ?? parseAlipayTime(fields.gmt_payment)
    const payer = text(fields.buyer_logon_id)
    return { state: 'paid', providerTradeId, paidAmountMinor: paid, providerState: status, ...(paidAt ? { paidAt } : {}), ...(payer ? { payer } : {}) }
  }
  if (status === 'TRADE_CLOSED') {
    const providerTradeId = text(fields.trade_no)
    return { state: 'closed', providerState: status, ...(providerTradeId ? { providerTradeId } : {}) }
  }
  return { state: 'waiting', exists: true, providerState: status }
}

/** Minutes until the code must stop being payable; Alipay accepts `1m` to `15d`. */
const timeoutExpress = (expiresAt: Date, now: number): string => `${Math.max(1, Math.ceil((expiresAt.getTime() - now) / 60_000))}m`

class AlipaySession implements GatewaySession {
  constructor(private readonly client: AlipayClient, private readonly config: AlipayMethodConfig, private readonly now: () => number) {}

  async create(trade: Parameters<GatewaySession['create']>[0]) {
    if (trade.currency !== 'CNY') throw new PaymentGatewayError('ALIPAY_CURRENCY_UNSUPPORTED', { retryable: false })
    const response = await this.client.call('alipay.trade.precreate', {
      out_trade_no: trade.tradeNo,
      total_amount: formatMinorAmount(trade.amountMinor),
      subject: trade.description.slice(0, 256),
      product_code: 'FACE_TO_FACE_PAYMENT',
      timeout_express: timeoutExpress(trade.expiresAt, this.now()),
    }, this.config.notifyUrl ? { notifyUrl: this.config.notifyUrl } : {})
    const qrCode = text(response.qr_code)
    if (response.code !== SUCCESS || !qrCode) throw failure(response)
    return { checkout: { kind: 'qr' as const, content: qrCode } }
  }

  async query(tradeNo: string): Promise<TradeState> {
    const response = await this.client.call('alipay.trade.query', { out_trade_no: tradeNo })
    if (response.code === SUCCESS) return tradeFrom(response)
    if (response.sub_code === NOT_FOUND) return { state: 'waiting', exists: false }
    throw failure(response)
  }

  async withdraw(tradeNo: string): Promise<WithdrawOutcome> {
    const closed = await this.client.call('alipay.trade.close', { out_trade_no: tradeNo })
    if (closed.code === SUCCESS) return 'closed'
    // Paid or already closed: the trade moved on, let the caller look again.
    if (closed.sub_code === 'ACQ.TRADE_STATUS_ERROR') return 'recheck'
    if (closed.sub_code !== NOT_FOUND) throw failure(closed)
    // Nobody scanned yet: only cancel makes a later scan of this code fail.
    const cancelled = await this.client.call('alipay.trade.cancel', { out_trade_no: tradeNo })
    if (cancelled.code !== SUCCESS) throw failure(cancelled)
    if (cancelled.retry_flag === 'Y') throw new PaymentGatewayError('ALIPAY_CANCEL_RETRY', { retryable: true })
    return cancelled.action === 'refund' ? 'refunded' : 'closed'
  }

  parseNotification(body: string) {
    const params = Object.fromEntries(new URLSearchParams(body))
    if (params.app_id !== this.config.appId || !this.client.verifyNotification(params)) {
      throw new PaymentGatewayError('NOTIFY_SIGNATURE_INVALID', { retryable: false })
    }
    if (this.config.sellerId && params.seller_id && params.seller_id !== this.config.sellerId) {
      throw new PaymentGatewayError('NOTIFY_SELLER_MISMATCH', { retryable: false })
    }
    const tradeNo = params.out_trade_no
    if (!tradeNo) throw new PaymentGatewayError('NOTIFY_INVALID', { retryable: false })
    return { tradeNo, ...(params.notify_id ? { eventId: params.notify_id } : {}), trade: tradeFrom(params) }
  }

  acknowledge(ok: boolean): string { return ok ? 'success' : 'fail' }

  async test(): Promise<void> {
    // A signed query for a trade that cannot exist: valid keys answer "trade not found", verified.
    const response = await this.client.call('alipay.trade.query', { out_trade_no: `MINATEST${this.now()}` })
    if (response.code === SUCCESS || response.sub_code === NOT_FOUND) return
    throw failure(response)
  }
}

export class AlipayGateway implements PaymentGateway<AlipayMethodConfig, AlipaySecret> {
  readonly provider = 'alipay' as const
  readonly configSchema = AlipayMethodConfigSchema
  readonly secretSchema = AlipaySecretSchema

  constructor(private readonly options: { fetch?: AlipayFetch; now?: () => number; gatewayUrls?: typeof ALIPAY_GATEWAY_URLS } = {}) {}

  validateSecret(secret: AlipaySecret): void {
    try {
      loadPrivateKey(secret.privateKey)
    } catch {
      throw new PaymentGatewayError('PAYMENT_METHOD_KEY_INVALID', { retryable: false, field: 'privateKey' })
    }
    try {
      loadPublicKey(secret.alipayPublicKey)
    } catch {
      throw new PaymentGatewayError('PAYMENT_METHOD_KEY_INVALID', { retryable: false, field: 'alipayPublicKey' })
    }
  }

  keyPreview(secret: AlipaySecret): string {
    // A fingerprint of the application's public half: recognisable, and useless to anyone else.
    const spki = createPublicKey(loadPrivateKey(secret.privateKey)).export({ type: 'spki', format: 'der' })
    return createHash('sha256').update(spki).digest('hex').slice(0, 8)
  }

  open(method: { environment: 'production' | 'sandbox'; config: AlipayMethodConfig; secret: AlipaySecret }): GatewaySession {
    const now = this.options.now ?? Date.now
    const client = new AlipayClient({
      appId: method.config.appId,
      privateKey: loadPrivateKey(method.secret.privateKey),
      alipayPublicKey: loadPublicKey(method.secret.alipayPublicKey),
      gatewayUrl: (this.options.gatewayUrls ?? ALIPAY_GATEWAY_URLS)[method.environment],
      now,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    })
    return new AlipaySession(client, method.config, now)
  }
}

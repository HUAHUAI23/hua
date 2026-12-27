/**
 * Alipay face-to-face payment (`alipay.trade.precreate`). The payer scans a code shown in the app.
 * - The trade exists at Alipay only once someone scans. Until then query and close answer
 *   `ACQ.TRADE_NOT_EXIST`, which means waiting rather than failed.
 * - Withdrawing uses `trade.close` for an existing trade and `trade.cancel` for a missing one, so a
 *   later scan fails. A cancel refunds a trade paid in the meantime, reported as `refunded`.
 */
import type { KeyObject } from 'node:crypto'
import { z } from 'zod'
import {
  PaymentGatewayError, tradeFactId,
  type GatewayNotification, type GatewaySession, type GatewayTrade, type PaymentGateway, type TradeState, type WithdrawOutcome,
} from '../gateway.ts'
import {
  ALIPAY_GATEWAY_URLS, AlipayClient, loadPrivateKey, loadPublicKey, parseAlipayTime, type AlipayFetch, type AlipayResponse,
} from './client.ts'

function loads(load: (text: string) => KeyObject) {
  return (text: string) => {
    try {
      return load(text).asymmetricKeyType === 'rsa'
    } catch {
      // OpenSSL rejects unreadable key text. Zod reports the field without echoing the value.
      return false
    }
  }
}

export const alipayConfig = z.strictObject({
  /** The merchant account that must own every notified trade. */
  merchant_id: z.string().regex(/^2088\d{12}$/),
  app_id: z.string().regex(/^\d{8,32}$/),
  environment: z.enum(['production', 'sandbox']),
  private_key: z.string().refine(loads(loadPrivateKey)),
  alipay_public_key: z.string().refine(text => !text.includes('PRIVATE KEY') && loads(loadPublicKey)(text)),
})
type AlipayConfig = z.infer<typeof alipayConfig>

const SUCCESS = '10000'
/** Alipay's "busy, try again" answers. */
const RETRYABLE_CODES = new Set(['20000', '20001'])
const RETRYABLE_SUB_CODES = new Set(['ACQ.SYSTEM_ERROR', 'aop.ACQ.SYSTEM_ERROR', 'isp.unknow-error', 'ACQ.PAYMENT_REQUEST_HAS_RISK'])
const NOT_FOUND = 'ACQ.TRADE_NOT_EXIST'
/** The provider accepts 0.01 to 100000000.00 yuan. */
const MAX_AMOUNT_MINOR = 10_000_000_000n

function failure(response: AlipayResponse) {
  return new PaymentGatewayError(
    response.sub_code ?? `ALIPAY_${response.code}`,
    RETRYABLE_CODES.has(response.code) || RETRYABLE_SUB_CODES.has(response.sub_code ?? ''),
    [response.msg, response.sub_msg].filter(Boolean).join(': '),
  )
}

function text(value: unknown) {
  return typeof value === 'string' && value ? value : undefined
}

/** `12345n` fen becomes `"123.45"`. */
export function formatMinorAmount(amountMinor: bigint) {
  return `${amountMinor / 100n}.${String(amountMinor % 100n).padStart(2, '0')}`
}

/** `"123.45"` becomes `12345n`. Anything but a plain amount with at most two decimals is undefined. */
export function parseMinorAmount(value: string) {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value)
  return match ? BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : undefined
}

/** The trade as `trade.query` or a notification describes it. */
function tradeFrom(fields: Record<string, unknown>): TradeState {
  const providerState = text(fields.trade_status)
  const providerTradeId = text(fields.trade_no)
  if (providerState === 'WAIT_BUYER_PAY') return { state: 'waiting', exists: true, providerState }
  if (providerState === 'TRADE_CLOSED') {
    return { state: 'closed', providerState, ...(providerTradeId && { providerTradeId }) }
  }
  if (providerState !== 'TRADE_SUCCESS' && providerState !== 'TRADE_FINISHED') {
    throw new PaymentGatewayError('ALIPAY_TRADE_STATUS_UNKNOWN', true)
  }
  const paidAmountMinor = parseMinorAmount(text(fields.total_amount) ?? '')
  if (!providerTradeId || !paidAmountMinor) throw new PaymentGatewayError('ALIPAY_RESPONSE_INVALID', true)
  if ((text(fields.trans_currency) ?? 'CNY') !== 'CNY') throw new PaymentGatewayError('ALIPAY_CURRENCY_MISMATCH', false)
  const paidAt = parseAlipayTime(fields.send_pay_date) ?? parseAlipayTime(fields.gmt_payment)
  return { state: 'paid', providerTradeId, paidAmountMinor, currency: 'CNY', providerState, ...(paidAt && { paidAt }) }
}

class AlipaySession implements GatewaySession {
  readonly identity: string
  readonly #client: AlipayClient
  readonly #config: AlipayConfig
  readonly #notifyUrl: string
  readonly #now: () => number

  constructor(client: AlipayClient, config: AlipayConfig, notifyUrl: string, now: () => number) {
    this.identity = JSON.stringify([config.merchant_id, config.app_id, config.environment])
    this.#client = client
    this.#config = config
    this.#notifyUrl = notifyUrl
    this.#now = now
  }

  /** A verified answer about another trade must not settle or close this one. Close may omit the number. */
  async #call(method: string, tradeNo: string, content: Record<string, unknown> = {}, notifyUrl?: string) {
    const response = await this.#client.call(method, { out_trade_no: tradeNo, ...content }, notifyUrl)
    if (response.code === SUCCESS && (response.out_trade_no ?? tradeNo) !== tradeNo) {
      throw new PaymentGatewayError('ALIPAY_TRADE_MISMATCH', false)
    }
    return response
  }

  async create({ tradeNo, amountMinor, description, expiresAt }: GatewayTrade) {
    const remaining = expiresAt.getTime() - this.#now()
    if (remaining <= 0) throw new PaymentGatewayError('ALIPAY_TRADE_EXPIRED', false)
    if (amountMinor < 1n || amountMinor > MAX_AMOUNT_MINOR) throw new PaymentGatewayError('ALIPAY_AMOUNT_INVALID', false)
    const response = await this.#call('alipay.trade.precreate', tradeNo, {
      total_amount: formatMinorAmount(amountMinor),
      subject: Array.from(description).slice(0, 256).join(''),
      product_code: 'FACE_TO_FACE_PAYMENT',
      // Alipay counts whole minutes from 1m to 15d.
      timeout_express: `${Math.ceil(remaining / 60_000)}m`,
    }, this.#notifyUrl)
    if (response.code !== SUCCESS) throw failure(response)
    const content = text(response.qr_code)
    if (!content) throw new PaymentGatewayError('ALIPAY_RESPONSE_INVALID', true)
    return { checkout: { kind: 'qr' as const, content } }
  }

  async query(tradeNo: string): Promise<TradeState> {
    const response = await this.#call('alipay.trade.query', tradeNo)
    if (response.code === SUCCESS) return tradeFrom(response)
    if (response.sub_code === NOT_FOUND) return { state: 'waiting', exists: false }
    throw failure(response)
  }

  async withdraw(tradeNo: string): Promise<WithdrawOutcome> {
    const closed = await this.#call('alipay.trade.close', tradeNo)
    if (closed.code === SUCCESS) return 'closed'
    if (closed.sub_code === 'ACQ.TRADE_STATUS_ERROR') return 'recheck'
    if (closed.sub_code !== NOT_FOUND) throw failure(closed)
    const cancelled = await this.#call('alipay.trade.cancel', tradeNo)
    if (cancelled.retry_flag === 'Y') throw new PaymentGatewayError('ALIPAY_CANCEL_RETRY', true)
    if (cancelled.code !== SUCCESS) throw failure(cancelled)
    return cancelled.action === 'refund' ? 'refunded' : 'closed'
  }

  parseNotification(body: string): GatewayNotification {
    const params = Object.fromEntries(new URLSearchParams(body))
    if (!this.#client.verifyNotification(params)) throw new PaymentGatewayError('NOTIFY_SIGNATURE_INVALID', false)
    if (params.app_id !== this.#config.app_id || params.seller_id !== this.#config.merchant_id) {
      throw new PaymentGatewayError('NOTIFY_MERCHANT_MISMATCH', false)
    }
    const tradeNo = params.out_trade_no
    if (!tradeNo) throw new PaymentGatewayError('NOTIFY_INVALID', false)
    const trade = tradeFrom(params)
    return { tradeNo, eventId: params.notify_id || tradeFactId(tradeNo, trade), trade }
  }
}

export class AlipayGateway implements PaymentGateway<AlipayConfig> {
  readonly configSchema: typeof alipayConfig
  readonly #fetch: AlipayFetch | undefined
  readonly #now: () => number

  /** `sandbox: false` refuses channels of the sandbox, whose payments move no money. */
  constructor({ fetch, now = Date.now, sandbox = true }: { fetch?: AlipayFetch; now?: () => number; sandbox?: boolean } = {}) {
    this.configSchema = sandbox ? alipayConfig : alipayConfig.refine(config => config.environment === 'production')
    this.#fetch = fetch
    this.#now = now
  }

  open(config: AlipayConfig, notifyUrl: string): GatewaySession {
    const client = new AlipayClient({
      appId: config.app_id,
      privateKey: loadPrivateKey(config.private_key),
      alipayPublicKey: loadPublicKey(config.alipay_public_key),
      gatewayUrl: ALIPAY_GATEWAY_URLS[config.environment],
      now: this.#now,
      ...(this.#fetch && { fetch: this.#fetch }),
    })
    return new AlipaySession(client, config, notifyUrl, this.#now)
  }

  acknowledge(ok: boolean) {
    return { status: ok ? 200 : 500, body: ok ? 'success' : 'fail', contentType: 'text/plain' }
  }
}

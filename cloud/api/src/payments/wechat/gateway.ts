/**
 * Direct-merchant WeChat Pay API v3 Native payment (`/v3/pay/transactions/native`).
 * The user scans an in-app `weixin://wxpay/...` QR code; callbacks arrive encrypted with AES-256-GCM
 * and signed by WeChat Pay's platform public key or X.509 platform certificate.
 */
import { X509Certificate, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import {
  PaymentGatewayError,
  type GatewayNotification, type GatewaySession, type GatewayTrade, type PaymentGateway, type TradeState, type WithdrawOutcome,
} from '../gateway.ts'
import {
  WECHAT_PAY_GATEWAY_URL, WechatApiError, WechatClient, decryptWechatResource, loadWechatPlatformKey,
  loadWechatPrivateKey, verifyWechatMessage, type WechatFetch,
} from './client.ts'

const MAX_AMOUNT_MINOR = BigInt(Number.MAX_SAFE_INTEGER)
const DESCRIPTION_MAX_BYTES = 127
const NOT_FOUND_CODES = new Set(['ORDER_NOT_EXIST', 'ORDERNOTEXIST'])
const CLOSED_CODES = new Set(['ORDER_CLOSED', 'ORDERCLOSED'])
const RECHECK_CODES = new Set(['ORDERPAID', 'ORDER_PAID', 'USERPAYING', 'TRADE_ERROR'])
const TERMINAL_CLOSED_STATES = new Set(['CLOSED', 'REVOKED', 'PAYERROR', 'REFUND'])
const WAITING_STATES = new Set(['NOTPAY', 'USERPAYING', 'ACCEPT'])

function loadsRsa2048(load: (text: string) => KeyObject) {
  return (text: string) => {
    try {
      const key = load(text)
      return key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails?.modulusLength === 2048
    } catch {
      return false
    }
  }
}

/**
 * Builds the WeChat Pay channel configuration schema bound to a clock for X.509 validity checks.
 * @param now - Clock returning current epoch milliseconds.
 * @returns Strict Zod schema validating `merchant_id` and provider credentials together.
 */
export function createWechatConfig(now: () => number = Date.now) {
  return z.strictObject({
    /** The WeChat Pay merchant number (`mchid`) that must own every trade. */
    merchant_id: z.string().regex(/^\d{8,32}$/),
    /** An `appid` bound to `merchant_id`. */
    app_id: z.string().regex(/^wx[A-Za-z0-9]{6,30}$/),
    /** API v3 has no sandbox endpoint; reject `sandbox` rather than routing test traffic to production. */
    environment: z.literal('production').default('production'),
    private_key: z.string().refine(loadsRsa2048(loadWechatPrivateKey)),
    certificate_serial_number: z.string().regex(/^[A-Fa-f0-9]{16,64}$/),
    api_v3_key: z.string().regex(/^[\x21-\x7e]{32}$/),
    platform_public_key: z.string().refine(text => !text.includes('PRIVATE KEY') && loadsRsa2048(loadWechatPlatformKey)(text)),
    platform_key_id: z.string().regex(/^(?:PUB_KEY_ID_[A-Za-z0-9_-]+|[A-Fa-f0-9]{16,64})$/),
  }).superRefine((value, ctx) => {
    if (value.platform_public_key.includes('CERTIFICATE')) {
      let cert: X509Certificate
      try {
        cert = new X509Certificate(value.platform_public_key)
      } catch {
        ctx.addIssue({ code: 'custom', path: ['platform_public_key'], message: 'Invalid X.509 platform certificate' })
        return
      }
      const instant = now()
      if (instant < Date.parse(cert.validFrom) || instant >= Date.parse(cert.validTo)) {
        ctx.addIssue({ code: 'custom', path: ['platform_public_key'], message: 'Platform certificate is outside its validity window' })
      }
      if (value.platform_key_id.toUpperCase() !== cert.serialNumber.toUpperCase()) {
        ctx.addIssue({ code: 'custom', path: ['platform_key_id'], message: 'Platform certificate serial number mismatch' })
      }
    } else if (!value.platform_key_id.startsWith('PUB_KEY_ID_')) {
      ctx.addIssue({ code: 'custom', path: ['platform_key_id'], message: 'Public-key mode requires a PUB_KEY_ID_ identifier' })
    }
  })
}

export const wechatConfig = createWechatConfig()
export type WechatConfig = z.infer<typeof wechatConfig>

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function notFound(error: unknown): boolean {
  return error instanceof WechatApiError && NOT_FOUND_CODES.has(error.providerCode)
}

function invalidTrade(reason: string, retryable = true) {
  return new PaymentGatewayError('WECHAT_TRADE_INVALID', retryable, `trade validation failed: ${reason}`)
}

function validNotifyUrl(value: string): boolean {
  if (!value || value.length > 255) return false
  try {
    const url = new URL(value)
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || localHttp) && !url.search && !url.hash && !url.username && !url.password
  } catch {
    return false
  }
}

/** Truncates UTF-8 text to WeChat Pay's 127-byte description limit without splitting code points. */
function descriptionOf(description: string): string {
  let result = ''
  for (const char of description) {
    if (Buffer.byteLength(result + char, 'utf8') > DESCRIPTION_MAX_BYTES) break
    result += char
  }
  return result
}

/**
 * Validates and maps a WeChat Pay transaction payload from either active query or decrypted callback.
 * Both paths enforce merchant, app, trade type, currency, and integer fen invariants.
 */
function tradeFrom(
  trade: Record<string, unknown>,
  config: WechatConfig,
  options: { tradeNo?: string; source: 'query' | 'notify' },
): TradeState {
  const reject = (reason: string, merchantMismatch = false, retryable = false): never => {
    if (options.source === 'notify') {
      throw new PaymentGatewayError(merchantMismatch ? 'NOTIFY_MERCHANT_MISMATCH' : 'NOTIFY_INVALID', false)
    }
    throw invalidTrade(reason, retryable)
  }
  if (trade.mchid !== config.merchant_id) return reject('mchid', true)
  if (trade.appid !== config.app_id) return reject('appid', true)
  const outTradeNo = text(trade.out_trade_no)
  if (!outTradeNo) return reject('out_trade_no_missing')
  if (options.tradeNo !== undefined && outTradeNo !== options.tradeNo) return reject('out_trade_no_mismatch')
  const status = text(trade.trade_state)
  const tradeType = text(trade.trade_type)
  // Unscanned NOTPAY/CLOSED queries may omit trade_type, whereas paid trades and any explicit type must be NATIVE.
  if (tradeType ? tradeType !== 'NATIVE' : status === 'SUCCESS') return reject('trade_type')
  if (status === 'SUCCESS') {
    const transactionId = text(trade.transaction_id)
    const amount = trade.amount as { total?: unknown; currency?: unknown } | undefined
    const paidAt = text(trade.success_time)
    if (
      !transactionId
      || typeof amount?.total !== 'number'
      || !Number.isSafeInteger(amount.total)
      || amount.total <= 0
      || amount.currency !== 'CNY'
      || !paidAt
      || !Number.isFinite(Date.parse(paidAt))
    ) {
      return reject('success_payload')
    }
    // Compare order total rather than payer_total so a WeChat Pay coupon never triggers an underpayment mismatch.
    return {
      state: 'paid',
      providerTradeId: transactionId,
      paidAmountMinor: BigInt(amount.total),
      currency: 'CNY',
      paidAt: new Date(paidAt).toISOString(),
      providerState: status,
    }
  }
  if (status && TERMINAL_CLOSED_STATES.has(status)) {
    const providerTradeId = text(trade.transaction_id)
    return { state: 'closed', providerState: status, ...(providerTradeId && { providerTradeId }) }
  }
  if (status && WAITING_STATES.has(status)) {
    return { state: 'waiting', exists: true, providerState: status }
  }
  return reject('trade_state', false, true)
}

class WechatSession implements GatewaySession {
  readonly identity: string
  readonly #client: WechatClient
  readonly #config: WechatConfig
  readonly #platformKey: KeyObject
  readonly #platformKeyId: string
  readonly #notifyUrl: string
  readonly #now: () => number

  constructor(
    client: WechatClient,
    config: WechatConfig,
    platformKey: KeyObject,
    platformKeyId: string,
    notifyUrl: string,
    now: () => number,
  ) {
    this.identity = JSON.stringify([config.merchant_id, config.app_id])
    this.#client = client
    this.#config = config
    this.#platformKey = platformKey
    this.#platformKeyId = platformKeyId
    this.#notifyUrl = notifyUrl
    this.#now = now
  }

  async create({ tradeNo, amountMinor, currency, description, expiresAt }: GatewayTrade) {
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= this.#now()) {
      throw new PaymentGatewayError('WECHAT_TRADE_EXPIRED', false)
    }
    if (currency !== 'CNY' || amountMinor < 1n || amountMinor > MAX_AMOUNT_MINOR) {
      throw new PaymentGatewayError('WECHAT_AMOUNT_INVALID', false)
    }
    const truncatedDescription = descriptionOf(description.trim())
    if (!/^[A-Za-z0-9_\-|*]{6,32}$/.test(tradeNo) || !truncatedDescription) {
      throw new PaymentGatewayError('WECHAT_TRADE_INVALID', false)
    }
    const response = await this.#client.request('POST', '/v3/pay/transactions/native', {
      appid: this.#config.app_id,
      mchid: this.#config.merchant_id,
      description: truncatedDescription,
      out_trade_no: tradeNo,
      time_expire: `${expiresAt.toISOString().slice(0, 19)}+00:00`,
      notify_url: this.#notifyUrl,
      amount: { total: Number(amountMinor), currency: 'CNY' },
    })
    const content = text(response.json.code_url)
    if (!content?.startsWith('weixin://wxpay/') || content.length > 2048) {
      throw new PaymentGatewayError('WECHAT_RESPONSE_INVALID', true)
    }
    return { checkout: { kind: 'qr' as const, content } }
  }

  async query(tradeNo: string): Promise<TradeState> {
    if (!tradeNo) throw new PaymentGatewayError('WECHAT_TRADE_INVALID', false)
    try {
      const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(tradeNo)}?mchid=${encodeURIComponent(this.#config.merchant_id)}`
      const response = await this.#client.request('GET', path)
      return tradeFrom(response.json, this.#config, { tradeNo, source: 'query' })
    } catch (error) {
      if (notFound(error)) return { state: 'waiting', exists: false }
      throw error
    }
  }

  async withdraw(tradeNo: string): Promise<WithdrawOutcome> {
    if (!tradeNo) throw new PaymentGatewayError('WECHAT_TRADE_INVALID', false)
    try {
      const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(tradeNo)}/close`
      await this.#client.request('POST', path, { mchid: this.#config.merchant_id })
      return 'closed'
    } catch (error) {
      if (notFound(error)) return 'closed'
      if (error instanceof WechatApiError) {
        if (CLOSED_CODES.has(error.providerCode)) return 'closed'
        // Re-query after a payment/close race rather than forcing a local close over a paid trade.
        if (RECHECK_CODES.has(error.providerCode)) return 'recheck'
      }
      throw error
    }
  }

  parseNotification(body: string, headers: Readonly<Record<string, string>>): GatewayNotification {
    if (!verifyWechatMessage(body, headers, this.#platformKey, this.#platformKeyId, this.#now())) {
      throw new PaymentGatewayError('NOTIFY_SIGNATURE_INVALID', false)
    }
    let envelope: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(body)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid envelope')
      envelope = parsed as Record<string, unknown>
    } catch {
      throw new PaymentGatewayError('NOTIFY_INVALID', false)
    }
    const eventId = text(envelope.id)
    const resource = envelope.resource
    if (
      !eventId
      || envelope.event_type !== 'TRANSACTION.SUCCESS'
      || envelope.resource_type !== 'encrypt-resource'
      || !resource
      || typeof resource !== 'object'
      || Array.isArray(resource)
      || (resource as Record<string, unknown>).original_type !== 'transaction'
    ) {
      throw new PaymentGatewayError('NOTIFY_INVALID', false)
    }
    const decrypted = decryptWechatResource(resource as Record<string, unknown>, this.#config.api_v3_key)
    const trade = tradeFrom(decrypted, this.#config, { source: 'notify' })
    if (trade.state !== 'paid') throw new PaymentGatewayError('NOTIFY_INVALID', false)
    return { tradeNo: decrypted.out_trade_no as string, eventId, trade }
  }
}

/** WeChat Pay API v3 Native adapter sharing `PaymentGateway` and `PaymentMethods` with Alipay. */
export class WechatGateway implements PaymentGateway<WechatConfig> {
  readonly configSchema: ReturnType<typeof createWechatConfig>
  readonly #fetch: WechatFetch | undefined
  readonly #gatewayUrl: string
  readonly #now: () => number

  constructor({
    fetch, gatewayUrl = WECHAT_PAY_GATEWAY_URL, now = Date.now,
  }: { fetch?: WechatFetch; gatewayUrl?: string; now?: () => number } = {}) {
    this.#fetch = fetch
    this.#gatewayUrl = gatewayUrl
    this.#now = now
    this.configSchema = createWechatConfig(this.#now)
  }

  open(config: WechatConfig, notifyUrl: string): GatewaySession {
    if (!validNotifyUrl(notifyUrl)) throw new PaymentGatewayError('WECHAT_NOTIFY_URL_INVALID', false)
    const parsed = this.configSchema.parse(config)
    const platformKey = loadWechatPlatformKey(parsed.platform_public_key)
    const platformKeyId = parsed.platform_key_id.startsWith('PUB_KEY_ID_')
      ? parsed.platform_key_id
      : parsed.platform_key_id.toUpperCase()
    const client = new WechatClient({
      mchId: parsed.merchant_id,
      merchantPrivateKey: loadWechatPrivateKey(parsed.private_key),
      merchantCertificateSerialNumber: parsed.certificate_serial_number.toUpperCase(),
      platformKey,
      platformKeyId,
      gatewayUrl: this.#gatewayUrl,
      now: this.#now,
      ...(this.#fetch && { fetch: this.#fetch }),
    })
    return new WechatSession(client, parsed, platformKey, platformKeyId, notifyUrl, this.#now)
  }

  acknowledge(ok: boolean) {
    return ok
      ? { status: 200, body: '', contentType: 'text/plain' }
      : {
        status: 500,
        body: JSON.stringify({ code: 'FAIL', message: 'Payment notification could not be processed' }),
        contentType: 'application/json',
      }
  }
}

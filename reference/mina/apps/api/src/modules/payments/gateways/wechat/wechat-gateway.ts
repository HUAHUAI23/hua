/** Standard merchant WeChat Pay Native (扫码支付). Service-provider/sub-merchant mode is separate. */
import { createHash, createPublicKey, X509Certificate } from 'node:crypto'
import { z } from 'zod'

import { WechatPayKeyIdSchema, WechatPayMethodConfigSchema, type WechatPayMethodConfig } from '@mina/contracts/modules/payments'
import { PaymentGatewayError, type GatewayNotification, type GatewaySession, type PaymentGateway, type TradeState, type WithdrawOutcome } from '../../payment-gateway'
import { decryptWechatResource, loadWechatPlatformKey, loadWechatPrivateKey, verifyWechatMessage, WechatApiError, WechatClient, type WechatFetch } from './wechat-client'

export const WechatSecretSchema = z.object({
  merchantPrivateKey: z.string().min(64),
  merchantCertificateSerialNumber: z.string().regex(/^[A-Fa-f0-9]{16,64}$/),
  apiV3Key: z.string().regex(/^[\x21-\x7e]{32}$/),
  platformPublicKey: z.string().min(64),
  platformKeyId: WechatPayKeyIdSchema,
})
export type WechatSecret = z.infer<typeof WechatSecretSchema>
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined
const notFound = (error: unknown): boolean => error instanceof WechatApiError && ['ORDER_NOT_EXIST', 'ORDERNOTEXIST'].includes(error.providerCode)
/** Provider responses can be valid JSON while describing a different order.
 * Keep transient retry behaviour, but expose a safe field-level reason so
 * operators can distinguish configuration mismatches from malformed payloads. */
const invalidTrade = (reason: string, retryable = true) => new PaymentGatewayError('WECHAT_TRADE_INVALID', {
  retryable,
  detail: `trade validation failed: ${reason}`,
})

/** Both push and pull must belong to this merchant/app/order, irrespective of the shared platform signing key. */
const tradeFrom = (trade: Record<string, unknown>, config: WechatPayMethodConfig, tradeNo?: string): TradeState => {
  if (trade.mchid !== config.mchId) throw invalidTrade('mchid', false)
  if (trade.appid !== config.appId) throw invalidTrade('appid', false)
  if (!text(trade.out_trade_no)) throw invalidTrade('out_trade_no_missing', false)
  if (tradeNo !== undefined && trade.out_trade_no !== tradeNo) throw invalidTrade('out_trade_no_mismatch', false)
  if (trade.trade_type !== 'NATIVE') throw invalidTrade('trade_type', false)
  const status = text(trade.trade_state)
  if (status === 'SUCCESS') {
    const transactionId = text(trade.transaction_id)
    const amount = trade.amount as { total?: unknown; currency?: unknown } | undefined
    const paidAt = text(trade.success_time)
    if (!transactionId || typeof amount?.total !== 'number' || !Number.isSafeInteger(amount.total) || amount.total <= 0
      || amount.currency !== 'CNY' || !paidAt || !Number.isFinite(Date.parse(paidAt))) throw invalidTrade('success_payload', false)
    const payer = text((trade.payer as { openid?: unknown } | undefined)?.openid)
    // Compare order total, not payer_total, so a WeChat coupon doesn't look like an underpayment.
    return { state: 'paid', providerTradeId: transactionId, paidAmountMinor: amount.total, paidAt: new Date(paidAt).toISOString(), providerState: status, ...(payer ? { payer } : {}) }
  }
  if (status && ['CLOSED', 'REVOKED', 'PAYERROR', 'REFUND'].includes(status)) {
    const providerTradeId = text(trade.transaction_id)
    return { state: 'closed', providerState: status, ...(providerTradeId ? { providerTradeId } : {}) }
  }
  if (status === 'NOTPAY' || status === 'USERPAYING' || status === 'ACCEPT') return { state: 'waiting', exists: true, providerState: status }
  throw invalidTrade('trade_state')
}

/** The provider limits description length; keep UTF-8 characters intact. */
const descriptionOf = (description: string): string => {
  let result = ''
  for (const char of description) {
    if (Buffer.byteLength(result + char, 'utf8') > 127) break
    result += char
  }
  return result
}

class WechatSession implements GatewaySession {
  constructor(private readonly client: WechatClient, private readonly config: WechatPayMethodConfig, private readonly secret: WechatSecret, private readonly platformKey: ReturnType<typeof loadWechatPlatformKey>, private readonly now: () => number) {}

  async create(trade: Parameters<GatewaySession['create']>[0]) {
    if (trade.currency !== 'CNY' || !Number.isSafeInteger(trade.amountMinor) || trade.amountMinor <= 0) throw new PaymentGatewayError('WECHAT_AMOUNT_INVALID', { retryable: false })
    if (!/^[A-Za-z0-9_\-|*]{6,32}$/.test(trade.tradeNo) || !trade.description || !Number.isFinite(trade.expiresAt.getTime()) || trade.expiresAt.getTime() <= this.now()) {
      throw new PaymentGatewayError('WECHAT_TRADE_INVALID', { retryable: false })
    }
    const response = await this.client.request('POST', '/v3/pay/transactions/native', {
      appid: this.config.appId,
      mchid: this.config.mchId,
      description: descriptionOf(trade.description),
      out_trade_no: trade.tradeNo,
      time_expire: `${trade.expiresAt.toISOString().slice(0, 19)}+00:00`,
      notify_url: this.config.notifyUrl,
      amount: { total: trade.amountMinor, currency: 'CNY' },
    })
    const codeUrl = text(response.json.code_url)
    if (!codeUrl?.startsWith('weixin://wxpay/') || codeUrl.length > 2048) throw new PaymentGatewayError('WECHAT_RESPONSE_INVALID', { retryable: true })
    return { checkout: { kind: 'qr' as const, content: codeUrl } }
  }

  async query(tradeNo: string): Promise<TradeState> {
    try {
      const response = await this.client.request('GET', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(tradeNo)}?mchid=${encodeURIComponent(this.config.mchId)}`)
      return tradeFrom(response.json, this.config, tradeNo)
    } catch (error) {
      if (notFound(error)) return { state: 'waiting', exists: false }
      throw error
    }
  }

  async withdraw(tradeNo: string): Promise<WithdrawOutcome> {
    try {
      await this.client.request('POST', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(tradeNo)}/close`, { mchid: this.config.mchId })
      return 'closed'
    } catch (error) {
      if (notFound(error)) return 'closed'
      if (error instanceof WechatApiError) {
        if (['ORDER_CLOSED', 'ORDERCLOSED'].includes(error.providerCode)) return 'closed'
        // Re-query after a race. Never turn a paid order into a refund or a local close.
        if (['ORDERPAID', 'ORDER_PAID', 'TRADE_ERROR'].includes(error.providerCode)) return 'recheck'
      }
      throw error
    }
  }

  parseNotification(body: string, headers: Record<string, string> = {}): GatewayNotification {
    if (!verifyWechatMessage(body, new Headers(headers), this.platformKey, this.secret.platformKeyId, this.now())) throw new PaymentGatewayError('NOTIFY_SIGNATURE_INVALID', { retryable: false })
    let envelope: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(body)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid envelope')
      envelope = parsed as Record<string, unknown>
    } catch { throw new PaymentGatewayError('WECHAT_NOTIFY_INVALID', { retryable: false }) }
    const resource = envelope.resource as Record<string, unknown> | undefined
    const eventId = text(envelope.id)
    if (!eventId || envelope.event_type !== 'TRANSACTION.SUCCESS' || envelope.resource_type !== 'encrypt-resource' || !resource || resource.original_type !== 'transaction') {
      throw new PaymentGatewayError('WECHAT_NOTIFY_INVALID', { retryable: false })
    }
    const trade = decryptWechatResource(resource, this.secret.apiV3Key)
    const mapped = tradeFrom(trade, this.config)
    if (mapped.state !== 'paid') throw new PaymentGatewayError('WECHAT_NOTIFY_INVALID', { retryable: false })
    return { tradeNo: trade.out_trade_no as string, eventId, trade: mapped }
  }

  // Current v3 docs specify an empty 200 or 204 success, and a JSON body on failure.
  acknowledge(ok: boolean): string { return ok ? '' : JSON.stringify({ code: 'FAIL', message: 'Payment notification could not be processed' }) }

  async test(): Promise<void> {
    // A harmless merchant-signed query; it cannot verify API v3 decryption or app/merchant binding.
    await this.query(`MINATEST${this.now()}`)
  }
}

export class WechatPayGateway implements PaymentGateway<WechatPayMethodConfig, WechatSecret> {
  readonly provider = 'wechat_pay' as const
  readonly configSchema = WechatPayMethodConfigSchema
  readonly secretSchema = WechatSecretSchema

  constructor(private readonly options: { fetch?: WechatFetch; now?: () => number } = {}) {}

  validateSecret(secret: WechatSecret): void {
    const assertKey = (field: string, read: () => ReturnType<typeof loadWechatPrivateKey>) => {
      try {
        const key = read()
        if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 2048) throw new Error('Expected RSA 2048')
      } catch { throw new PaymentGatewayError('PAYMENT_METHOD_KEY_INVALID', { retryable: false, field }) }
    }
    assertKey('merchantPrivateKey', () => loadWechatPrivateKey(secret.merchantPrivateKey))
    assertKey('platformPublicKey', () => loadWechatPlatformKey(secret.platformPublicKey))
    if (secret.platformPublicKey.includes('CERTIFICATE')) {
      const cert = new X509Certificate(secret.platformPublicKey)
      const now = (this.options.now ?? Date.now)()
      if (secret.platformKeyId.toUpperCase() !== cert.serialNumber.toUpperCase() || now < Date.parse(cert.validFrom) || now >= Date.parse(cert.validTo)) {
        throw new PaymentGatewayError('PAYMENT_METHOD_KEY_INVALID', { retryable: false, field: 'platformKeyId' })
      }
    } else if (!secret.platformKeyId.startsWith('PUB_KEY_ID_')) {
      throw new PaymentGatewayError('PAYMENT_METHOD_KEY_INVALID', { retryable: false, field: 'platformKeyId' })
    }
  }

  keyPreview(secret: WechatSecret): string {
    const key = createPublicKey(loadWechatPrivateKey(secret.merchantPrivateKey))
    return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 8)
  }

  open(method: { environment: 'production' | 'sandbox'; config: WechatPayMethodConfig; secret: WechatSecret }): GatewaySession {
    if (method.environment !== 'production') throw new PaymentGatewayError('WECHAT_SANDBOX_UNSUPPORTED', { retryable: false })
    const config = this.configSchema.parse(method.config)
    const secret = this.secretSchema.parse(method.secret)
    this.validateSecret(secret)
    const now = this.options.now ?? Date.now
    const platformKey = loadWechatPlatformKey(secret.platformPublicKey)
    const normalized = { ...secret, platformKeyId: secret.platformKeyId.startsWith('PUB_KEY_ID_') ? secret.platformKeyId : secret.platformKeyId.toUpperCase() }
    const client = new WechatClient({
      mchId: config.mchId,
      merchantPrivateKey: loadWechatPrivateKey(secret.merchantPrivateKey),
      merchantCertificateSerialNumber: secret.merchantCertificateSerialNumber.toUpperCase(),
      platformKey,
      platformKeyId: normalized.platformKeyId,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      now,
    })
    return new WechatSession(client, config, normalized, platformKey, now)
  }
}

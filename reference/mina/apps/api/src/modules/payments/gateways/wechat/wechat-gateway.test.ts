import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { PaymentMethodViewSchema, SavePaymentMethodSchema } from '@mina/contracts/modules/payments'

import { verifyWechatSignature, type WechatFetch } from './wechat-client'
import { WechatPayGateway } from './wechat-gateway'
import { merchantKeys, signedWechatHeaders, signedWechatResponse, wechatConfig, wechatNotification, wechatNow, wechatSecret, wechatTrade } from './wechat-test-fixtures'

const open = (fetch: WechatFetch = async () => signedWechatResponse({})) => new WechatPayGateway({ fetch, now: () => wechatNow }).open({ environment: 'production', config: wechatConfig, secret: wechatSecret })
const errorResponse = (code: string, status: number) => signedWechatResponse({ code, message: code }, status)

describe('WeChat Native gateway', () => {
  test('creates a signed Native order in fen, with callback, explicit expiry and a UTF-8 description', async () => {
    const session = open(async (url, init) => {
      expect(url).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/native')
      const auth = new Headers(init.headers).get('authorization')!
      const field = (name: string) => auth.match(new RegExp(`${name}="([^"]+)"`))![1]!
      const body = String(init.body)
      expect(verifyWechatSignature(`POST\n/v3/pay/transactions/native\n${field('timestamp')}\n${field('nonce_str')}\n${body}\n`, field('signature'), merchantKeys.publicKey)).toBe(true)
      expect(new Headers(init.headers).get('wechatpay-serial')).toBe(wechatSecret.platformKeyId)
      const json = JSON.parse(body)
      expect(json).toMatchObject({ appid: wechatConfig.appId, mchid: wechatConfig.mchId, notify_url: wechatConfig.notifyUrl, amount: { total: 3990, currency: 'CNY' }, time_expire: '2026-10-16T04:15:00+00:00' })
      expect(Buffer.byteLength(json.description)).toBeLessThanOrEqual(127)
      expect(json.description).not.toContain('�')
      return signedWechatResponse({ code_url: 'weixin://wxpay/bizpayurl?pr=test' })
    })
    expect(await session.create({ tradeNo: String(wechatTrade().out_trade_no), amountMinor: 3990, currency: 'CNY', description: '会员'.repeat(100), expiresAt: new Date(wechatNow + 900_000) })).toEqual({ checkout: { kind: 'qr', content: 'weixin://wxpay/bizpayurl?pr=test' } })
  })

  test('query maps payment state and order total (including a coupon) and validates merchant/order/currency', async () => {
    const trade = wechatTrade()
    const session = open(async (url, init) => {
      expect(init.method).toBe('GET')
      expect(init.body).toBeUndefined()
      expect(url).toEndWith(`/out-trade-no/${trade.out_trade_no}?mchid=${wechatConfig.mchId}`)
      return signedWechatResponse(trade)
    })
    expect(await session.query(String(trade.out_trade_no))).toMatchObject({ state: 'paid', paidAmountMinor: 3990, providerTradeId: trade.transaction_id })
    for (const patch of [{ mchid: 'other' }, { appid: 'other' }, { out_trade_no: 'other' }, { trade_type: 'JSAPI' }, { amount: { total: 3990, currency: 'USD' } }]) {
      await expect(open(async () => signedWechatResponse(wechatTrade(patch))).query(String(trade.out_trade_no))).rejects.toMatchObject({ code: 'WECHAT_TRADE_INVALID', retryable: false })
    }
    expect(await open(async () => signedWechatResponse(wechatTrade({ trade_state: 'NOTPAY' }))).query(String(trade.out_trade_no))).toMatchObject({ state: 'waiting', exists: true })
    expect(await open(async () => signedWechatResponse(wechatTrade({ trade_state: 'CLOSED' }))).query(String(trade.out_trade_no))).toMatchObject({ state: 'closed' })
  })

  test('business codes distinguish missing orders, authentication failures, transient errors and close races', async () => {
    expect(await open(async () => errorResponse('ORDER_NOT_EXIST', 404)).query('P123456')).toEqual({ state: 'waiting', exists: false })
    await expect(open(async () => errorResponse('NOT_FOUND', 404)).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_NOT_FOUND' })
    for (const [code, status, retryable] of [['SIGN_ERROR', 401, false], ['PARAM_ERROR', 400, false], ['SYSTEM_ERROR', 500, true], ['FREQUENCY_LIMITED', 429, true]] as const) {
      await expect(open(async () => errorResponse(code, status)).query('P123456')).rejects.toMatchObject({ code: `WECHAT_${code}`, retryable })
    }
    for (const code of ['ORDERPAID', 'ORDER_PAID', 'TRADE_ERROR']) expect(await open(async () => errorResponse(code, 403)).withdraw('P123456')).toBe('recheck')
    for (const code of ['ORDER_CLOSED', 'ORDER_NOT_EXIST']) expect(await open(async () => errorResponse(code, 400)).withdraw('P123456')).toBe('closed')
    await expect(open(async () => errorResponse('PARAM_ERROR', 400)).withdraw('P123456')).rejects.toMatchObject({ code: 'WECHAT_PARAM_ERROR' })
    expect(await open(async () => signedWechatResponse({}, 204)).withdraw('P123456')).toBe('closed')
  })

  test('successful responses including 204 must verify and be fresh; signature probes and unsigned success are rejected', async () => {
    for (const status of [200, 204]) {
      await expect(open(async () => new Response(status === 204 ? null : '{}', { status })).withdraw('P123456')).rejects.toMatchObject({ code: 'WECHAT_RESPONSE_SIGNATURE_INVALID', retryable: true })
    }
    for (const patch of [{ 'wechatpay-signature': 'WECHATPAY/SIGNTEST/garbage' }, { 'wechatpay-timestamp': 'garbage' }, { 'wechatpay-serial': 'PUB_KEY_ID_9999' }]) {
      await expect(open(async () => new Response('{}', { headers: { ...signedWechatHeaders('{}'), ...patch } })).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_RESPONSE_SIGNATURE_INVALID' })
    }
    await expect(open(async () => new Response('{}', { headers: signedWechatHeaders('{}', { now: wechatNow - 301_000 }) })).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_RESPONSE_SIGNATURE_INVALID' })
  })

  test('authenticates and decrypts success callbacks before returning a payable trade', () => {
    const session = open()
    const valid = wechatNotification(wechatTrade())
    expect(session.parseNotification(valid.body, valid.headers)).toMatchObject({ tradeNo: wechatTrade().out_trade_no, eventId: 'evt-wx-1', trade: { state: 'paid', paidAmountMinor: 3990 } })
    expect(() => session.parseNotification(valid.body + ' ', valid.headers)).toThrow('NOTIFY_SIGNATURE_INVALID')
    expect(() => session.parseNotification(valid.body, {})).toThrow('NOTIFY_SIGNATURE_INVALID')
    for (const patch of [{ mchid: 'other' }, { appid: 'other' }, { trade_state: 'NOTPAY' }]) {
      const bad = wechatNotification(wechatTrade(patch))
      expect(() => session.parseNotification(bad.body, bad.headers)).toThrow()
    }
    for (const patch of [{ event_type: 'REFUND.SUCCESS' }, { resource: { algorithm: 'bad' } }]) {
      const bad = wechatNotification(wechatTrade(), patch)
      expect(() => session.parseNotification(bad.body, bad.headers)).toThrow('WECHAT_NOTIFY_INVALID')
    }
    const wrongKeySession = new WechatPayGateway({ now: () => wechatNow }).open({ environment: 'production', config: wechatConfig, secret: { ...wechatSecret, apiV3Key: '1'.repeat(32) } })
    expect(() => wrongKeySession.parseNotification(valid.body, valid.headers)).toThrow('WECHAT_NOTIFY_DECRYPT_FAILED')
    expect(session.acknowledge(true)).toBe('')
    expect(JSON.parse(session.acknowledge(false))).toHaveProperty('code', 'FAIL')
  })

  test('configuration rejects sandbox, invalid API keys and incomplete callbacks, and retains provider-specific fields', () => {
    const input = { provider: 'wechat_pay', name: '微信支付', environment: 'production', config: wechatConfig, secret: wechatSecret }
    expect(SavePaymentMethodSchema.parse(input)).toMatchObject({ provider: 'wechat_pay', config: wechatConfig, secret: { platformKeyId: wechatSecret.platformKeyId } })
    expect(SavePaymentMethodSchema.safeParse({ ...input, environment: 'sandbox' }).success).toBe(false)
    for (const notifyUrl of ['', 'http://mina.example/notify', 'https://mina.example/notify?a=b']) expect(SavePaymentMethodSchema.safeParse({ ...input, config: { ...wechatConfig, notifyUrl } }).success).toBe(false)
    expect(SavePaymentMethodSchema.safeParse({ ...input, secret: { ...wechatSecret, apiV3Key: '中'.repeat(32) } }).success).toBe(false)
    const view = PaymentMethodViewSchema.parse({ id: 'pm1', ...input, enabled: false, secrets: { merchantPrivateKey: true, merchantCertificateSerialNumber: true, apiV3Key: true, platformPublicKey: true, platformKeyId: true }, status: 'untested', notifyPath: '/api/payments/notify/wechat_pay', position: 0, revision: 1, createdAt: new Date(wechatNow).toISOString(), updatedAt: new Date(wechatNow).toISOString() })
    expect(view.config).toHaveProperty('mchId', wechatConfig.mchId)
    expect(view).not.toHaveProperty('secret')
    const gateway = new WechatPayGateway()
    expect(() => gateway.open({ environment: 'sandbox', config: wechatConfig, secret: wechatSecret })).toThrow('WECHAT_SANDBOX_UNSUPPORTED')
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    expect(() => gateway.validateSecret({ ...wechatSecret, platformPublicKey: ec.publicKey.export({ type: 'spki', format: 'pem' }).toString() })).toThrow('PAYMENT_METHOD_KEY_INVALID')
  })

  test('the connection query accepts only a missing-order business result, never a generic 404', async () => {
    await expect(open(async () => errorResponse('ORDER_NOT_EXIST', 404)).test()).resolves.toBeUndefined()
    await expect(open(async () => errorResponse('SIGN_ERROR', 401)).test()).rejects.toMatchObject({ code: 'WECHAT_SIGN_ERROR' })
    await expect(open(async () => new Response('missing', { status: 404 })).test()).rejects.toMatchObject({ code: 'WECHAT_HTTP_404' })
  })
})

import { describe, expect, it } from 'bun:test'
import { createCipheriv, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import type { OpsTransaction } from '../src/ops/commands.ts'
import { PaymentGatewayError, type TradeState } from '../src/payments/gateway.ts'
import { PaymentMethods, type PaymentMethodReader } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import {
  WechatClient, decryptWechatResource, verifyWechatMessage, verifyWechatSignature, wechatSignatureMessage,
  type WechatFetch,
} from '../src/payments/wechat/client.ts'
import { WechatGateway, createWechatConfig } from '../src/payments/wechat/gateway.ts'
import {
  bare, keyPair, merchant, platform, selfSignedCertificate, signedWechatHeaders, signedWechatResponse,
  wechatCredential, wechatMerchantId, wechatNotification, wechatNow, wechatServer, wechatTradePayload,
} from './wechat-fixture.ts'

const notifyUrl = 'https://cloud.example.test/v1/payments/notify/wechat'
const configSchema = createWechatConfig(() => wechatNow)
const paidTrade: TradeState = {
  state: 'paid',
  providerTradeId: '4200000000000001',
  paidAmountMinor: 3990n,
  currency: 'CNY',
  paidAt: '2026-10-16T04:00:00.000Z',
  providerState: 'SUCCESS',
}

function open(fetch: WechatFetch = async () => signedWechatResponse({}), patch: object = {}, callbackUrl = notifyUrl) {
  const gateway = new WechatGateway({ fetch, now: () => wechatNow })
  return gateway.open(gateway.configSchema.parse({ ...wechatCredential, merchant_id: wechatMerchantId, ...patch }), callbackUrl)
}

function trade(patch: object = {}) {
  return {
    tradeNo: 'P20261016040000123456789012',
    amountMinor: 3990n,
    currency: 'CNY' as const,
    description: '会员 · 专业版',
    expiresAt: new Date(wechatNow + 15 * 60_000),
    ...patch,
  }
}

const errorResponse = (code: string, status: number) => signedWechatResponse({ code, message: code }, status)

function unreachableObject<T extends object>(message: string): T {
  return new Proxy({} as T, {
    get() {
      throw new Error(message)
    },
  })
}

describe('protocol', () => {
  it('verifies canonical signed strings and rejects WECHATPAY/SIGNTEST probes', () => {
    const keys = keyPair()
    const message = wechatSignatureMessage('POST', '/v1/payments/notify/wechat', '1791950400', 'nonce', '{"id":"evt"}')
    const signature = createSign('RSA-SHA256').update(message, 'utf8').sign(keys.privateKey, 'base64')
    expect(verifyWechatSignature(message, signature, keys.publicKey)).toBe(true)
    expect(verifyWechatSignature(`${message}x`, signature, keys.publicKey)).toBe(false)
    expect(verifyWechatSignature(message, `WECHATPAY/SIGNTEST/${signature}`, keys.publicKey)).toBe(false)
  })

  it('checks key serial, 5-minute freshness, and case-insensitive headers without throwing on unusual header values', () => {
    const body = '{"ok":true}'
    const lower = signedWechatHeaders(body)
    const mixed = {
      'Wechatpay-Serial': lower['wechatpay-serial']!,
      'Wechatpay-Timestamp': lower['wechatpay-timestamp']!,
      'Wechatpay-Nonce': lower['wechatpay-nonce']!,
      'Wechatpay-Signature': lower['wechatpay-signature']!,
      'X-Untrusted': '中文-non-latin1',
    }
    expect(verifyWechatMessage(body, mixed, platform.publicKey, wechatCredential.platform_key_id, wechatNow)).toBe(true)
    expect(verifyWechatMessage(body, lower, platform.publicKey, wechatCredential.platform_key_id, wechatNow + 300_000)).toBe(true)
    expect(verifyWechatMessage(body, lower, platform.publicKey, wechatCredential.platform_key_id, wechatNow + 301_000)).toBe(false)
  })

  it('decrypts API v3 AES-256-GCM callback resources and separates malformed envelopes from bad keys', () => {
    const key = wechatCredential.api_v3_key
    const nonce = '0123456789ab'
    const aad = 'transaction'
    const plaintext = { out_trade_no: 'P123456', trade_state: 'SUCCESS', transaction_id: 'WX1', amount: { total: 3990 } }
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'utf8'), Buffer.from(nonce, 'utf8'))
    cipher.setAAD(Buffer.from(aad, 'utf8'))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64')
    expect(decryptWechatResource({ algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce, associated_data: aad }, key)).toEqual(plaintext)
    expect(() => decryptWechatResource({ algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce: 'short' }, key)).toThrow('NOTIFY_INVALID')
    expect(() => decryptWechatResource({ algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce, associated_data: aad }, '1'.repeat(32)))
      .toThrow('NOTIFY_DECRYPT_FAILED')
  })

  it('signs outgoing requests with mchid and serial_no and verifies platform-signed responses', async () => {
    const server = wechatServer(() => ({ json: { code_url: 'weixin://wxpay/bizpayurl?pr=test' } }))
    const client = new WechatClient({
      mchId: wechatMerchantId,
      merchantPrivateKey: merchant.privateKey,
      merchantCertificateSerialNumber: wechatCredential.certificate_serial_number,
      platformKey: platform.publicKey,
      platformKeyId: wechatCredential.platform_key_id,
      fetch: server.fetch,
      now: () => wechatNow,
    })
    const response = await client.request('POST', '/v3/pay/transactions/native', { appid: wechatCredential.app_id })
    expect(response.json.code_url).toBe('weixin://wxpay/bizpayurl?pr=test')
    expect(server.calls[0]?.headers.get('wechatpay-serial')).toBe(wechatCredential.platform_key_id)
  })
})

describe('trades', () => {
  it('creates an in-app Native QR code in fen with RFC3339 expiry, callback URL, and UTF-8 byte-safe truncation', async () => {
    const server = wechatServer(() => ({ json: { code_url: 'weixin://wxpay/bizpayurl?pr=abc' } }))
    const result = await open(server.fetch).create(trade({ description: '会员🚀'.repeat(40) }))
    expect(result).toEqual({ checkout: { kind: 'qr', content: 'weixin://wxpay/bizpayurl?pr=abc' } })
    const sent = server.calls[0]
    expect(sent?.url).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/native')
    expect(sent?.body).toMatchObject({
      appid: wechatCredential.app_id,
      mchid: wechatMerchantId,
      out_trade_no: 'P20261016040000123456789012',
      notify_url: notifyUrl,
      time_expire: '2026-10-16T04:15:00+00:00',
      amount: { total: 3990, currency: 'CNY' },
    })
    const sentDescription = String(sent?.body?.description)
    expect(Buffer.byteLength(sentDescription, 'utf8')).toBeLessThanOrEqual(127)
    expect(sentDescription).not.toContain('\uFFFD')
  })

  it('refuses expired trades, out-of-range bigint amounts, invalid trade numbers, and unsafe callback URLs before calling WeChat', async () => {
    const server = wechatServer(() => ({ json: { code_url: 'weixin://wxpay/bizpayurl?pr=abc' } }))
    const session = open(server.fetch)
    await expect(session.create(trade({ expiresAt: new Date(wechatNow) }))).rejects.toMatchObject({
      code: 'WECHAT_TRADE_EXPIRED', retryable: false,
    })
    for (const amountMinor of [0n, -1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
      await expect(session.create(trade({ amountMinor }))).rejects.toMatchObject({
        code: 'WECHAT_AMOUNT_INVALID', retryable: false,
      })
    }
    for (const bad of [{ tradeNo: 'short' }, { tradeNo: 'bad/slash' }, { description: '   ' }]) {
      await expect(session.create(trade(bad))).rejects.toMatchObject({
        code: 'WECHAT_TRADE_INVALID', retryable: false,
      })
    }
    for (const badUrl of ['', 'http://cloud.example.test/v1/payments/notify/wechat', `${notifyUrl}?x=1`, `${notifyUrl}#frag`]) {
      expect(() => open(server.fetch, {}, badUrl)).toThrow('WECHAT_NOTIFY_URL_INVALID')
    }
    expect(() => open(server.fetch, {}, 'http://127.0.0.1:3100/v1/payments/notify/wechat')).not.toThrow()
    expect(server.calls).toHaveLength(0)
  })

  it('queries missing, waiting, paid (including coupons), and closed trades while enforcing merchant/app/order invariants', async () => {
    const tradeNo = 'P20261016040000123456789012'
    const query = (answer: Response | { status?: number; json?: Record<string, unknown> }) =>
      open(wechatServer(() => answer).fetch).query(tradeNo)

    expect(await query(errorResponse('ORDER_NOT_EXIST', 404))).toEqual({ state: 'waiting', exists: false })
    await expect(query(errorResponse('NOT_FOUND', 404))).rejects.toMatchObject({ code: 'WECHAT_NOT_FOUND', retryable: false })
    expect(await query({ json: wechatTradePayload() })).toEqual(paidTrade)

    const { trade_type: _, ...unscanned } = wechatTradePayload({ trade_state: 'NOTPAY' })
    expect(await query({ json: unscanned })).toEqual({ state: 'waiting', exists: true, providerState: 'NOTPAY' })
    expect(await query({ json: wechatTradePayload({ trade_state: 'CLOSED' }) }))
      .toEqual({ state: 'closed', providerState: 'CLOSED', providerTradeId: '4200000000000001' })

    for (const patch of [
      { mchid: '1900000002' },
      { appid: 'wx0000000000000000' },
      { out_trade_no: 'P20261016040000999999999999' },
      { trade_type: 'JSAPI' },
      { amount: { total: 3990, currency: 'USD' } },
      { trade_type: undefined },
    ]) {
      await expect(query({ json: wechatTradePayload(patch) })).rejects.toMatchObject({
        code: 'WECHAT_TRADE_INVALID', retryable: false,
      })
    }
    await expect(query({ json: wechatTradePayload({ trade_state: 'FUTURE_STATE' }) })).rejects.toMatchObject({
      code: 'WECHAT_TRADE_INVALID', retryable: true,
    })
  })

  it('requires fresh platform signatures on 200 and 204 responses and accepts unsigned gateway errors only as errors', async () => {
    for (const status of [200, 204]) {
      const server = wechatServer(() => ({ status, json: {} }), { signer: null })
      await expect(open(server.fetch).withdraw('P123456')).rejects.toMatchObject({
        code: 'WECHAT_RESPONSE_SIGNATURE_INVALID', retryable: true,
      })
    }
    for (const patch of [
      { 'wechatpay-signature': 'WECHATPAY/SIGNTEST/probe' },
      { 'wechatpay-timestamp': 'invalid' },
      { 'wechatpay-serial': 'PUB_KEY_ID_9999' },
    ]) {
      const fetch: WechatFetch = async () => new Response('{}', { headers: { ...signedWechatHeaders('{}'), ...patch } })
      await expect(open(fetch).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_RESPONSE_SIGNATURE_INVALID' })
    }
    const stale: WechatFetch = async () => new Response('{}', { headers: signedWechatHeaders('{}', { now: wechatNow - 301_000 }) })
    await expect(open(stale).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_RESPONSE_SIGNATURE_INVALID' })
    const wrongSigner = wechatServer(() => ({ json: wechatTradePayload() }), { signer: keyPair().privateKey })
    await expect(open(wrongSigner.fetch).query('P20261016040000123456789012')).rejects.toMatchObject({
      code: 'WECHAT_RESPONSE_SIGNATURE_INVALID',
    })
    const unsignedGatewayError: WechatFetch = async () =>
      new Response(JSON.stringify({ code: 'SIGN_ERROR', message: 'bad sign' }), { status: 401 })
    await expect(open(unsignedGatewayError).query('P123456')).rejects.toMatchObject({ code: 'WECHAT_SIGN_ERROR', retryable: false })
  })

  it('marks busy, unreachable, and unreadable upstream responses as retryable without echoing raw bodies', async () => {
    const answers: WechatFetch[] = [
      async () => errorResponse('SYSTEM_ERROR', 500),
      async () => errorResponse('FREQUENCY_LIMITED', 429),
      async () => { throw new Error('private-transport-secret') },
      async () => new Response('private-upstream-html', { status: 502 }),
      async () => new Response('private-body', { status: 200, headers: signedWechatHeaders('private-body') }),
    ]
    for (const fetch of answers) {
      const error = await open(fetch).query('P123456').catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(PaymentGatewayError)
      expect(error).toMatchObject({ retryable: true })
      expect(String(error)).not.toContain('private-')
    }
  })

  it('closes unpaid or missing orders and returns recheck on close/payment races', async () => {
    expect(await open(wechatServer(() => ({ status: 204 })).fetch).withdraw('P123456')).toBe('closed')
    for (const [code, status] of [['ORDER_CLOSED', 400], ['ORDERCLOSED', 400], ['ORDER_NOT_EXIST', 404]] as const) {
      expect(await open(async () => errorResponse(code, status)).withdraw('P123456')).toBe('closed')
    }
    for (const code of ['ORDERPAID', 'ORDER_PAID', 'USERPAYING', 'TRADE_ERROR']) {
      expect(await open(async () => errorResponse(code, 403)).withdraw('P123456')).toBe('recheck')
    }
    await expect(open(async () => errorResponse('PARAM_ERROR', 400)).withdraw('P123456')).rejects.toMatchObject({
      code: 'WECHAT_PARAM_ERROR', retryable: false,
    })
  })
})

describe('notifications', () => {
  const session = open()

  it('verifies headers and decrypts TRANSACTION.SUCCESS callbacks into bigint paid trades', () => {
    const valid = wechatNotification(wechatTradePayload())
    expect(session.parseNotification(valid.body, valid.headers)).toEqual({
      tradeNo: 'P20261016040000123456789012',
      eventId: 'evt-wx-1',
      trade: paidTrade,
    })
  })

  it('rejects forged signatures, wrong API v3 keys, another merchant or app, and non-paid payloads with NOTIFY_* codes', () => {
    const valid = wechatNotification(wechatTradePayload())
    for (const [body, headers] of [
      [`${valid.body} `, valid.headers],
      [valid.body, {}],
      [valid.body, signedWechatHeaders(valid.body, { signer: merchant.privateKey })],
    ] as const) {
      expect(() => session.parseNotification(body, headers)).toThrow('NOTIFY_SIGNATURE_INVALID')
    }

    const wrongKey = wechatNotification(wechatTradePayload(), {}, { apiV3Key: '9'.repeat(32) })
    expect(() => session.parseNotification(wrongKey.body, wrongKey.headers)).toThrow('NOTIFY_DECRYPT_FAILED')

    for (const patch of [{ mchid: '1900000002' }, { appid: 'wx0000000000000000' }]) {
      const foreign = wechatNotification(wechatTradePayload(patch))
      expect(() => session.parseNotification(foreign.body, foreign.headers)).toThrow('NOTIFY_MERCHANT_MISMATCH')
    }

    for (const bad of [
      wechatNotification(wechatTradePayload({ trade_state: 'NOTPAY' })),
      wechatNotification(wechatTradePayload({ trade_type: 'JSAPI' })),
      wechatNotification(wechatTradePayload(), { event_type: 'REFUND.SUCCESS' }),
      wechatNotification(wechatTradePayload(), { id: '' }),
      wechatNotification(wechatTradePayload(), { resource: { algorithm: 'bad', original_type: 'transaction' } }),
    ]) {
      expect(() => session.parseNotification(bad.body, bad.headers)).toThrow('NOTIFY_INVALID')
    }
  })

  it('returns callback acknowledgements compatible with Fetch Response and WeChat Pay v3', () => {
    const gateway = new WechatGateway()
    const ok = gateway.acknowledge(true)
    const fail = gateway.acknowledge(false)
    expect(ok).toEqual({ status: 200, body: '', contentType: 'text/plain' })
    expect(new Response(ok.body, { status: ok.status, headers: { 'content-type': ok.contentType } }).status).toBe(200)
    expect(fail.status).toBe(500)
    expect(fail.contentType).toBe('application/json')
    expect(JSON.parse(fail.body)).toMatchObject({ code: 'FAIL' })
  })
})

describe('configuration', () => {
  it('accepts PEM and bare RSA-2048 keys, public-key mode, and X.509 platform certificates while naming invalid fields', async () => {
    const field = (patch: object) =>
      configSchema.safeParse({ ...wechatCredential, merchant_id: wechatMerchantId, ...patch }).error?.issues[0]?.path[0]

    const privatePem = merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const publicPem = platform.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    for (const private_key of [bare(merchant.privateKey, 'pkcs8'), bare(merchant.privateKey, 'pkcs1'), privatePem]) {
      expect(field({ private_key })).toBeUndefined()
    }
    expect(field({ platform_public_key: publicPem })).toBeUndefined()
    expect(field({ environment: 'production' })).toBeUndefined()
    expect(field({ environment: 'sandbox' })).toBe('environment')
    expect(field({ private_key: 'not-a-key' })).toBe('private_key')
    expect(field({ platform_public_key: privatePem })).toBe('platform_public_key')
    expect(field({ api_v3_key: '中'.repeat(32) })).toBe('api_v3_key')
    expect(field({ merchant_id: 'wx-merchant' })).toBe('merchant_id')
    expect(field({ app_id: '2021000001' })).toBe('app_id')
    expect(field({ certificate_serial_number: 'XYZ' })).toBe('certificate_serial_number')
    expect(field({ platform_key_id: '0123456789ABCDEF' })).toBe('platform_key_id')

    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    expect(field({ platform_public_key: ec.publicKey.export({ type: 'spki', format: 'pem' }).toString() }))
      .toBe('platform_public_key')

    const serialHex = '1A2B3C4D5E6F77889900AABBCCDDEEFF'
    const validCert = selfSignedCertificate(platform, serialHex, wechatNow - 60_000, wechatNow + 60_000)
    expect(field({ platform_public_key: validCert, platform_key_id: serialHex.toLowerCase() })).toBeUndefined()
    expect(field({ platform_public_key: validCert, platform_key_id: 'AABBCCDDEEFF00112233445566778899' })).toBe('platform_key_id')

    const expiredCert = selfSignedCertificate(platform, serialHex, wechatNow - 120_000, wechatNow - 1_000)
    expect(field({ platform_public_key: expiredCert, platform_key_id: serialHex })).toBe('platform_public_key')

    const server = wechatServer(() => ({ json: wechatTradePayload() }), { keyId: serialHex })
    const certSession = open(server.fetch, { platform_public_key: validCert, platform_key_id: serialHex.toLowerCase() })
    await expect(certSession.query('P20261016040000123456789012')).resolves.toEqual(paidTrade)
  })

  it('integrates with PaymentMethods without falling back to a simulation and rejects expired stored certificates', async () => {
    const ring = new Map([['1', randomBytes(32)]])
    const secrets = new SecretBox('1', ring)
    const serialHex = '1A2B3C4D5E6F77889900AABBCCDDEEFF'
    const validCert = selfSignedCertificate(platform, serialHex, wechatNow - 60_000, wechatNow + 60_000)
    const credentials = new Map<string, object>([
      ['wx-ok', { ...wechatCredential, platform_public_key: validCert, platform_key_id: serialHex }],
      ['wx-sandbox', { ...wechatCredential, environment: 'sandbox' }],
      ['wx-bad-key', { ...wechatCredential, api_v3_key: 'short' }],
    ])
    const neverTx = unreachableObject<OpsTransaction>('must reject before writing')

    const unconfigured = new PaymentMethods({ gateways: {}, credentials, secrets, publicBaseUrl: 'https://cloud.example.test' })
    await expect(unconfigured.put(neverTx, 'wx', {
      expected_version: '0', enabled: true, provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wx-ok',
    })).rejects.toMatchObject({ code: 'HUA_PAYMENT_UNAVAILABLE', field: 'provider' })

    const server = wechatServer(() => ({ json: { code_url: 'weixin://wxpay/bizpayurl?pr=ok' } }), { keyId: serialHex })
    const makeMethods = (clock: number) => new PaymentMethods({
      gateways: { wechat: new WechatGateway({ fetch: server.fetch, now: () => clock }) },
      credentials,
      secrets,
      publicBaseUrl: 'https://cloud.example.test',
    })
    const methods = makeMethods(wechatNow)

    await expect(methods.put(neverTx, 'wx', {
      expected_version: '0', enabled: true, provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'missing',
    })).rejects.toMatchObject({ code: 'HUA_PAYMENT_UNAVAILABLE', field: 'key_ref' })
    await expect(methods.put(neverTx, 'wx', {
      expected_version: '0', enabled: true, provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wx-sandbox',
    })).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST', field: 'environment' })
    await expect(methods.put(neverTx, 'wx', {
      expected_version: '0', enabled: true, provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wx-bad-key',
    })).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST', field: 'api_v3_key' })

    const rowId = uuidv7()
    const parsedConfig = configSchema.parse({
      ...wechatCredential, merchant_id: wechatMerchantId, platform_public_key: validCert, platform_key_id: serialHex,
    })
    const sealed = secrets.seal(
      JSON.stringify(parsedConfig),
      JSON.stringify(['payments.method.v1', rowId, 'wechat', wechatMerchantId]),
    )
    const reader: PaymentMethodReader = {
      execute: async () => [{
        id: rowId,
        provider: 'wechat',
        merchant_id: wechatMerchantId,
        key_version: sealed.keyVersion,
        config_ciphertext: sealed.ciphertext,
      }],
    }

    const session = await methods.open(reader, rowId)
    expect(await session.create(trade())).toEqual({ checkout: { kind: 'qr', content: 'weixin://wxpay/bizpayurl?pr=ok' } })
    expect(server.calls[0]?.body?.notify_url).toBe('https://cloud.example.test/v1/payments/notify/wechat')

    await expect(makeMethods(wechatNow + 120_000).open(reader, rowId)).rejects.toMatchObject({
      code: 'HUA_PAYMENT_UNAVAILABLE',
    })
  })
})

import { describe, expect, it } from 'bun:test'
import { alipayTimestamp, parseAlipayTime, rawJsonMember, signingContent, type AlipayFetch } from '../src/payments/alipay/client.ts'
import { AlipayGateway, alipayConfig, formatMinorAmount, parseMinorAmount } from '../src/payments/alipay/gateway.ts'
import { PaymentGatewayError, type TradeState } from '../src/payments/gateway.ts'
import { alipay, alipayServer, app, bare, credential, keyPair, merchant_id, signedNotification } from './alipay-fixture.ts'

const now = Date.UTC(2026, 9, 13, 4, 0, 0)
const notifyUrl = 'https://cloud.example.test/v1/payments/notify/alipay'
const success = { code: '10000', msg: 'Success' }
const missing = { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
const paid = { ...success, trade_status: 'TRADE_SUCCESS', trade_no: '2026101322001', total_amount: '39.90', send_pay_date: '2026-10-13 12:01:02' }
const paidTrade: TradeState = {
  state: 'paid', providerTradeId: '2026101322001', paidAmountMinor: 3990n, currency: 'CNY',
  paidAt: '2026-10-13T04:01:02.000Z', providerState: 'TRADE_SUCCESS',
}

function open(fetch: AlipayFetch, environment: 'production' | 'sandbox' = 'sandbox') {
  const gateway = new AlipayGateway({ fetch, now: () => now })
  return gateway.open(alipayConfig.parse({ ...credential, environment, merchant_id }), notifyUrl)
}

function trade(patch: object = {}) {
  return {
    tradeNo: 'P1', amountMinor: 3990n, currency: 'CNY' as const, description: '会员 · 专业版',
    expiresAt: new Date(now + 15 * 60_000), ...patch,
  }
}

describe('protocol', () => {
  it('sorts signed parameters and skips empty values and the signature', () => {
    expect(signingContent({ b: '2', a: '1', sign: 'x', empty: '', none: undefined })).toBe('a=1&b=2')
    expect(signingContent({ sign_type: 'RSA2', a: '1', sign: 'x' }, ['sign', 'sign_type'])).toBe('a=1')
  })

  it('uses Beijing wall-clock time', () => {
    expect(alipayTimestamp(Date.UTC(2026, 9, 13, 16, 30, 5))).toBe('2026-10-14 00:30:05')
    expect(parseAlipayTime('2026-10-14 00:30:05')).toBe('2026-10-13T16:30:05.000Z')
    expect(parseAlipayTime('yesterday')).toBeUndefined()
  })

  it('takes the raw response node byte for byte, including braces inside strings', () => {
    const text = '{"a_response":{ "msg":"}{\\"x","n":{"k":1}},"sign":"s"}'
    expect(rawJsonMember(text, 'a_response')).toBe('{ "msg":"}{\\"x","n":{"k":1}}')
    expect(rawJsonMember(text, 'missing')).toBeUndefined()
  })

  it('converts between fen and yuan without rounding', () => {
    for (const [minor, yuan] of [[1n, '0.01'], [3990n, '39.90'], [10_000_000_000n, '100000000.00']] as const) {
      expect(formatMinorAmount(minor)).toBe(yuan)
      expect(parseMinorAmount(yuan)).toBe(minor)
    }
    expect(parseMinorAmount('5')).toBe(500n)
    for (const invalid of ['', '-1', '1.234', '1e3', ' 1']) expect(parseMinorAmount(invalid)).toBeUndefined()
  })
})

describe('trades', () => {
  it('creates an in-app QR code with the yuan amount, a relative timeout and the callback address', async () => {
    const server = alipayServer(() => ({ ...success, qr_code: 'https://qr.alipay.com/abc' }))
    expect(await open(server.fetch).create(trade())).toEqual({ checkout: { kind: 'qr', content: 'https://qr.alipay.com/abc' } })
    expect(server.calls[0]).toMatchObject({
      url: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do?charset=utf-8', method: 'alipay.trade.precreate',
      biz: { out_trade_no: 'P1', total_amount: '39.90', timeout_express: '15m', product_code: 'FACE_TO_FACE_PAYMENT' },
      params: { app_id: credential.app_id, notify_url: notifyUrl, timestamp: '2026-10-13 12:00:00' },
    })
    await open(server.fetch, 'production').create(trade())
    expect(server.calls[1]?.url).toStartWith('https://openapi.alipay.com/')
  })

  it('refuses expired trades and unsupported amounts before calling Alipay', async () => {
    const server = alipayServer(() => success)
    const session = open(server.fetch)
    await expect(session.create(trade({ expiresAt: new Date(now) }))).rejects.toMatchObject({ code: 'ALIPAY_TRADE_EXPIRED' })
    for (const amountMinor of [0n, 10_000_000_001n]) {
      await expect(session.create(trade({ amountMinor }))).rejects.toMatchObject({ code: 'ALIPAY_AMOUNT_INVALID' })
    }
    expect(server.calls).toHaveLength(0)
  })

  it('reads an unscanned code as waiting, and paid and closed trades with their facts', async () => {
    const query = (answer: Record<string, unknown>) => open(alipayServer(() => answer).fetch).query('P1')
    expect(await query(missing)).toEqual({ state: 'waiting', exists: false })
    expect(await query({ ...success, trade_status: 'WAIT_BUYER_PAY' })).toMatchObject({ state: 'waiting', exists: true })
    expect(await query({ ...paid, buyer_logon_id: 'abc***@example.com' })).toEqual(paidTrade)
    expect(await query({ ...success, trade_status: 'TRADE_CLOSED', trade_no: '1' }))
      .toEqual({ state: 'closed', providerState: 'TRADE_CLOSED', providerTradeId: '1' })
    await expect(query({ ...success, trade_status: 'NEW' })).rejects.toMatchObject({ code: 'ALIPAY_TRADE_STATUS_UNKNOWN' })
    await expect(query({ ...paid, total_amount: '39.9000' })).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_INVALID' })
    await expect(query({ ...paid, trans_currency: 'USD' })).rejects.toMatchObject({ code: 'ALIPAY_CURRENCY_MISMATCH' })
    await expect(query({ ...paid, out_trade_no: 'P2' })).rejects.toMatchObject({ code: 'ALIPAY_TRADE_MISMATCH' })
  })

  it('refuses answers signed by anyone else and unsigned successes, but reads unsigned refusals', async () => {
    const query = (answer: Record<string, unknown>, signer: Parameters<typeof alipayServer>[1]) =>
      open(alipayServer(() => answer, signer).fetch).query('P1')
    await expect(query(paid, keyPair().privateKey)).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_SIGNATURE_INVALID', retryable: false })
    await expect(query(paid, null)).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_UNSIGNED' })
    await expect(query({ code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-signature' }, null))
      .rejects.toMatchObject({ code: 'isv.invalid-signature', retryable: false })
  })

  it('marks busy, unreachable and unreadable providers as retryable without quoting the response', async () => {
    const answers: AlipayFetch[] = [
      alipayServer(() => ({ code: '20000', msg: 'Service Currently Unavailable', sub_code: 'isp.unknow-error' })).fetch,
      async () => { throw new Error('offline') },
      async () => new Response('', { status: 502 }),
      async () => new Response('private-body'),
    ]
    for (const fetch of answers) {
      const error = await open(fetch).query('P1').catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(PaymentGatewayError)
      expect(error).toMatchObject({ retryable: true })
      expect(String(error)).not.toContain('private-body')
    }
  })

  it('closes an existing trade, cancels an unscanned code and reports a payment that won the race', async () => {
    async function withdraw(close: Record<string, unknown>, cancel: Record<string, unknown> = {}) {
      const server = alipayServer(call => call.method === 'alipay.trade.close' ? close : cancel)
      const outcome = await open(server.fetch).withdraw('P1')
      return [outcome, ...server.calls.map(call => call.method)]
    }
    expect(await withdraw({ ...success, out_trade_no: undefined })).toEqual(['closed', 'alipay.trade.close'])
    expect(await withdraw(missing, { ...success, retry_flag: 'N', action: 'close' })).toEqual(['closed', 'alipay.trade.close', 'alipay.trade.cancel'])
    expect((await withdraw(missing, { ...success, retry_flag: 'N', action: 'refund' }))[0]).toBe('refunded')
    expect(await withdraw({ ...missing, sub_code: 'ACQ.TRADE_STATUS_ERROR' })).toEqual(['recheck', 'alipay.trade.close'])
    await expect(withdraw(missing, { ...success, retry_flag: 'Y' })).rejects.toMatchObject({ retryable: true })
  })
})

describe('notifications', () => {
  const session = open(async () => new Response(''))
  const params = {
    app_id: credential.app_id, seller_id: merchant_id, notify_id: 'n-1', out_trade_no: 'P1', trade_no: '2026101322001',
    trade_status: 'TRADE_SUCCESS', total_amount: '39.90', gmt_payment: '2026-10-13 12:01:02', charset: 'utf-8', subject: '会员 & 加购',
  }

  it('reads the trade after verifying every parameter', () => {
    expect(session.parseNotification(signedNotification(params), {})).toMatchObject({ tradeNo: 'P1', eventId: 'n-1', trade: paidTrade })
    const { notify_id: _, ...anonymous } = params
    const first = session.parseNotification(signedNotification(anonymous), {})
    expect(first.eventId).toStartWith('fact:')
    expect(session.parseNotification(signedNotification(anonymous), {}).eventId).toBe(first.eventId)
    expect(session.parseNotification(signedNotification({ ...anonymous, total_amount: '1.00' }), {}).eventId).not.toBe(first.eventId)
  })

  it('rejects forged and altered bodies, and signed trades of another app or merchant', () => {
    const altered = new URLSearchParams(signedNotification(params))
    altered.set('total_amount', '0.01')
    for (const body of ['', new URLSearchParams(params).toString(), altered.toString(), signedNotification(params, app.privateKey)]) {
      expect(() => session.parseNotification(body, {})).toThrow('NOTIFY_SIGNATURE_INVALID')
    }
    const { seller_id: _, ...anonymous } = params
    for (const other of [{ ...params, app_id: '2021000000000002' }, { ...params, seller_id: '2088000000000002' }, anonymous]) {
      expect(() => session.parseNotification(signedNotification(other), {})).toThrow('NOTIFY_MERCHANT_MISMATCH')
    }
  })

  it('answers in the format Alipay expects', () => {
    const gateway = new AlipayGateway()
    expect(gateway.acknowledge(true)).toMatchObject({ status: 200, body: 'success' })
    expect(gateway.acknowledge(false)).toMatchObject({ status: 500, body: 'fail' })
  })
})

it('accepts PEM and bare keys in PKCS#8 or PKCS#1 and names the unreadable field', () => {
  const field = (patch: object) => alipayConfig.safeParse({ ...credential, merchant_id, ...patch }).error?.issues[0]?.path[0]
  const pem = app.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  for (const private_key of [bare(app.privateKey, 'pkcs8'), bare(app.privateKey, 'pkcs1'), pem]) {
    expect(field({ private_key })).toBeUndefined()
  }
  expect(field({ private_key: 'not-a-key' })).toBe('private_key')
  expect(field({ alipay_public_key: pem })).toBe('alipay_public_key')
  expect(field({ alipay_public_key: alipay.publicKey.export({ type: 'spki', format: 'pem' }).toString() })).toBeUndefined()
  expect(field({ merchant_id: 'merchant' })).toBe('merchant_id')
})

it('refuses sandbox channels when the sandbox is not allowed', () => {
  const channel = (environment: 'production' | 'sandbox') => ({ ...credential, merchant_id, environment })
  const { configSchema } = new AlipayGateway({ sandbox: false })
  expect(configSchema.safeParse(channel('sandbox')).success).toBe(false)
  expect(configSchema.safeParse(channel('production')).success).toBe(true)
  expect(new AlipayGateway().configSchema.safeParse(channel('sandbox')).success).toBe(true)
})

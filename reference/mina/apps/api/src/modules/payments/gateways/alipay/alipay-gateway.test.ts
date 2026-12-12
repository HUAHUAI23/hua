import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync, type KeyObject } from 'node:crypto'

import { PaymentGatewayError } from '../../payment-gateway'
import { alipayTimestamp, parseAlipayTime, rawJsonMember, rsa2Sign, rsa2Verify, signingContent } from './alipay-client'
import { AlipayGateway } from './alipay-gateway'

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
const app = pair()
const alipay = pair()
const der = (key: KeyObject, type: 'pkcs8' | 'pkcs1' | 'spki') => (key.export({ type, format: 'der' } as Parameters<KeyObject['export']>[0]) as Buffer).toString('base64')
const APP_ID = '2021000000000001'

interface Call { method: string; biz: Record<string, unknown>; params: Record<string, string> }

/** Answers like the Alipay gateway: checks our signature, signs its own answer over the raw node. */
const fakeAlipay = (answer: (call: Call) => Record<string, unknown>, options: { signAnswers?: boolean; signer?: KeyObject } = {}) => {
  const calls: Call[] = []
  const fetch = async (_url: string, init: RequestInit) => {
    const params = Object.fromEntries(new URLSearchParams(String(init.body)))
    expect(rsa2Verify(signingContent(params), params.sign!, app.publicKey)).toBe(true)
    const call = { method: params.method!, biz: JSON.parse(params.biz_content!) as Record<string, unknown>, params }
    calls.push(call)
    // Alipay writes the node verbatim; keep a space and unicode in it to prove we verify raw bytes.
    const node = JSON.stringify(answer(call)).replace('{', '{ ')
    const sign = options.signAnswers === false ? '' : `,"sign":"${rsa2Sign(node, options.signer ?? alipay.privateKey)}"`
    return new Response(`{"${call.method.replaceAll('.', '_')}_response":${node}${sign}}`)
  }
  return { calls, fetch }
}

const open = (fetch: (url: string, init: RequestInit) => Promise<Response>, config: Record<string, unknown> = {}) =>
  new AlipayGateway({ fetch, now: () => Date.UTC(2026, 9, 13, 4, 0, 0) }).open({
    environment: 'sandbox',
    config: { appId: APP_ID, qrExpiresMinutes: 15, ...config },
    // The key tool's bare Base64, PKCS#1 for the private key as "non-Java" users paste it.
    secret: { privateKey: der(app.privateKey, 'pkcs1'), alipayPublicKey: der(alipay.publicKey, 'spki') },
  })

describe('Alipay protocol', () => {
  test('signing content sorts parameters and skips empty ones and the signature', () => {
    expect(signingContent({ b: '2', a: '1', sign: 'x', empty: '', none: undefined })).toBe('a=1&b=2')
    expect(signingContent({ sign_type: 'RSA2', a: '1', sign: 'x' }, ['sign', 'sign_type'])).toBe('a=1')
  })

  test('times are Beijing wall-clock time', () => {
    expect(alipayTimestamp(Date.UTC(2026, 9, 13, 16, 30, 5))).toBe('2026-10-14 00:30:05')
    expect(parseAlipayTime('2026-10-14 00:30:05')).toBe('2026-10-13T16:30:05.000Z')
    expect(parseAlipayTime('yesterday')).toBeUndefined()
  })

  test('the raw response node is taken byte for byte, braces inside strings included', () => {
    const text = '{"a_response":{ "msg":"}{\\"x","n":{"k":1}},"sign":"s"}'
    expect(rawJsonMember(text, 'a_response')).toBe('{ "msg":"}{\\"x","n":{"k":1}}')
    expect(rawJsonMember(text, 'missing')).toBeUndefined()
  })
})

describe('AlipayGateway', () => {
  test('creates a face-to-face code with the amount in yuan and a relative timeout', async () => {
    const server = fakeAlipay(() => ({ code: '10000', msg: 'Success', out_trade_no: 'P1', qr_code: 'https://qr.alipay.com/abc' }))
    const session = open(server.fetch, { notifyUrl: 'https://mina.example/api/payments/notify/pm_1' })
    const { checkout } = await session.create({ tradeNo: 'P1', amountMinor: 3990, currency: 'CNY', description: '会员 · 专业版 · 30 天',
      expiresAt: new Date(Date.UTC(2026, 9, 13, 4, 15, 0)) })
    expect(checkout).toEqual({ kind: 'qr', content: 'https://qr.alipay.com/abc' })
    expect(server.calls[0]!.method).toBe('alipay.trade.precreate')
    expect(server.calls[0]!.biz).toMatchObject({ out_trade_no: 'P1', total_amount: '39.90', timeout_express: '15m', product_code: 'FACE_TO_FACE_PAYMENT' })
    expect(server.calls[0]!.params.notify_url).toBe('https://mina.example/api/payments/notify/pm_1')
    expect(server.calls[0]!.params.timestamp).toBe('2026-10-13 12:00:00')
  })

  test('a trade nobody scanned yet is waiting, not an error', async () => {
    const server = fakeAlipay(() => ({ code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST', sub_msg: '交易不存在' }))
    expect(await open(server.fetch).query('P1')).toEqual({ state: 'waiting', exists: false })
  })

  test('a paid trade reports the provider id, amount, payer and payment time', async () => {
    const server = fakeAlipay(() => ({ code: '10000', msg: 'Success', trade_status: 'TRADE_SUCCESS', trade_no: '2026101322001', out_trade_no: 'P1',
      total_amount: '39.90', buyer_logon_id: 'abc***@example.com', send_pay_date: '2026-10-13 12:01:02' }))
    expect(await open(server.fetch).query('P1')).toEqual({ state: 'paid', providerTradeId: '2026101322001', paidAmountMinor: 3990,
      payer: 'abc***@example.com', paidAt: '2026-10-13T04:01:02.000Z', providerState: 'TRADE_SUCCESS' })
  })

  test('an answer signed by anyone but Alipay is refused', async () => {
    const server = fakeAlipay(() => ({ code: '10000', msg: 'Success', trade_status: 'TRADE_SUCCESS', trade_no: 'x', total_amount: '1.00' }), { signer: pair().privateKey })
    await expect(open(server.fetch).query('P1')).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_SIGNATURE_INVALID', retryable: false })
  })

  test('an unsigned success is refused, an unsigned refusal is read', async () => {
    const success = fakeAlipay(() => ({ code: '10000', msg: 'Success', trade_status: 'WAIT_BUYER_PAY' }), { signAnswers: false })
    await expect(open(success.fetch).query('P1')).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_UNSIGNED' })
    const refusal = fakeAlipay(() => ({ code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-signature' }), { signAnswers: false })
    await expect(open(refusal.fetch).test()).rejects.toMatchObject({ code: 'isv.invalid-signature', retryable: false })
  })

  test('a busy provider is retryable', async () => {
    const server = fakeAlipay(() => ({ code: '20000', msg: 'Service Currently Unavailable', sub_code: 'isp.unknow-error' }))
    const error = await open(server.fetch).query('P1').catch(caught => caught as PaymentGatewayError)
    expect(error).toBeInstanceOf(PaymentGatewayError)
    expect(error).toMatchObject({ retryable: true })
  })

  test('withdrawing closes an existing trade, and cancels one nobody scanned so a later scan fails', async () => {
    const existing = fakeAlipay(() => ({ code: '10000', msg: 'Success' }))
    expect(await open(existing.fetch).withdraw('P1')).toBe('closed')
    expect(existing.calls.map(call => call.method)).toEqual(['alipay.trade.close'])

    const unscanned = fakeAlipay(call => call.method === 'alipay.trade.close'
      ? { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
      : { code: '10000', msg: 'Success', retry_flag: 'N', action: 'close' })
    expect(await open(unscanned.fetch).withdraw('P1')).toBe('closed')
    expect(unscanned.calls.map(call => call.method)).toEqual(['alipay.trade.close', 'alipay.trade.cancel'])

    const racedPayment = fakeAlipay(call => call.method === 'alipay.trade.close'
      ? { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
      : { code: '10000', msg: 'Success', retry_flag: 'N', action: 'refund' })
    expect(await open(racedPayment.fetch).withdraw('P1')).toBe('refunded')

    const paid = fakeAlipay(() => ({ code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_STATUS_ERROR' }))
    expect(await open(paid.fetch).withdraw('P1')).toBe('recheck')
  })

  test('a notification verifies over every parameter but sign and sign_type', () => {
    const params: Record<string, string> = {
      app_id: APP_ID, notify_id: 'n-1', notify_time: '2026-10-13 12:01:03', out_trade_no: 'P1', trade_no: '2026101322001',
      trade_status: 'TRADE_SUCCESS', total_amount: '39.90', gmt_payment: '2026-10-13 12:01:02', buyer_logon_id: 'abc***@example.com', charset: 'utf-8',
    }
    params.sign = rsa2Sign(signingContent(params), alipay.privateKey)
    params.sign_type = 'RSA2'
    const session = open(async () => new Response(''))
    expect(session.parseNotification(new URLSearchParams(params).toString())).toEqual({
      tradeNo: 'P1', eventId: 'n-1',
      trade: { state: 'paid', providerTradeId: '2026101322001', paidAmountMinor: 3990, payer: 'abc***@example.com', paidAt: '2026-10-13T04:01:02.000Z', providerState: 'TRADE_SUCCESS' },
    })
    expect(() => session.parseNotification(new URLSearchParams({ ...params, total_amount: '0.01' }).toString())).toThrow('NOTIFY_SIGNATURE_INVALID')
    expect(() => session.parseNotification(new URLSearchParams({ ...params, app_id: '2021000000000002' }).toString())).toThrow('NOTIFY_SIGNATURE_INVALID')
    expect(session.acknowledge(true)).toBe('success')
  })

  test('keys are accepted as PEM or bare Base64, PKCS#8 or PKCS#1, and refused when unreadable', () => {
    const gateway = new AlipayGateway()
    for (const privateKey of [der(app.privateKey, 'pkcs8'), der(app.privateKey, 'pkcs1'), app.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()]) {
      expect(() => gateway.validateSecret({ privateKey, alipayPublicKey: der(alipay.publicKey, 'spki') })).not.toThrow()
    }
    expect(gateway.keyPreview({ privateKey: der(app.privateKey, 'pkcs8'), alipayPublicKey: '' })).toBe(gateway.keyPreview({ privateKey: der(app.privateKey, 'pkcs1'), alipayPublicKey: '' }))
    expect(() => gateway.validateSecret({ privateKey: 'not-a-key'.repeat(10), alipayPublicKey: der(alipay.publicKey, 'spki') })).toThrow(PaymentGatewayError)
  })
})

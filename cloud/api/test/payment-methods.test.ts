import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import type { PaymentProvider } from '../src/payments/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { WechatGateway } from '../src/payments/wechat/gateway.ts'
import { alipayServer, credential, merchant_id, signedNotification } from './alipay-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'
import {
  platform, selfSignedCertificate, wechatCredential, wechatMerchantId, wechatNotification, wechatNow, wechatServer,
  wechatTradePayload,
} from './wechat-fixture.ts'

const keys = new Map([['1', randomBytes(32)], ['2', randomBytes(32)]])
const certSerial = '1A2B3C4D5E6F77889900AABBCCDDEEFF'
const expiringCert = selfSignedCertificate(platform, certSerial, wechatNow - 60_000, wechatNow + 60_000)
const credentials = new Map<string, object>([
  ['first', credential],
  ['second', { ...credential, app_id: '2021000000000002' }],
  ['broken', { ...credential, private_key: 'private-broken' }],
  ['wechat-first', wechatCredential],
  ['wechat-cert', { ...wechatCredential, platform_public_key: expiringCert, platform_key_id: certSerial }],
  ['wechat-sandbox', { ...wechatCredential, environment: 'sandbox' }],
  ['wechat-bad-v3', { ...wechatCredential, api_v3_key: 'private-short-v3' }],
])

function setup(
  db: CloudDatabase,
  options: { active?: string; ring?: ReadonlyMap<string, Uint8Array>; now?: number; includeWechat?: boolean } = {},
) {
  const { active = '1', ring = keys, now = wechatNow, includeWechat = true } = options
  const alipayMissing = alipayServer(call => call.method === 'alipay.trade.precreate'
    ? { code: '10000', msg: 'Success', qr_code: 'https://qr.alipay.com/bax-test' }
    : { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' })
  const wxServer = wechatServer(call => call.path === '/v3/pay/transactions/native'
    ? { json: { code_url: 'weixin://wxpay/bizpayurl?pr=wx-test' } }
    : { status: 404, json: { code: 'ORDER_NOT_EXIST', message: 'ORDER_NOT_EXIST' } }, { now })
  const methods = new PaymentMethods({
    gateways: {
      alipay: new AlipayGateway({ fetch: alipayMissing.fetch, now: () => now }),
      ...(includeWechat && { wechat: new WechatGateway({ fetch: wxServer.fetch, now: () => now }) }),
    },
    credentials,
    secrets: new SecretBox(active, ring),
    publicBaseUrl: 'https://cloud.example.test',
  })
  const id = uuidv7()
  const app = createAdminApp(db, async () => ({ id, role: 'finance' }), { putPaymentMethod: methods.put })
  const put = (expected_version: string, patch: object = {}, key = 'main') => app.request('/v1/admin/payment-methods/' + key, {
    method: 'PUT',
    headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, provider: 'alipay', merchant_id, key_ref: 'first', expected_version, ...patch }),
  }, { internal: true })
  return { methods, put, server: alipayMissing, wxServer }
}

it.skipIf(!hasPostgres)('keeps the merchant and keys of open payments across channel and encryption key changes', () => withDatabase(async db => {
  await upgrade(db)
  const { methods, put, server, wxServer } = setup(db)
  await expect(methods.current(db, 'alipay')).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
  await expect(methods.current(db, 'wechat')).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
  expect(await (await put('0')).json()).toEqual({ version: '1', enabled: true, provider: 'alipay' })
  const first = await methods.current(db, 'alipay')
  expect((await put('0')).status).toBe(409)
  expect((await put('1', { key_ref: 'second' })).status).toBe(200)
  const second = await methods.current(db, 'alipay')
  expect((await put('2', { enabled: false, key_ref: 'gone' })).status).toBe(200)
  await expect(methods.current(db, 'alipay')).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')

  expect(await (await put('0', { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-first' }, 'wx')).json())
    .toEqual({ version: '1', enabled: true, provider: 'wechat' })
  const wxFirst = await methods.current(db, 'wechat')
  expect((await put('1', { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-cert' }, 'wx')).status).toBe(200)
  const wxCert = await methods.current(db, 'wechat')

  for (const id of [first, second]) await (await methods.open(db, id)).query('P1')
  expect(server.calls.map(call => call.params.app_id)).toEqual([credential.app_id, '2021000000000002'])
  expect(await (await methods.open(db, wxFirst)).query('P123456')).toEqual({ state: 'waiting', exists: false })
  expect(wxServer.calls).toHaveLength(1)

  const rotated = setup(db, { active: '2' })
  expect(await (await rotated.methods.open(db, first)).query('P1')).toEqual({ state: 'waiting', exists: false })
  expect(await (await rotated.methods.open(db, wxFirst)).query('P123456')).toEqual({ state: 'waiting', exists: false })

  const afterExpiry = setup(db, { now: wechatNow + 120_000 })
  await expect(afterExpiry.methods.open(db, wxCert)).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')

  const lost = setup(db, { active: '2', ring: new Map([['2', randomBytes(32)]]) })
  await expect(lost.methods.open(db, first)).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
  await db.execute(sql`UPDATE payments.payment_methods SET merchant_id = '2088000000000002' WHERE id = ${second}`)
  await expect(methods.open(db, second)).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')

  const stored = JSON.stringify([
    await db.execute(sql`SELECT m.*, encode(config_ciphertext, 'escape') AS bytes FROM payments.payment_methods m`),
    await db.execute(sql`SELECT * FROM ops.platform_settings`), await db.execute(sql`SELECT * FROM ops.admin_audit_events`),
  ])
  for (const secret of [
    credential.private_key, credential.alipay_public_key, credential.app_id,
    wechatCredential.private_key, wechatCredential.api_v3_key, wechatCredential.platform_public_key, wechatCredential.app_id,
  ]) {
    expect(stored).not.toContain(secret)
  }
}))

it.skipIf(!hasPostgres)('names the missing or invalid input and writes nothing, never simulating a channel', () => withDatabase(async db => {
  await upgrade(db)
  const { methods, put } = setup(db, { includeWechat: false })
  const withWechat = setup(db)
  const cases = [
    [put, { key_ref: 'private-missing' }, 503, 'HUA_PAYMENT_UNAVAILABLE', 'key_ref'],
    [put, { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-first' }, 503, 'HUA_PAYMENT_UNAVAILABLE', 'provider'],
    [withWechat.put, { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'private-wx-missing' }, 503, 'HUA_PAYMENT_UNAVAILABLE', 'key_ref'],
    [put, { provider: 'fake' }, 400, 'HUA_API_BAD_REQUEST', 'provider'],
    [put, { key_ref: 'broken' }, 400, 'HUA_API_BAD_REQUEST', 'private_key'],
    [put, { merchant_id: 'private-merchant' }, 400, 'HUA_API_BAD_REQUEST', 'merchant_id'],
    [withWechat.put, { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-sandbox' }, 400, 'HUA_API_BAD_REQUEST', 'environment'],
    [withWechat.put, { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-bad-v3' }, 400, 'HUA_API_BAD_REQUEST', 'api_v3_key'],
    [withWechat.put, { provider: 'wechat', merchant_id: 'private-wx-mch', key_ref: 'wechat-first' }, 400, 'HUA_API_BAD_REQUEST', 'merchant_id'],
  ] as const
  for (const [send, patch, status, code, field] of cases) {
    const response = await send('0', patch)
    const body = await response.text()
    expect(response.status).toBe(status)
    expect(JSON.parse(body)).toMatchObject({ code, details: { field } })
    expect(body).not.toContain('private-')
  }
  expect(await db.execute(sql`SELECT * FROM payments.payment_methods`)).toHaveLength(0)
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(0)
  await expect(methods.open(db, uuidv7())).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
}))

it.skipIf(!hasPostgres)('enables one channel per provider under concurrent changes', () => withDatabase(async db => {
  await upgrade(db)
  const { put } = setup(db)
  const channels = await Promise.all([put('0', {}, 'a'), put('0', {}, 'b')])
  expect(channels.map(response => response.status).sort()).toEqual([200, 409])
  const loser = channels[0]!.status === 409 ? 'a' : 'b'
  expect(await channels.find(response => response.status === 409)!.json())
    .toMatchObject({ code: 'HUA_PAYMENT_METHOD_CONFLICT', details: { field: 'provider' } })
  expect((await put('1', { enabled: false }, loser === 'a' ? 'b' : 'a')).status).toBe(200)
  const versions = await Promise.all([put('0', {}, loser), put('0', {}, loser)])
  expect(versions.map(response => response.status).sort()).toEqual([200, 409])
  expect(await db.execute(sql`SELECT * FROM payments.payment_methods WHERE enabled`)).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('settles Alipay and WeChat Pay through the same GatewaySession and PostgreSQL payment tables', () => withDatabase(async db => {
  await upgrade(db)
  const { methods, put } = setup(db)
  expect((await put('0', {}, 'alipay-main')).status).toBe(200)
  expect((await put('0', { provider: 'wechat', merchant_id: wechatMerchantId, key_ref: 'wechat-first' }, 'wechat-main')).status).toBe(200)

  async function runSharedFlow(
    provider: PaymentProvider,
    tradeNo: string,
    notification: { body: string; headers: Record<string, string> },
  ) {
    const methodId = await methods.current(db, provider)
    const paymentId = uuidv7()
    const expiresAt = new Date(wechatNow + 15 * 60_000)
    await db.execute(sql`
      INSERT INTO payments.payments
        (id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor, currency, description, expires_at)
      VALUES
        (${paymentId}, ${tradeNo}, ${uuidv7()}, 'membership_order', ${uuidv7()}, ${methodId}, ${provider}, 3990, 'CNY', '会员', ${expiresAt.toISOString()})`)

    const session = await methods.open(db, methodId)
    const { checkout } = await session.create({
      tradeNo, amountMinor: 3990n, currency: 'CNY', description: '会员', expiresAt,
    })
    await db.execute(sql`
      UPDATE payments.payments SET status = 'pending', checkout = ${JSON.stringify(checkout)}::jsonb WHERE id = ${paymentId}`)

    for (const _repeat of [1, 2]) {
      const verified = session.parseNotification(notification.body, notification.headers)
      await db.transaction(async tx => {
        const inserted = await tx.execute(sql`
          INSERT INTO payments.payment_events (id, payment_id, provider, event_id, kind, source, provider_state)
          VALUES (${uuidv7()}, ${paymentId}, ${provider}, ${verified.eventId}, 'notified', 'notify', ${verified.trade.providerState ?? null})
          ON CONFLICT (provider, event_id, kind) DO NOTHING RETURNING id`)
        if (!inserted.length || verified.trade.state !== 'paid') return
        await tx.execute(sql`
          UPDATE payments.payments
          SET status = 'succeeded',
              provider_trade_id = ${verified.trade.providerTradeId},
              paid_amount_minor = ${String(verified.trade.paidAmountMinor)},
              paid_at = ${verified.trade.paidAt ?? new Date(wechatNow).toISOString()}
          WHERE id = ${paymentId} AND amount_minor = ${String(verified.trade.paidAmountMinor)}`)
      })
    }
    return paymentId
  }

  const alipayId = await runSharedFlow('alipay', 'P20261016ALIPAY01', {
    body: signedNotification({
      app_id: credential.app_id, seller_id: merchant_id, notify_id: 'ali-evt-1',
      out_trade_no: 'P20261016ALIPAY01', trade_no: '2026101622001', trade_status: 'TRADE_SUCCESS',
      total_amount: '39.90', gmt_payment: '2026-10-16 12:00:00',
    }),
    headers: {},
  })
  const wechatId = await runSharedFlow(
    'wechat',
    'P20261016WECHAT01',
    wechatNotification(wechatTradePayload({ out_trade_no: 'P20261016WECHAT01' })),
  )

  const rows = await db.execute<{ id: string; provider: string; status: string; paid_amount_minor: string; checkout: { kind: string; content: string } }>(sql`
    SELECT id, provider, status, paid_amount_minor::text AS paid_amount_minor, checkout
    FROM payments.payments WHERE id IN (${alipayId}, ${wechatId}) ORDER BY provider`)
  expect([...rows]).toEqual([
    { id: alipayId, provider: 'alipay', status: 'succeeded', paid_amount_minor: '3990', checkout: { kind: 'qr', content: 'https://qr.alipay.com/bax-test' } },
    { id: wechatId, provider: 'wechat', status: 'succeeded', paid_amount_minor: '3990', checkout: { kind: 'qr', content: 'weixin://wxpay/bizpayurl?pr=wx-test' } },
  ])
  expect(await db.execute(sql`SELECT * FROM payments.payment_events`)).toHaveLength(2)
}))

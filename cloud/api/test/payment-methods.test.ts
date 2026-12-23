import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { alipayServer, credential, merchant_id } from './alipay-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const keys = new Map([['1', randomBytes(32)], ['2', randomBytes(32)]])
const credentials = new Map<string, object>([
  ['first', credential],
  ['second', { ...credential, app_id: '2021000000000002' }],
  ['broken', { ...credential, private_key: 'private-broken' }],
])

function setup(db: CloudDatabase, active = '1', ring: ReadonlyMap<string, Uint8Array> = keys) {
  const server = alipayServer(() => ({ code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }))
  const methods = new PaymentMethods({
    gateways: { alipay: new AlipayGateway({ fetch: server.fetch }) }, credentials,
    secrets: new SecretBox(active, ring), publicBaseUrl: 'https://cloud.example.test',
  })
  const id = uuidv7()
  const app = createAdminApp(db, async () => ({ id, role: 'finance' }), { putPaymentMethod: methods.put })
  const put = (expected_version: string, patch: object = {}, key = 'main') => app.request('/v1/admin/payment-methods/' + key, {
    method: 'PUT',
    headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, provider: 'alipay', merchant_id, key_ref: 'first', expected_version, ...patch }),
  }, { internal: true })
  return { methods, put, server }
}

it.skipIf(!hasPostgres)('keeps the merchant and keys of open payments across channel and encryption key changes', () => withDatabase(async db => {
  await upgrade(db)
  const { methods, put, server } = setup(db)
  await expect(methods.current(db, 'alipay')).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
  expect(await (await put('0')).json()).toEqual({ version: '1', enabled: true, provider: 'alipay' })
  const first = await methods.current(db, 'alipay')
  expect((await put('0')).status).toBe(409)
  expect((await put('1', { key_ref: 'second' })).status).toBe(200)
  const second = await methods.current(db, 'alipay')
  expect((await put('2', { enabled: false, key_ref: 'gone' })).status).toBe(200)
  await expect(methods.current(db, 'alipay')).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')

  for (const id of [first, second]) await (await methods.open(db, id)).query('P1')
  expect(server.calls.map(call => call.params.app_id)).toEqual([credential.app_id, '2021000000000002'])
  const rotated = setup(db, '2')
  expect(await (await rotated.methods.open(db, first)).query('P1')).toEqual({ state: 'waiting', exists: false })
  const lost = setup(db, '2', new Map([['2', randomBytes(32)]]))
  await expect(lost.methods.open(db, first)).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')
  await db.execute(sql`UPDATE payments.payment_methods SET merchant_id = '2088000000000002' WHERE id = ${second}`)
  await expect(methods.open(db, second)).rejects.toThrow('HUA_PAYMENT_UNAVAILABLE')

  const stored = JSON.stringify([
    await db.execute(sql`SELECT m.*, encode(config_ciphertext, 'escape') AS bytes FROM payments.payment_methods m`),
    await db.execute(sql`SELECT * FROM ops.platform_settings`), await db.execute(sql`SELECT * FROM ops.admin_audit_events`),
  ])
  for (const secret of [credential.private_key, credential.alipay_public_key, credential.app_id]) expect(stored).not.toContain(secret)
}))

it.skipIf(!hasPostgres)('names the missing or invalid input and writes nothing, never simulating a channel', () => withDatabase(async db => {
  await upgrade(db)
  const { methods, put } = setup(db)
  const cases = [
    [{ key_ref: 'private-missing' }, 503, 'HUA_PAYMENT_UNAVAILABLE', 'key_ref'],
    [{ provider: 'wechat' }, 503, 'HUA_PAYMENT_UNAVAILABLE', 'provider'],
    [{ provider: 'fake' }, 400, 'HUA_API_BAD_REQUEST', 'provider'],
    [{ key_ref: 'broken' }, 400, 'HUA_API_BAD_REQUEST', 'private_key'],
    [{ merchant_id: 'private-merchant' }, 400, 'HUA_API_BAD_REQUEST', 'merchant_id'],
  ] as const
  for (const [patch, status, code, field] of cases) {
    const response = await put('0', patch)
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

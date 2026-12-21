import assert from 'node:assert/strict'
import { expect, it } from 'bun:test'
import { SmsService, type SmsProvider } from '../src/auth/sms.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { authEvents, authRateLimits, smsChallenges } from '../src/db/schema.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const request = { phone: '+12025550123', purpose: 'register', captcha: 'valid' } as const
const ip = '192.0.2.1'

function fixture(db: CloudDatabase) {
  const now = new Date('2026-12-14T00:00:00Z')
  const deliveries: { phone: string; code: string }[] = []
  const provider: SmsProvider = {
    verifyCaptcha: async token => token === 'valid',
    async send(phone, code) { deliveries.push({ phone, code }) },
  }
  const sms = new SmsService(db, provider, crypto.getRandomValues(new Uint8Array(32)), () => new Date(now))
  return { sms, deliveries, provider, now }
}

it.skipIf(!hasPostgres)('reserves one send per phone and purpose, including concurrent first requests', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, deliveries, now } = fixture(db)
  const send = () => sms.send(request, ip)
  const results = await Promise.allSettled([send(), send()])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(deliveries).toHaveLength(1)
  assert(deliveries[0])
  expect(deliveries[0].phone).toBe(request.phone)
  expect(deliveries[0].code).toMatch(/^\d{6}$/)
  const [row] = await db.select().from(smsChallenges)
  assert(row)
  expect(row.codeHash).not.toBe(deliveries[0].code)
  expect(row.expiresAt.getTime() - now.getTime()).toBe(300_000)
  const stored = JSON.stringify([row, await db.select().from(authRateLimits), await db.select().from(authEvents)])
  expect(stored).not.toContain(request.phone)
  expect(stored).not.toContain(ip)
  await sms.send({ ...request, purpose: 'login' }, ip)
  now.setTime(now.getTime() + 59_999)
  await expect(send()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 })
  now.setTime(now.getTime() + 1)
  await send()
  const live = (await db.select().from(smsChallenges)).filter(item => !item.consumedAt)
  expect(live.map(item => item.purpose).sort()).toEqual(['login', 'register'])
  expect(live.some(item => item.id === row.id)).toBe(false)
}))

it.skipIf(!hasPostgres)('rejects invalid inputs and keeps failed deliveries unusable', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, deliveries, provider } = fixture(db)
  await expect(sms.send({ ...request, phone: 'invalid' }, ip)).rejects.toMatchObject({ status: 400 })
  await expect(sms.send({ ...request, captcha: 'wrong' }, ip)).rejects.toMatchObject({ status: 400 })
  expect(deliveries).toHaveLength(0)
  provider.send = async phone => { throw new Error(phone) }
  await expect(sms.send(request, ip)).rejects.toMatchObject({ status: 503, code: 'HUA_AUTH_SMS_UNAVAILABLE' })
  expect(await db.select().from(smsChallenges)).toHaveLength(0)
  await expect(sms.send(request, ip)).rejects.toMatchObject({ status: 429 })
}))

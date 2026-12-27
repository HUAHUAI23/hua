import assert from 'node:assert/strict'
import { uuidv7 } from '@hua/ids'
import { eq, sql } from 'drizzle-orm'
import { expect, it } from 'bun:test'
import { PostgresAuthRepository } from '../src/auth/postgres-repository.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { clientHeaders, confirmAndExchange, device, startBrowserLogin } from './auth-contract.ts'
import { createAuthApp, createAuthFixture, RouteRepository } from './auth-fixture.ts'
import { registerBySms } from './cloud-contract.ts'
import { SmsService, type SmsProvider } from '../src/auth/sms.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, authEvents, authRateLimits, registrationIpBlocks, smsChallenges, users } from '../src/db/schema.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const request = { phone: '+12025550123', purpose: 'register', captcha: 'test' } as const
const ip = '192.0.2.1'

function fixture(db: CloudDatabase) {
  const now = new Date('2026-12-14T00:00:00Z')
  const deliveries: { phone: string; code: string }[] = []
  const provider: SmsProvider = {
    verifyCaptcha: async token => token === 'test',
    async send(phone, code) { deliveries.push({ phone, code }) },
  }
  const sms = new SmsService(db, provider, crypto.getRandomValues(new Uint8Array(32)), () => new Date(now))
  return { sms, deliveries, provider, now }
}

it.skipIf(!hasPostgres)('shares one cooldown per phone across purposes, including concurrent first requests', () => withDatabase(async db => {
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
  await expect(sms.send({ ...request, purpose: 'login' }, ip)).rejects.toMatchObject({ status: 429 })
  now.setTime(now.getTime() + 59_999)
  await expect(send()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 })
  now.setTime(now.getTime() + 1)
  await send()
  const live = (await db.select().from(smsChallenges)).filter(item => !item.consumedAt)
  expect(live.map(item => item.purpose)).toEqual(['register'])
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

async function issue(f: ReturnType<typeof fixture>, purpose: 'login' | 'register' = 'register') {
  const { challenge_id } = await f.sms.send({ ...request, purpose }, ip)
  const delivery = f.deliveries.at(-1)
  assert(delivery)
  return { challenge_id, code: delivery.code, confirm_registration: true }
}

it.skipIf(!hasPostgres)('requires consent and consumes registration once under concurrent verification', () => withDatabase(async db => {
  await upgrade(db)
  const f = fixture(db)
  const input = await issue(f)
  const verify = () => f.sms.verify(input, ip)
  await expect(f.sms.verify({ ...input, confirm_registration: false }, ip)).rejects.toMatchObject({ status: 400 })
  expect(await db.select().from(users)).toHaveLength(0)
  const results = await Promise.allSettled([verify(), verify()])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  await expect(verify()).rejects.toMatchObject({ status: 401 })
  const registered = await db.select().from(users)
  expect(registered).toHaveLength(1)
  const [user] = registered
  assert(user)
  expect(user.email).toBeNull()
  expect(user.phoneEncrypted).toStartWith('v1.')
  expect(await db.select().from(accounts)).toMatchObject([{ ownerUserId: user.id, kind: 'personal', membershipTier: 'free' }])
  f.now.setTime(f.now.getTime() + 60_000)
  const login = await issue(f, 'login')
  expect(await f.sms.verify(login, ip)).toEqual({ userId: user.id })
  await expect(f.sms.verify(login, ip)).rejects.toMatchObject({ status: 401 })
  f.now.setTime(f.now.getTime() + 60_000)
  await expect(f.sms.verify(await issue(f), ip)).rejects.toMatchObject({ status: 400 })
  expect(await db.select().from(accounts)).toHaveLength(1)
  await db.update(accounts).set({ status: 'disabled' }).where(eq(accounts.ownerUserId, user.id))
  f.now.setTime(f.now.getTime() + 60_000)
  await expect(f.sms.verify(await issue(f, 'login'), ip)).rejects.toMatchObject({ status: 401 })
}))

it.skipIf(!hasPostgres)('locks after five failures and rejects expired challenges and login-only registration', () => withDatabase(async db => {
  await upgrade(db)
  const f = fixture(db)
  const input = await issue(f)
  const wrong = { ...input, code: input.code === '000000' ? '000001' : '000000' }
  const failures = await Promise.allSettled(Array.from({ length: 5 }, () => f.sms.verify(wrong, ip)))
  expect(failures.filter(r => r.status === 'rejected' && r.reason.status === 401)).toHaveLength(4)
  await expect(f.sms.verify(input, ip)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 300 })
  expect(await db.select().from(smsChallenges)).toMatchObject([{ attempts: 5 }])
  f.now.setTime(f.now.getTime() + 60_000)
  await expect(f.sms.verify(await issue(f, 'login'), ip)).rejects.toMatchObject({ status: 401 })
  f.now.setTime(f.now.getTime() + 60_000)
  const fresh = await issue(f)
  f.now.setTime(f.now.getTime() + 300_000)
  await expect(f.sms.verify(fresh, ip)).rejects.toMatchObject({ status: 401 })
  expect(await db.select().from(users)).toHaveLength(0)
}))

it.skipIf(!hasPostgres)('rechecks registration blocks and rolls back consumption if account creation fails', () => withDatabase(async db => {
  await upgrade(db)
  const f = fixture(db)
  const input = await issue(f)
  const [limit] = await db.select().from(authRateLimits).where(eq(authRateLimits.purpose, 'sms:request'))
  assert(limit)
  await db.insert(registrationIpBlocks).values({
    id: uuidv7(), ipHash: limit.subjectHash, expiresAt: new Date(f.now.getTime() + 1000),
  })
  await expect(f.sms.send(request, ip)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 })
  await expect(f.sms.verify(input, ip)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 1 })
  f.now.setTime(f.now.getTime() + 1000)
  await db.execute(sql`alter table identity.accounts add constraint simulate_failure check (false)`)
  await expect(f.sms.verify(input, ip)).rejects.toThrow()
  expect(await db.select().from(users)).toHaveLength(0)
  expect(await db.select().from(smsChallenges)).toMatchObject([{ consumedAt: null }])
  await db.execute(sql`alter table identity.accounts drop constraint simulate_failure`)
  expect(await f.sms.verify(input, ip)).toHaveProperty('userId')
}))

const Origin = 'https://cloud.example.test'
const post = (body: object, origin = Origin) => ({
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

it('does not enable a test code when SMS delivery is unconfigured', async () => {
  const { app } = createAuthFixture()
  const response = await app.request('/auth/sms/code', post(request))
  expect(response.status).toBe(503)
  expect(accountSchemas.ApiError.parse(await response.json()).code).toBe('HUA_AUTH_SMS_UNAVAILABLE')
})

it.skipIf(!hasPostgres)('runs the registration, browser consent and PKCE contract with simulated delivery', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, deliveries, now } = fixture(db)
  const { app } = createAuthApp(new PostgresAuthRepository(db), now, sms)
  const tokens = await registerBySms(app, () => {
    assert(deliveries[0])
    return deliveries[0].code
  })
  expect(deliveries).toHaveLength(1)
  const response = await app.request('/v1/me', {
    headers: { ...clientHeaders, Authorization: 'Bearer ' + tokens.access_token },
  })
  const profile = accountSchemas.CurrentAccount.parse(await response.json())
  expect(profile.membership.tier).toBe('free')
  expect(await db.select().from(accounts)).toMatchObject([{ id: profile.account.id, ownerUserId: profile.user.id }])
}))

it.skipIf(!hasPostgres)('signs the registered account back in through the browser SMS form and explicit device consent', () => withDatabase(async db => {
  await upgrade(db)
  const f = fixture(db)
  const registered = await f.sms.verify(await issue(f), ip)
  f.now.setTime(f.now.getTime() + 60_000)
  const { app } = createAuthApp(new PostgresAuthRepository(db), f.now, f.sms)
  const { post, user_code } = await startBrowserLogin(app)
  const sent = await post('/auth/sms/code', { ...request, purpose: 'login' })
  expect(sent.status).toBe(200)
  const html = await sent.text()
  const challenge_id = accountSchemas.VerifySms.shape.challenge_id.parse(html.match(/name="challenge_id" value="([^"]+)"/)?.[1])
  const delivery = f.deliveries[1]
  assert(delivery)
  const fields = { challenge_id, purpose: 'login', code: delivery.code }
  const login = await post('/auth/sms/verify', fields)
  expect((await post('/auth/sms/verify', fields)).status).toBe(401)
  const tokens = await confirmAndExchange(app, user_code, login)
  const me = await app.request('/v1/me', { headers: { ...clientHeaders, Authorization: 'Bearer ' + tokens.access_token } })
  const profile = accountSchemas.CurrentAccount.parse(await me.json())
  expect(profile.user.id).toBe(registered.userId)
  expect(await db.select().from(accounts)).toEqual([expect.objectContaining({ id: profile.account.id, ownerUserId: registered.userId })])
}))

it.skipIf(!hasPostgres)('checks origin, pending device and request fields and redacts provider errors', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, provider, now } = fixture(db)
  const { app } = createAuthApp(new PostgresAuthRepository(db), now, sms)
  for (const path of ['/auth/sms/code', '/auth/sms/verify']) {
    expect((await app.request(path, post({}, 'https://other.example.test'))).status).toBe(403)
    expect((await app.request(path, post({}))).status).toBe(400)
  }
  const invalidDevice = await app.request('/auth/sms/verify', post({
    challenge_id: uuidv7(), user_code: 'ABCD-EFGH', code: '000000', confirm_registration: true,
  }))
  expect(invalidDevice.status).toBe(410)
  expect(invalidDevice.headers.has('set-cookie')).toBe(false)
  provider.send = async (phone, code) => { throw new Error(phone + code) }
  const failed = await app.request('/auth/sms/code', post(request))
  expect(failed.status).toBe(503)
  expect(await failed.json()).toEqual({
    code: 'HUA_AUTH_SMS_UNAVAILABLE', message: 'SMS verification is temporarily unavailable', retryable: true,
  })
}))

it('uses the pending device for rate limits across distinct authorization attempts', async () => {
  const { app, auth, rateLimiter } = createAuthApp(new RouteRepository(), new Date(), {
    async send() { throw new Error('Unexpected delivery') },
    async verify() { throw new Error('Unexpected verification') },
  })
  const keys: string[] = []
  rateLimiter.consume = async key => {
    keys.push(key)
    return { allowed: false, retryAfterSeconds: 35 }
  }
  for (let i = 0; i < 2; i++) {
    const { user_code } = await auth.createDeviceAuthorization({
      pkceChallenge: 'a'.repeat(43),
      client: { deviceId: device.device_id, platform: device.platform, clientVersion: device.client_version },
    })
    const response = await app.request('/auth/sms/verify', post({ user_code, challenge_id: uuidv7(), code: '000000' }))
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('35')
    expect(accountSchemas.ApiError.parse(await response.json()).code).toBe('HUA_AUTH_RATE_LIMITED')
  }
  expect(keys).toEqual(Array(2).fill('sms:device:' + device.device_id))
})

it.skipIf(!hasPostgres)('a delayed delivery cannot invalidate the newer challenge', () => withDatabase(async db => {
  await upgrade(db)
  const f = fixture(db)
  const deliver = f.provider.send
  let latest: Awaited<ReturnType<typeof issue>> | undefined
  f.provider.send = async () => {
    f.provider.send = deliver
    f.now.setTime(f.now.getTime() + 60_000)
    latest = await issue(f)
  }
  await expect(f.sms.send(request, ip)).rejects.toMatchObject({ status: 503 })
  assert(latest)
  expect(await f.sms.verify(latest, ip)).toHaveProperty('userId')
  expect(await db.select().from(smsChallenges)).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('limits requests per IP before captcha and shares hourly quotas across purposes', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, deliveries, now } = fixture(db)
  for (let i = 0; i < 20; i++) {
    await expect(sms.send({ ...request, captcha: 'wrong' }, ip)).rejects.toMatchObject({ status: 400 })
  }
  await expect(sms.send(request, ip)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 600 })
  for (let i = 0; i < 10; i++) {
    await sms.send({ ...request, purpose: i % 2 ? 'login' : 'register' }, '192.0.2.2')
    now.setTime(now.getTime() + 60_000)
  }
  await expect(sms.send(request, '192.0.2.3')).rejects.toMatchObject({ status: 429, retryAfterSeconds: 3000 })
  expect(deliveries).toHaveLength(10)
}))

it.skipIf(!hasPostgres)('limits deliveries globally across numbers, addresses and purposes', () => withDatabase(async db => {
  await upgrade(db)
  const { sms, deliveries, now } = fixture(db)
  await sms.send(request, ip)
  await db.update(authRateLimits).set({ attempts: 100 }).where(eq(authRateLimits.purpose, 'sms:minute'))
  const send = () => sms.send({ ...request, phone: '+12025550124', purpose: 'login' }, '192.0.2.2')
  await expect(send()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 60 })
  now.setTime(now.getTime() + 60_000)
  await db.update(authRateLimits).set({ attempts: 10_000 }).where(eq(authRateLimits.purpose, 'sms:day'))
  await expect(send()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 86340 })
  expect(deliveries).toHaveLength(1)
}))

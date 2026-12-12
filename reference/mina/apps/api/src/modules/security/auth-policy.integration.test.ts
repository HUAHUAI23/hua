import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { AuthPolicy } from '@mina/contracts/modules/admin'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleSmsRepository } from '../accounts/sms/sms.drizzle-repository'
import { SmsService } from '../accounts/sms/sms.service'
import { DrizzleAuthPolicyRepository } from './auth-policy.drizzle-repository'
import { AuthPolicyService } from './auth-policy.service'
import { DrizzleSecurityRepository } from './security.drizzle-repository'
import { SecurityService } from './security.service'
import { AccountsService } from '../accounts/accounts.service'
import { FakeAccountsRepository } from '../../test/doubles/accounts/fake-accounts.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `auth_control_test_${crypto.randomUUID().replaceAll('-', '')}`
const actor = { userId: 'admin', role: 'admin' as const, accountId: 'account-admin' }
const ordinary = { ...actor, role: 'user' as const }
const secret = 'test-auth-secret-at-least-32-characters'
const defaults: AuthPolicy = {
  registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: false, smsLoginEnabled: true, smsRegistrationEnabled: true, captchaProvider: 'off',
  sms: { ttlSeconds: 300, cooldownSeconds: 60, maxAttempts: 5, phoneHourlyLimit: 5, phoneDailyLimit: 10, ipHourlyLimit: 20, ipDailyLimit: 100, globalDailyLimit: 1 },
  registrationIp: { limit: 3, windowMinutes: 60, blockMinutes: 1440 }, passwordLockout: { enabled: true, threshold: 3, windowMinutes: 15, durationMinutes: 15 },
}

describe.skipIf(!databaseUrl)('authentication administration with shared PostgreSQL state', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: DrizzleAuthPolicyRepository, policy: AuthPolicyService
  const newService = () => new AuthPolicyService(new DrizzleAuthPolicyRepository(db), defaults, { sms: true, altcha: true, aliyun: false }, secret)
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'sessions', 'auth_events', 'user_password_credentials', 'auth_rate_limits', 'sms_challenges', 'auth_settings', 'registration_ip_blocks'])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleAuthPolicyRepository(db); policy = newService()
    await client`INSERT INTO users (id, username, phone, status) VALUES ('admin', 'admin', '+8613900000001', 'active'), ('target', 'target', '+8613800138000', 'blocked')`
    await client`INSERT INTO user_password_credentials (user_id, password_hash, failed_login_count, locked_until) VALUES ('target', 'test-hash', 3, now() + interval '15 minutes')`
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() } })

  test('protects every administration operation and rejects unusable providers or all-disabled login', async () => {
    for (const operation of [() => policy.overview(ordinary), () => policy.user(ordinary, 'target'), () => policy.ip(ordinary, '203.0.113.1'), () => policy.resetUser(ordinary, 'target', { scope: 'phone', reason: 'test' }), () => policy.resetIp(ordinary, '203.0.113.1', 'test'), () => policy.update(ordinary, { policy: defaults, revision: 0, reason: 'test' })]) await expect(operation()).rejects.toMatchObject({ status: 403 })
    await expect(policy.update(actor, { policy: { ...defaults, captchaProvider: 'aliyun' }, revision: 0, reason: 'unconfigured' })).rejects.toMatchObject({ status: 400 })
    await expect(policy.update(actor, { policy: { ...defaults, passwordLoginEnabled: false, smsLoginEnabled: false }, revision: 0, reason: 'lockout' })).rejects.toThrow()
  })
  test('quota updates take effect in an already-running sender; concurrent edits use revisions and audit once', async () => {
    const smsRepository = new DrizzleSmsRepository(db)
    let sent = 0
    const sms = new SmsService(smsRepository, { async send() { sent++ } }, { ...defaults.sms, secret }, undefined, undefined, undefined, newService())
    await sms.sendCode({ phone: '+8613800138000', purpose: 'login' }, { ipAddress: '203.0.113.10' })
    await expect(sms.sendCode({ phone: '+8613800138001', purpose: 'login' }, { ipAddress: '203.0.113.11' })).rejects.toMatchObject({ status: 429 })
    const update = { policy: { ...defaults, sms: { ...defaults.sms, globalDailyLimit: 20 } }, revision: 0, reason: 'Increase site quota' }
    const results = await Promise.allSettled([policy.update(actor, update), newService().update(actor, update)])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await policy.overview(actor)).revision).toBe(1)
    await sms.sendCode({ phone: '+8613800138002', purpose: 'login' }, { ipAddress: '203.0.113.12' })
    expect(sent).toBe(2)
    expect((await policy.overview(actor)).recentChanges).toHaveLength(1)
    expect(JSON.stringify(await policy.publicConfig())).not.toContain(secret)
    expect((await repository.readPolicy())?.policy.sms.globalDailyLimit).toBe(20)
  })
  test('phone and password unlocks are scoped, preserve global quota and account bans, and audit transactionally', async () => {
    const before = (await policy.overview(actor)).globalUsage.count
    expect((await policy.user(actor, 'target')).limits.find(l => l.id === 'phone_cooldown')?.limited).toBe(true)
    await policy.resetUser(actor, 'target', { scope: 'phone', reason: 'User support verified request' })
    expect((await policy.user(actor, 'target')).limits.filter(l => l.id.startsWith('phone_')).every(l => l.count === 0)).toBe(true)
    expect((await policy.user(actor, 'target')).failedLoginCount).toBe(3)
    await policy.resetUser(actor, 'target', { scope: 'password', reason: 'Password recovery verified' })
    expect(await policy.user(actor, 'target')).toMatchObject({ failedLoginCount: 0, passwordLockedUntil: null })
    expect((await policy.overview(actor)).globalUsage.count).toBe(before)
    expect((await client`SELECT status FROM users WHERE id = 'target'`)[0]?.status).toBe('blocked')
  })
  test('IP unlock resets registration history cutoff without deleting audit events or immediately reblocking', async () => {
    const ip = '203.0.113.99'
    const securityRepo = new DrizzleSecurityRepository(db)
    const security = new SecurityService(securityRepo, { authLockout: defaults.passwordLockout, registrationIpRateLimit: defaults.registrationIp }, policy)
    for (let i = 0; i < 4; i++) await securityRepo.createAuthEvent({ id: `attempt-${i}`, kind: 'register_attempt', ipAddress: ip, timestamp: new Date(Date.now() - 5000).toISOString() })
    await expect(security.assertRegistrationAllowed({ ipAddress: ip })).rejects.toMatchObject({ status: 429 })
    expect((await policy.ip(actor, ip)).blockedUntil).not.toBeNull()
    const before = (await client`SELECT count(*) FROM auth_events WHERE kind = 'register_attempt'`)[0]?.count
    await policy.resetIp(actor, ip, 'Shared network reviewed')
    await security.assertRegistrationAllowed({ ipAddress: ip })
    expect((await policy.ip(actor, ip)).registrationAttempts).toBe(0)
    expect((await client`SELECT count(*) FROM auth_events WHERE kind = 'register_attempt'`)[0]?.count).toBe(before)
  })
  test('reducing a quota preserves prior usage, and parallel proof claims have one winner', async () => {
    const limits = new DrizzleSmsRepository(db)
    const now = new Date()
    await client`INSERT INTO auth_rate_limits (key, count, expires_at) VALUES ('test:quota', 800, now() + interval '1 hour')`
    expect((await limits.consumeRateLimit({ key: 'test:quota', limit: 100, windowSeconds: 3600 }, now)).allowed).toBe(false)
    expect((await client`SELECT count FROM auth_rate_limits WHERE key = 'test:quota'`)[0]?.count).toBe(800)
    expect((await limits.consumeRateLimit({ key: 'test:quota', limit: 1000, windowSeconds: 3600 }, now)).allowed).toBe(true)
    const claims = await Promise.all(Array.from({ length: 12 }, () => new DrizzleSmsRepository(db).consumeRateLimit({ key: 'test:proof', limit: 1, windowSeconds: 600 }, now)))
    expect(claims.filter(r => r.allowed)).toHaveLength(1)
  })
  test('saved login and registration switches override environment defaults in existing account services', async () => {
    const accounts = new AccountsService(new FakeAccountsRepository(), {}, undefined, undefined, {}, undefined, undefined, newService())
    const current = await policy.overview(actor)
    await policy.update(actor, { policy: { ...current.policy, passwordLoginEnabled: false, registrationEnabled: false }, revision: current.revision, reason: 'SMS-only closed registration' })
    expect(await accounts.getAuthConfig()).toMatchObject({ registrationEnabled: false, passwordLoginEnabled: false, smsLoginEnabled: true, passwordRegistrationEnabled: false, smsRegistrationEnabled: false })
    await expect(accounts.login({ identifier: 'admin', password: 'long-test-password' })).rejects.toMatchObject({ code: 'AUTH_METHOD_DISABLED' })
    await expect(accounts.registerWithSms({ phone: '+8613800138000', code: '123456', challengeId: crypto.randomUUID() })).rejects.toMatchObject({ code: 'REGISTRATION_DISABLED' })
  })
  test('IP lookups and resets canonicalize IPv6 and IPv4-mapped forms like the request limiter', async () => {
    const before = await policy.ip(actor, '203.0.113.10')
    expect(before.limits.find(l => l.id === 'ip_day')?.count).toBeGreaterThan(0)
    expect(await policy.ip(actor, '::ffff:203.0.113.10')).toEqual(before)
    await policy.resetIp(actor, '::ffff:cb00:710a', 'Mapped address reset')
    expect((await policy.ip(actor, '203.0.113.10')).limits.every(l => l.count === 0)).toBe(true)
    expect((await policy.ip(actor, '2001:0DB8:0000:0000:0000:0000:0000:0001')).ip).toBe('2001:db8::1')
  })
})

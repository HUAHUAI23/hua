import '../../../config/load-env'
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../../db/database-url'
import { createSchemaTables } from '../../../test/db/create-schema-tables'
import { upgradeSmsAuth } from '../../../db/upgrade-sms-auth'
import { DrizzleSmsRepository } from './sms.drizzle-repository'
import { DrizzleAccountsRepository } from '../accounts.drizzle-repository'
import { AccountsService } from '../accounts.service'
import { createSmsScenario } from '../../../test/scenarios/sms-scenario'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
  ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

async function withDatabase(run: (client: ReturnType<typeof postgres>) => Promise<void>) {
  const schema = `mina_sms_test_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
  const url = new URL(normalizePostgresUrl(databaseUrl!))
  url.searchParams.set('search_path', schema)
  const client = postgres(url.toString(), { max: 12, prepare: false, onnotice: () => {} })
  try { await admin.unsafe(`CREATE SCHEMA "${schema}"`); await run(client) } finally {
    await client.end()
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin.end()
  }
}

describe.skipIf(!databaseUrl)('SMS PostgreSQL atomicity and migration', () => {
  test('concurrent counters and OTP consumption are shared across repository instances', async () => {
    await withDatabase(async (client) => {
      await createSchemaTables(client, ['auth_rate_limits', 'sms_challenges'])
      const one = new DrizzleSmsRepository(drizzle({ client }))
      const two = new DrizzleSmsRepository(drizzle({ client }))
      const now = new Date()
      const rates = await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 ? one : two)
        .consumeRateLimit({ key: 'shared-ip', limit: 3, windowSeconds: 60 }, now)))
      expect(rates.filter((result) => result.allowed)).toHaveLength(3)
      expect(rates.every((result) => result.retryAfterSeconds === 60)).toBe(true)
      expect((await one.consumeRateLimit({ key: 'shared-ip', limit: 3, windowSeconds: 60 }, new Date(now.getTime() + 60_000))).allowed).toBe(true)
      const challenge = { key: 'phone-hash', id: crypto.randomUUID(), codeHash: hash('otp'), attemptsRemaining: 5, active: false, expiresAt: new Date(now.getTime() + 300_000) }
      const input = { key: challenge.key, id: challenge.id, codeHash: challenge.codeHash, now }
      await one.saveChallenge(challenge)
      expect(await two.consumeChallenge(input)).toBe(false)
      await one.activateChallenge(challenge.key, challenge.id)
      const verifies = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? one : two).consumeChallenge(input)))
      expect(verifies.filter(Boolean)).toHaveLength(1)
      await one.saveChallenge({ ...challenge, active: true })
      await Promise.all(Array.from({ length: 12 }, () => two.consumeChallenge({ ...input, codeHash: hash('wrong') })))
      expect(await one.consumeChallenge(input)).toBe(false)
      await one.saveChallenge({ ...challenge, id: 'replacement' })
      await two.deleteChallenge(challenge.key, challenge.id)
      await two.activateChallenge(challenge.key, challenge.id)
      expect(await one.consumeChallenge({ ...input, id: 'replacement' })).toBe(false)
      await one.activateChallenge(challenge.key, 'replacement')
      expect(await two.consumeChallenge({ ...input, id: 'replacement' })).toBe(true)
    })
  }, 30_000)

  test('upgrade preserves old accounts, is repeatable and enforces phone uniqueness and format', async () => {
    await withDatabase(async (client) => {
      await client`CREATE TABLE users (id text PRIMARY KEY, email text NOT NULL UNIQUE)`
      await client`INSERT INTO users VALUES ('existing', 'existing@example.test')`
      await upgradeSmsAuth(client)
      await upgradeSmsAuth(client)
      expect(await client`SELECT email FROM users WHERE id = 'existing'`).toMatchObject([{ email: 'existing@example.test' }])
      await client`INSERT INTO users (id, phone) VALUES ('sms-one', '+8613800138000'), ('sms-two', '+8613900139000')`
      await expect((async () => { await client`INSERT INTO users (id, phone) VALUES ('duplicate', '+8613800138000')` })()).rejects.toMatchObject({ code: '23505' })
      await expect((async () => { await client`INSERT INTO users (id, phone) VALUES ('invalid', '13800138000')` })()).rejects.toMatchObject({ code: '23514' })
    })
  }, 30_000)

  test('phone-only accounts persist and authenticate through the production repository', async () => {
    await withDatabase(async (client) => {
      await createSchemaTables(client, ['users', 'accounts', 'sessions', 'user_password_credentials'])
      const repository = new DrizzleAccountsRepository(drizzle({ client }))
      const sms = createSmsScenario()
      const service = new AccountsService(repository, {}, { error: () => undefined }, undefined,
        { smsLoginEnabled: true, smsRegistrationEnabled: true }, sms.service)
      const phone = '+8613800138000'
      const signup = await service.sendSmsCode({ phone, purpose: 'register' })
      const auth = await service.registerWithSms({ phone, challengeId: signup.challengeId, code: sms.sent[0]!.code })
      expect(auth.user.phone).toBe(phone)
      expect(auth.user.email).toBeUndefined()
      expect(await repository.findPasswordCredentialByUserId(auth.user.id)).toBeUndefined()
      expect((await repository.findUserByPhone(phone))?.id).toBe(auth.user.id)
      expect((await service.getCurrentSession(auth.session.token)).user.id).toBe(auth.user.id)
      sms.advance(60)
      const login = await service.sendSmsCode({ phone, purpose: 'login' })
      expect((await service.loginWithSms({ phone, challengeId: login.challengeId, code: sms.sent[1]!.code })).user.id).toBe(auth.user.id)
      const rows = await client`SELECT email, phone FROM users`
      expect(rows).toMatchObject([{ email: null, phone }])
    })
  }, 30_000)
})

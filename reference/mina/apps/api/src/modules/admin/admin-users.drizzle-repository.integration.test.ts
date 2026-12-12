import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAdminUsersRepository } from './admin-users.drizzle-repository'

// Opt in the same way the other PostgreSQL suites do: a dedicated test URL, or
// the dev database when the flag says that is intended.
const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `admin_users_test_${crypto.randomUUID().replaceAll('-', '')}`

const day = (index: number): string => new Date(Date.UTC(2026, 0, index + 1)).toISOString()

describe.skipIf(!databaseUrl)('admin user queries against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let repository: DrizzleAdminUsersRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'sessions', 'auth_events'])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleAdminUsersRepository(db)

    await client.unsafe(`
      INSERT INTO users (id, username, email, display_name, role, status, risk_status,
                         registered_ip_address, registered_country, created_at, updated_at)
      VALUES
        ('user-a', 'ada', 'ada@example.com', 'Ada Lovelace', 'admin', 'active', 'normal',
         '203.0.113.10', 'GB', '${day(0)}', '${day(0)}'),
        ('user-b', 'bob', 'bob@example.com', 'Bob Ross', 'user', 'active', 'normal',
         '198.51.100.5', 'US', '${day(1)}', '${day(1)}'),
        ('user-c', 'cyd', 'cyd@example.com', 'Cyd Charisse', 'user', 'blocked', 'suspicious',
         '198.51.100.6', 'US', '${day(2)}', '${day(2)}'),
        ('user-d', 'dee', 'dee@example.com', 'Dee Deleted', 'user', 'active', 'normal',
         NULL, NULL, '${day(3)}', '${day(3)}')
    `)
    await client.unsafe(`UPDATE users SET deleted_at = '${day(4)}' WHERE id = 'user-d'`)
    await client`UPDATE users SET username = 'member86', phone = '+8613900000001' WHERE id = 'user-a'`
    await client`UPDATE users SET phone = '+8613800138000' WHERE id = 'user-b'`
    await client`UPDATE users SET phone = '+8613986000000' WHERE id = 'user-c'`

    await client.unsafe(`
      INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, credit_balance, status, risk_status)
      VALUES
        ('account-a', 'user-a', 'Ada', 'users/user-a', 100, 'active', 'normal'),
        ('account-b', 'user-b', 'Bob', 'users/user-b', 2500, 'active', 'normal'),
        ('account-c', 'user-c', 'Cyd', 'users/user-c', 0, 'blocked', 'suspicious')
    `)

    await client.unsafe(`
      INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, country, city, user_agent, created_at, updated_at)
      VALUES
        ('session-b1', 'user-b', 'hash-b1', now() + interval '7 days', '198.51.100.5', 'US', 'Reno',
         'Firefox', '${day(5)}', '${day(5)}'),
        ('session-b2', 'user-b', 'hash-b2', now() + interval '7 days', '198.51.100.9', 'JP', 'Osaka',
         'Safari', '${day(6)}', '${day(6)}'),
        ('session-b3', 'user-b', 'hash-b3', now() - interval '1 day', '198.51.100.9', 'JP', 'Osaka',
         'Safari', '${day(4)}', '${day(4)}')
    `)

    await client.unsafe(`
      INSERT INTO auth_events (id, kind, user_id, ip_address, country, created_at)
      VALUES
        ('event-1', 'login_success', 'user-b', '198.51.100.9', 'JP', '${day(6)}'),
        ('event-2', 'login_failure', 'user-b', '203.0.113.99', 'DE', '${day(7)}'),
        ('event-3', 'login_success', 'user-c', '198.51.100.6', 'US', '${day(2)}')
    `)
  })

  afterAll(async () => {
    if (client) {
      await client.end()
    }
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  const listAll = (overrides: Partial<Parameters<DrizzleAdminUsersRepository['listUsers']>[0]> = {}) =>
    repository.listUsers({ limit: 25, offset: 0, sort: 'created_desc', ...overrides })

  test('filters effective system prompt access with correct totals and combined filters', async () => {
    await client`UPDATE users SET ai_process_visible = true WHERE id = 'user-b'`
    const granted = await listAll({ aiProcess: 'allowed', limit: 1 })
    expect(granted.totalCount).toBe(2)
    expect(granted.items).toHaveLength(1)
    expect((await listAll({ aiProcess: 'allowed', role: 'user' })).items.map(user => user.id)).toEqual(['user-b'])
    expect((await listAll({ aiProcess: 'denied' })).items.map(user => user.id)).toEqual(['user-c'])
    await client`UPDATE users SET ai_process_visible = false WHERE id = 'user-b'`
    expect((await listAll({ aiProcess: 'allowed' })).items.map(user => user.id)).toEqual(['user-a'])
  })

  test('lists live users with their account and session facts, hiding deleted rows', async () => {
    const { items, totalCount } = await listAll()

    expect(totalCount).toBe(3)
    expect(items.map((item) => item.id)).toEqual(['user-c', 'user-b', 'user-a'])

    const bob = items.find((item) => item.id === 'user-b')
    expect(bob).toMatchObject({
      accountCreditBalance: 2500,
      accountId: 'account-b',
      email: 'bob@example.com',
      registeredIpAddress: '198.51.100.5',
      role: 'user',
      status: 'active',
    })
    // Two live sessions; the expired third one is not counted.
    expect(bob?.sessionCount).toBe(2)
    expect(bob?.lastLoginIpAddress).toBe('198.51.100.9')
    expect(bob?.lastLoginCountry).toBe('JP')
  })

  test('searches across username, email, display name, id and registration IP', async () => {
    for (const [search, expected] of [
      ['ada@example', 'user-a'],
      ['Charisse', 'user-c'],
      ['user-b', 'user-b'],
      ['198.51.100.5', 'user-b'],
      ['BOB', 'user-b'],
    ] as const) {
      const { items } = await listAll({ search })
      expect(items.map((item) => item.id)).toEqual([expected])
    }
  })

  test('treats wildcards in the search term as literal characters', async () => {
    const { items, totalCount } = await listAll({ search: '%' })
    expect(totalCount).toBe(0)
    expect(items).toHaveLength(0)
  })

  test('short numeric searches match usernames and domestic phone digits without matching the country code', async () => {
    const result = await listAll({ search: '86' })
    expect(result.totalCount).toBe(2)
    expect(result.items.map(item => item.id)).toEqual(['user-c', 'user-a'])
    const page = await listAll({ search: '86', limit: 1, offset: 1 })
    expect(page.totalCount).toBe(2)
    expect(page.items.map(item => item.id)).toEqual(['user-a'])
    // A substring spanning the country code and number is not a domestic match.
    expect((await listAll({ search: '6138' })).totalCount).toBe(0)
  })

  test('phone searches retain local fragments and full numbers with or without the country code', async () => {
    for (const search of ['13800138000', '+8613800138000', '8613800138000', '001380', '+86138']) {
      const result = await listAll({ search })
      expect(result.totalCount).toBe(1)
      expect(result.items.map(item => item.id)).toEqual(['user-b'])
    }
    expect((await listAll({ search: '+86' })).totalCount).toBe(0)
  })

  test('ranks exact, prefix and contained matches before pagination across all searchable text fields', async () => {
    const fixtures = [
      { id: 'rank-exact-name', username: 'Needle', name: 'Person', date: day(0) },
      { id: 'needle', username: 'other_person', name: 'Person', date: day(1) },
      { id: 'rank-exact-display', username: 'another_person', name: 'NEEDLE', date: day(2) },
      { id: 'rank-prefix-name', username: 'needle_person', name: 'Person', date: day(3) },
      { id: 'rank-prefix-display', username: 'fourth_person', name: 'Needle Person', date: day(4) },
      { id: 'rank-contained', username: 'other_needle', name: 'Person', date: day(5) },
    ]
    try {
      for (const user of fixtures) await client`
        INSERT INTO users (id, username, display_name, created_at, updated_at)
        VALUES (${user.id}, ${user.username}, ${user.name}, ${user.date}, ${user.date})`
      const result = await listAll({ search: 'nEeDlE' })
      expect(result.totalCount).toBe(6)
      const ids = ['rank-exact-display', 'needle', 'rank-exact-name', 'rank-prefix-display', 'rank-prefix-name', 'rank-contained']
      expect(result.items.map(user => user.id)).toEqual(ids)
      for (let offset = 0; offset < ids.length; offset++) {
        const page = await listAll({ search: 'needle', offset, limit: 1 })
        expect(page.totalCount).toBe(6)
        expect(page.items.map(user => user.id)).toEqual([ids[offset]!])
      }
      expect((await listAll({ search: 'needle', sort: 'created_asc' })).items.map(user => user.id))
        .toEqual(['rank-exact-name', 'needle', 'rank-exact-display', 'rank-prefix-name', 'rank-prefix-display', 'rank-contained'])
    } finally {
      for (const user of fixtures) await client`DELETE FROM users WHERE id = ${user.id}`
    }
  })

  test('a complete domestic phone outranks a newer username starting with that number', async () => {
    try {
      await client`INSERT INTO users (id, username, display_name, created_at, updated_at)
        VALUES ('rank-phone-prefix', '13800138000_person', 'Person', ${day(10)}, ${day(10)})`
      const result = await listAll({ search: '13800138000', limit: 1 })
      expect(result.totalCount).toBe(2)
      expect(result.items.map(user => user.id)).toEqual(['user-b'])
      for (const search of ['+8613800138000', '8613800138000']) {
        expect((await listAll({ search })).items.map(user => user.id)).toEqual(['user-b'])
      }
    } finally {
      await client`DELETE FROM users WHERE id = 'rank-phone-prefix'`
    }
  })

  test('filters by role, status and risk', async () => {
    expect((await listAll({ role: 'admin' })).items.map((item) => item.id)).toEqual(['user-a'])
    expect((await listAll({ status: 'blocked' })).items.map((item) => item.id)).toEqual(['user-c'])
    expect((await listAll({ riskStatus: 'suspicious' })).items.map((item) => item.id)).toEqual(['user-c'])
  })

  test('sorts by credit and by last login', async () => {
    expect((await listAll({ sort: 'credit_desc' })).items.map((item) => item.id))
      .toEqual(['user-b', 'user-a', 'user-c'])
    expect((await listAll({ sort: 'credit_asc' })).items.map((item) => item.id))
      .toEqual(['user-c', 'user-a', 'user-b'])
    // Only Bob has ever held a session, so he sorts first and the rest fall to the end.
    expect((await listAll({ sort: 'last_login_desc' })).items[0]?.id).toBe('user-b')
    expect((await listAll({ sort: 'created_asc' })).items.map((item) => item.id))
      .toEqual(['user-a', 'user-b', 'user-c'])
  })

  test('pages with a total that ignores the page window', async () => {
    const page = await listAll({ limit: 2, offset: 2, sort: 'created_asc' })
    expect(page.totalCount).toBe(3)
    expect(page.items.map((item) => item.id)).toEqual(['user-c'])
  })

  test('groups the addresses a user has been seen from across sessions and auth events', async () => {
    const usage = await repository.listIpUsage('user-b', 25)

    expect(usage.map((item) => item.ipAddress)).toEqual(['203.0.113.99', '198.51.100.9', '198.51.100.5'])
    const osaka = usage.find((item) => item.ipAddress === '198.51.100.9')
    // Two sessions plus one auth event from the same address.
    expect(osaka?.eventCount).toBe(3)
    expect(osaka?.country).toBe('JP')
    expect(osaka?.city).toBe('Osaka')
  })

  test('reads sessions and auth events newest first', async () => {
    const sessions = await repository.listSessions('user-b', 25)
    expect(sessions.map((item) => item.id)).toEqual(['session-b2', 'session-b1', 'session-b3'])
    expect(sessions[0]).toMatchObject({ city: 'Osaka', ipAddress: '198.51.100.9', userAgent: 'Safari' })

    const events = await repository.listAuthEvents('user-b', 25)
    expect(events.map((item) => item.kind)).toEqual(['login_failure', 'login_success'])
  })

  test('counts administrators without the deleted rows', async () => {
    expect(await repository.countAdmins()).toBe(1)
  })

  test('moves the owned account when the user status or risk changes', async () => {
    await repository.updateUserStatus({
      reason: 'manual review',
      status: 'restricted',
      updatedAt: day(8),
      userId: 'user-b',
    })
    const restricted = await repository.findUserSummary('user-b')
    expect(restricted).toMatchObject({ accountStatus: 'restricted', status: 'restricted' })

    await repository.updateUserRisk({
      reason: 'shared payment method',
      riskStatus: 'suspicious',
      updatedAt: day(8),
      userId: 'user-b',
    })
    const risky = await repository.findUserSummary('user-b')
    expect(risky).toMatchObject({ accountRiskStatus: 'suspicious', riskStatus: 'suspicious' })

    const [account] = await client<{ risk_reason: string | null }[]>`
      SELECT risk_reason FROM accounts WHERE id = 'account-b'
    `
    expect(account?.risk_reason).toBe('shared payment method')
  })

  test('revokes only the live sessions a user holds', async () => {
    const revoked = await repository.revokeUserSessions('user-b', day(9))
    expect(revoked).toBe(3)
    expect((await repository.findUserSummary('user-b'))?.sessionCount).toBe(0)
    // A second pass finds nothing left to revoke.
    expect(await repository.revokeUserSessions('user-b', day(9))).toBe(0)
  })

  test('changes a role and resolves the owning account id', async () => {
    await repository.updateUserRole({ role: 'admin', updatedAt: day(9), userId: 'user-b' })
    expect((await repository.findUserSummary('user-b'))?.role).toBe('admin')
    expect(await repository.countAdmins()).toBe(2)
    expect(await repository.findAccountIdByOwnerUserId('user-b')).toBe('account-b')
    expect(await repository.findAccountIdByOwnerUserId('user-missing')).toBeUndefined()
  })
})

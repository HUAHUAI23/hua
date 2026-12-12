import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MembershipImportExecute } from '@mina/contracts/modules/growth'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeMembershipImports } from '../../db/upgrade-membership-imports'
import { DrizzleMembershipImportRepository } from './membership-import.drizzle-repository'
import { MembershipImportService } from './membership-import.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `membership_import_test_${crypto.randomUUID().replaceAll('-', '')}`
const actor = { userId: 'admin', accountId: 'admin-account', role: 'admin' as const }

describe.skipIf(!databaseUrl)('membership grant persistence', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let service: MembershipImportService
  const forgotten: string[] = []
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 5, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'auth_events', 'membership_tiers', 'membership_periods'])
    await upgradeMembershipImports(client)
    await upgradeMembershipImports(client)
    service = new MembershipImportService(new DrizzleMembershipImportRepository(drizzle({ client }) as MinaDbClient), id => forgotten.push(id))
  })
  afterAll(async () => {
    await client?.end(); await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin?.end()
  })
  beforeEach(async () => {
    forgotten.length = 0
    await client`TRUNCATE membership_grant_batch_items, membership_grant_batches, membership_periods, auth_events, accounts, users, membership_tiers CASCADE`
    await client`INSERT INTO users (id, role) VALUES ('admin', 'admin')`
    await client`INSERT INTO membership_tiers (id, name, window_hours) VALUES ('pro', 'Pro', 24), ('old', 'Old', 24)`
  })
  const addAccount = async (phone: string, id: string, expiresAt: string | null, tier: string | null = 'old') => {
    await client`INSERT INTO users (id, phone, display_name) VALUES (${`u_${id}`}, ${phone}, ${id})`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, membership_tier_id, membership_expires_at, membership_source)
      VALUES (${id}, ${`u_${id}`}, ${id}, ${`users/${id}`}, ${tier}, ${expiresAt}, 'admin')`
  }
  const input = (phones: string[], months = 1): MembershipImportExecute => ({
    idempotencyKey: crypto.randomUUID(), tierId: 'pro', rows: phones.map((phone, index) => ({ rowNumber: index + 2, phone, months })),
  })
  test('concurrent duplicate create and run requests grant once and preserve the old finite expiry across tiers', async () => {
    await addAccount('+8613800138000', 'finite', '2030-01-31T12:00:00Z')
    await client`INSERT INTO membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at) VALUES ('original', 'finite', 'old', 'Old', 'admin', now(), '2030-01-31T12:00:00Z')`
    const request = input(['+8613800138000'])
    const [first, second] = await Promise.all([service.create(actor, request), service.create(actor, request)])
    expect(first.id).toBe(second.id)
    await Promise.all([service.run(actor, first.id), service.run(actor, first.id)])
    const batch = await service.get(actor, first.id)
    expect(batch).toMatchObject({ status: 'completed', grantedRows: 1, problemRows: 0 })
    expect(batch.items[0]?.grantedExpiresAt).toBe('2030-02-28T12:00:00.000Z')
    const [account] = await client`SELECT membership_tier_id, membership_expires_at FROM accounts WHERE id = 'finite'`
    expect(account!.membership_tier_id).toBe('pro')
    expect(new Date(account!.membership_expires_at).toISOString()).toBe('2030-02-28T12:00:00.000Z')
    const periods = await client`SELECT superseded_at FROM membership_periods WHERE account_id = 'finite'`
    expect(periods).toHaveLength(2)
    expect(periods.filter(row => row.superseded_at !== null)).toHaveLength(1)
    expect(forgotten).toEqual(['finite'])
    await expect(service.create(actor, { ...request, rows: [{ ...request.rows[0]!, months: 2 }] })).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_CONFLICT' })
  })
  test('concurrent distinct batches serialize on the account and both extensions survive', async () => {
    await addAccount('+8613800138000', 'finite', '2030-01-15T12:00:00Z')
    const batches = await Promise.all([service.create(actor, input(['+8613800138000'])), service.create(actor, input(['+8613800138000']))])
    await Promise.all(batches.map(batch => service.run(actor, batch.id)))
    const [account] = await client`SELECT membership_expires_at FROM accounts WHERE id = 'finite'`
    expect(new Date(account!.membership_expires_at).toISOString()).toBe('2030-03-15T12:00:00.000Z')
  })
  test('rechecks state at execution, skips permanent, missing and duplicate accounts, and starts expired memberships now', async () => {
    await addAccount('+8613800138000', 'permanent', null)
    await addAccount('+8613900139000', 'expired', '2020-01-01T00:00:00Z')
    const batch = await service.create(actor, input(['+8613800138000', '+8613900139000', '+8613700137000', '+8613600136000', '+8613600136000']))
    const result = await service.run(actor, batch.id)
    expect(result).toMatchObject({ status: 'completed', grantedRows: 1, problemRows: 4 })
    expect(result.items.map(item => item.issue)).toEqual(['permanent_membership', undefined, 'user_not_found', 'duplicate', 'duplicate'])
    expect(Date.parse(result.items[1]!.grantedExpiresAt!)).toBeGreaterThan(Date.now())
    const one = await service.create(actor, input(['+8613900139000']))
    await client`UPDATE accounts SET membership_expires_at = NULL WHERE id = 'expired'`
    expect((await service.run(actor, one.id)).items[0]?.issue).toBe('permanent_membership')
  })
  test('processes at most 50 rows, resumes, and keeps list responses bounded without detail rows', async () => {
    const request = input(Array.from({ length: 51 }, (_, index) => `+86138${String(index).padStart(8, '0')}`))
    const batch = await service.create(actor, request)
    const first = await service.run(actor, batch.id)
    expect(first.status).toBe('processing')
    expect(first.problemRows).toBe(50)
    expect(first.items.filter(item => item.status === 'pending')).toHaveLength(1)
    expect((await service.run(actor, batch.id)).status).toBe('completed')
    for (let i = 0; i < 20; i++) await service.create(actor, input(['+8613900139000']))
    const page = await service.list(actor)
    expect(page.items).toHaveLength(20)
    expect(page.items[0]).not.toHaveProperty('items')
    expect(page.nextCursor).toBeDefined()
    expect((await service.list(actor, page.nextCursor)).items).toHaveLength(1)
  })
  test('grants the 500-row limit in ten bounded chunks', async () => {
    await client`INSERT INTO users (id, phone) SELECT 'load_user_' || n, '+86138' || lpad(n::text, 8, '0') FROM generate_series(0, 499) n`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, membership_tier_id, membership_expires_at, membership_source)
      SELECT 'load_account_' || n, 'load_user_' || n, 'Student', 'load/' || n, 'old', '2030-01-15T12:00:00Z'::timestamptz, 'admin' FROM generate_series(0, 499) n`
    const started = performance.now()
    let batch = await service.create(actor, input(Array.from({ length: 500 }, (_, index) => `+86138${String(index).padStart(8, '0')}`)))
    let chunks = 0
    while (batch.status === 'processing') { batch = await service.run(actor, batch.id); chunks++ }
    expect(batch).toMatchObject({ grantedRows: 500, problemRows: 0, status: 'completed' })
    expect(chunks).toBe(10)
    const [count] = await client`SELECT count(*)::int AS total FROM membership_periods`
    expect(count!.total).toBe(500)
    console.log(`500 membership grants: ${Math.round(performance.now() - started)} ms in ${chunks} chunks on local isolated PostgreSQL.`)
  }, 30_000)

})

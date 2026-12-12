import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createDrizzleStorageEntitlementReader, resolveStorageEntitlement } from './storage-entitlement'
import { DrizzleStorageOverageStore } from './storage-overage'
import { DrizzleStorageRepository } from './storage.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `storage_overage_test_${crypto.randomUUID().replaceAll('-', '')}`
const GB = 1024 ** 3
const PLATFORM = GB

/**
 * The quota is resolved twice — once per account in TypeScript, once for every account in one SQL
 * statement for the sweep — so this suite checks the two agree, and runs the newest-first cleanup
 * against real rows.
 */
describe.skipIf(!databaseUrl)('storage overage against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let store: DrizzleStorageOverageStore

  const account = async (id: string, patch: { override?: number; tier?: string; expires?: string } = {}) => {
    await client.unsafe(`insert into users (id, username) values ('${id}_user', '${id}')`)
    await client.unsafe(`insert into accounts (id, owner_user_id, name, storage_root_prefix, storage_quota_bytes, membership_tier_id, membership_expires_at)
      values ('${id}', '${id}_user', '${id}', 'users/${id}', ${patch.override ?? 'null'}, ${patch.tier ? `'${patch.tier}'` : 'null'}, ${patch.expires ? `'${patch.expires}'` : 'null'})`)
  }
  const tier = (id: string, storage: number | null, isDefault = false) => client.unsafe(`insert into membership_tiers (id, name, rank, is_default, window_hours, storage_quota_bytes)
    values ('${id}', '${id}', 1, ${isDefault}, 5, ${storage ?? 'null'})`)
  let clock = Date.parse('2026-06-01T00:00:00.000Z')
  const file = async (id: string, accountId: string, bytes: number, parent?: string) => {
    clock += 60_000
    const at = new Date(clock).toISOString()
    await client.unsafe(`insert into media_objects (id, account_id, kind, status, bucket, storage_key, url, byte_size, origin, purpose, retention,
        parent_media_object_id, created_at, updated_at)
      values ('${id}', '${accountId}', 'image', 'ready', 'mina', 'users/${accountId}/media/${id}', 'mina://media/${id}', ${bytes}, 'user_upload',
        'workflow_slot', 'project_scoped', ${parent ? `'${parent}'` : 'null'}, '${at}', '${at}')`)
  }
  const live = async (accountId: string) => (await client<{ id: string }[]>`select id from media_objects
    where account_id = ${accountId} and status = 'ready' and deleted_at is null order by created_at`).map(row => row.id)
  const since = async (accountId: string) => (await client<{ since: string | null }[]>`select storage_over_quota_since::text as since from accounts where id = ${accountId}`)[0]?.since
  const quotaOf = async (accountId: string) => {
    const facts = await createDrizzleStorageEntitlementReader(db)(accountId)
    return resolveStorageEntitlement(facts!, { quotaBytes: PLATFORM, planName: 'Free' }).quotaBytes
  }

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'membership_tiers', 'media_objects'])
    db = drizzle({ client }) as MinaDbClient
    store = new DrizzleStorageOverageStore(db)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })

  beforeEach(async () => {
    await client.unsafe('truncate media_objects, accounts, users, membership_tiers cascade')
    await tier('free', null, true)
    await tier('pro', 3 * GB)
  })

  test('the quota follows a live membership, falls back to the default tier when it lapses, and an override beats both', async () => {
    await account('member', { tier: 'pro', expires: '2099-01-01T00:00:00Z' })
    await account('lapsed', { tier: 'pro', expires: '2020-01-01T00:00:00Z' })
    await account('custom', { tier: 'pro', override: 5 * GB })
    expect(await quotaOf('member')).toBe(3 * GB)
    expect(await quotaOf('lapsed')).toBe(PLATFORM)
    expect(await quotaOf('custom')).toBe(5 * GB)
    const facts = await createDrizzleStorageEntitlementReader(db)('member')
    expect(resolveStorageEntitlement(facts!, { quotaBytes: PLATFORM, planName: 'Free' })).toMatchObject({
      quotaSource: 'tier', planName: 'pro', baseQuotaBytes: PLATFORM, fallback: { quotaBytes: PLATFORM },
    })
  })

  test('the platform-wide pass marks accounts that went over and clears those back within, using the same quota', async () => {
    await account('member', { tier: 'pro', expires: '2099-01-01T00:00:00Z' })
    await account('lapsed', { tier: 'pro', expires: '2020-01-01T00:00:00Z' })
    await account('recovered')
    await client.unsafe(`update accounts set storage_over_quota_since = now() - interval '3 days' where id = 'recovered'`)
    // One row holds at most 2 GB - 1 byte (an int column), so the excess is spread over two files.
    for (const id of ['1', '2']) {
      await file(`m${id}`, 'member', 700 * 1024 ** 2)
      await file(`l${id}`, 'lapsed', 700 * 1024 ** 2)
    }
    await file('r1', 'recovered', GB / 2)

    const over = await store.reconcileAll(PLATFORM)
    expect(over.map(item => item.accountId)).toEqual(['lapsed'])
    expect(await since('lapsed')).not.toBeNull()
    expect(await since('member')).toBeNull()
    expect(await since('recovered')).toBeNull()
    // A second pass keeps the original start, so the deadline does not move.
    const first = await since('lapsed')
    await store.reconcileAll(PLATFORM)
    expect(await since('lapsed')).toBe(first)
  })

  test('cleanup moves the newest files — with what was derived from them — into the bin until the rest fits, then clears the mark', async () => {
    await account('lapsed')
    await file('oldest', 'lapsed', 400 * 1024 ** 2)
    await file('older', 'lapsed', 400 * 1024 ** 2)
    await file('newer', 'lapsed', 300 * 1024 ** 2)
    await file('newer_cover', 'lapsed', 10 * 1024 ** 2, 'newer')
    await file('newest', 'lapsed', 200 * 1024 ** 2)
    await store.markOverQuota('lapsed', true)

    const outcome = await store.trashOverage({ accountId: 'lapsed', quotaBytes: PLATFORM, restorableUntilIso: '2099-01-01T00:00:00.000Z', timestampIso: new Date().toISOString() })
    expect(outcome.affectedIds.sort()).toEqual(['newer', 'newer_cover', 'newest'])
    expect(await live('lapsed')).toEqual(['oldest', 'older'])
    expect(await since('lapsed')).toBeNull()
    const [row] = await client<{ origin: string }[]>`select delete_origin as origin from media_objects where id = 'newest'`
    expect(row?.origin).toBe('overage')
    // What restoring would bring back counts derived files too.
    expect(await store.measureRestorable('lapsed', ['newer'], new Date().toISOString())).toBe(310 * 1024 ** 2)
  })

  test('the owner\'s own deletions never cut short the restore window of files the cleanup moved', async () => {
    await account('lapsed')
    await file('kept', 'lapsed', 300 * 1024 ** 2)
    await file('moved', 'lapsed', 900 * 1024 ** 2)
    await file('deleted_later', 'lapsed', 300 * 1024 ** 2)
    const timestampIso = new Date().toISOString()
    await store.trashOverage({ accountId: 'lapsed', quotaBytes: 700 * 1024 ** 2, restorableUntilIso: '2099-01-01T00:00:00.000Z', timestampIso })
    expect(await live('lapsed')).toEqual(['kept'])
    await client.unsafe(`update media_objects set status = 'deleted', deleted_at = now(), delete_origin = 'user', restorable_until = '2099-01-01' where id = 'deleted_later'`)
    // A ceiling below what the bin holds: only the owner's own deletion is eligible to lose its grace.
    const outcome = await new DrizzleStorageRepository(db).expireOldestTrashed({ accountId: 'lapsed', maxTrashBytes: 100 * 1024 ** 2, timestamp: new Date().toISOString() })
    expect(outcome.affectedIds).toEqual(['deleted_later'])
    const [moved] = await client<{ until: string }[]>`select restorable_until::text as until from media_objects where id = 'moved'`
    expect(moved?.until.startsWith('2099')).toBe(true)
  })

  test('cleanup within the quota does nothing', async () => {
    await account('fine')
    await file('a', 'fine', GB / 4)
    expect(await store.trashOverage({ accountId: 'fine', quotaBytes: PLATFORM, restorableUntilIso: '2099-01-01T00:00:00.000Z', timestampIso: new Date().toISOString() }))
      .toEqual({ affectedIds: [], byteSize: 0 })
    expect(await live('fine')).toEqual(['a'])
  })
})

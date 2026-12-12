import '../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getTableColumns } from 'drizzle-orm'
import postgres from 'postgres'

import { normalizePostgresUrl } from './database-url'
import { storyAssetImageSyncJobs } from './schema'
import { upgradeAssetImageEdit } from './upgrade-asset-image-edit'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `asset_image_edit_upgrade_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('asset image edit upgrade', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('adds the replace flag to existing sync jobs without touching them, and runs again harmlessly', async () => {
    // A database without the table (never synced an image) is left alone.
    await upgradeAssetImageEdit(client)
    await client`CREATE TABLE story_asset_image_sync_jobs (id bigserial PRIMARY KEY, status text NOT NULL)`
    await client`INSERT INTO story_asset_image_sync_jobs (status) VALUES ('done'), ('pending')`
    await upgradeAssetImageEdit(client)
    await upgradeAssetImageEdit(client)
    const rows = await client<{ status: string; replace_primary: boolean }[]>`SELECT status, replace_primary FROM story_asset_image_sync_jobs ORDER BY id`
    expect([...rows] as unknown).toEqual([{ status: 'done', replace_primary: false }, { status: 'pending', replace_primary: false }])
    const column = await client<{ is_nullable: string }[]>`SELECT is_nullable FROM information_schema.columns WHERE table_schema = ${schemaName} AND table_name = 'story_asset_image_sync_jobs' AND column_name = 'replace_primary'`
    expect(column[0]?.is_nullable).toBe('NO')
    expect(getTableColumns(storyAssetImageSyncJobs).replacePrimary.name).toBe('replace_primary')
  })

  test('a table held by another transaction is waited for briefly and tried again, never queued behind', async () => {
    await client`ALTER TABLE story_asset_image_sync_jobs DROP COLUMN replace_primary`
    const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
    const holder = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
    try {
      const released = Promise.withResolvers<void>()
      const held = Promise.withResolvers<void>()
      const holding = holder.begin(async tx => {
        await tx`SELECT id FROM story_asset_image_sync_jobs FOR UPDATE`
        held.resolve()
        await released.promise
      })
      await held.promise
      // Gives up within its attempts while the lock is held.
      await expect(upgradeAssetImageEdit(client, { lockTimeout: '100ms', pauseMs: 10 })).rejects.toMatchObject({ code: '55P03' })
      // A lock released between attempts lets a later attempt through.
      const upgrading = upgradeAssetImageEdit(client, { lockTimeout: '100ms', pauseMs: 150 })
      setTimeout(() => released.resolve(), 200)
      await upgrading
      await holding
      const [column] = await client`SELECT 1 FROM information_schema.columns WHERE table_schema = ${schemaName} AND table_name = 'story_asset_image_sync_jobs' AND column_name = 'replace_primary'`
      expect(column).toBeDefined()
    } finally { await holder.end({ timeout: 1 }) }
  })
})

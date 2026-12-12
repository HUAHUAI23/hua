import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleStorageRepository } from './storage.drizzle-repository'
import { addDays, subtractDays } from './storage-policy'

// Opt in the same way the other PostgreSQL suites do: a dedicated test URL, or
// the dev database when the flag says that is intended.
const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `storage_test_${crypto.randomUUID().replaceAll('-', '')}`

const ACCOUNT = 'account_storage'
const OTHER_ACCOUNT = 'account_other'
const now = new Date('2026-06-01T00:00:00.000Z').toISOString()

/**
 * The lifecycle is expressed almost entirely in SQL — partial indexes, a
 * `coalesce` deadline, filtered aggregates and a unique index used as a mutex —
 * so none of it is exercised by the in-memory double. This suite runs the real
 * statements.
 */
describe.skipIf(!databaseUrl)('storage lifecycle queries against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let repository: DrizzleStorageRepository

  const seed = async (
    id: string,
    patch: { accountId?: string; byteSize?: number; parentMediaObjectId?: string } = {},
  ): Promise<void> => {
    const accountId = patch.accountId ?? ACCOUNT
    await client.unsafe(`
      INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, byte_size,
                                 origin, purpose, retention, parent_media_object_id, created_at, updated_at)
      VALUES ('${id}', '${accountId}', 'image', 'ready', 'mina',
              'users/${accountId}/media/${id}/original.png', 'mina://media/${id}', ${patch.byteSize ?? 1000},
              'user_upload', 'workflow_slot', 'project_scoped',
              ${patch.parentMediaObjectId ? `'${patch.parentMediaObjectId}'` : 'NULL'},
              '${now}', '${now}')
    `)
  }

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, [
      'asset_library_items',
      'canvas_media_references',
      'chat_message_attachments',
      'media_objects',
      'storage_cleanup_runs',
      'storage_settings',
      'story_asset_images',
      'story_asset_voices',
      'task_resources',
      // Files the reference report also counts: style templates and market covers.
      'style_library_templates',
      'style_library_template_media',
      'market_listing_versions',
      'market_listings',
      // The community codes live in a system setting.
      'system_settings',
    ])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleStorageRepository(db)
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

  test('splits usage across the live set, the bin and the unrecoverable tail', async () => {
    await seed('media_live', { byteSize: 400 })
    await seed('media_trashed', { byteSize: 300 })
    await seed('media_expired', { byteSize: 200 })
    await seed('media_elsewhere', { accountId: OTHER_ACCOUNT, byteSize: 9_999 })

    await repository.trash({
      accountId: ACCOUNT,
      deletedByUserId: 'user_1',
      ids: ['media_trashed'],
      origin: 'user',
      restorableUntilIso: addDays(new Date().toISOString(), 7),
      timestamp: new Date().toISOString(),
    })
    await repository.trash({
      accountId: ACCOUNT,
      deletedByUserId: 'user_1',
      ids: ['media_expired'],
      origin: 'user',
      // Already past its window when it was written.
      restorableUntilIso: subtractDays(new Date().toISOString(), 1),
      timestamp: new Date().toISOString(),
    })

    const usage = await repository.getUsage(ACCOUNT)

    expect(usage.usedBytes).toBe(400)
    expect(usage.trashBytes).toBe(300)
    expect(usage.pendingPurgeBytes).toBe(200)
    expect(usage.objectCount).toBe(1)
    expect(usage.byKind).toEqual([{ byteSize: 400, key: 'image', objectCount: 1 }])
  })

  test('filters each lifecycle state and resolves it on the row', async () => {
    const live = await repository.listObjects(ACCOUNT, listQuery('live'))
    const trashed = await repository.listObjects(ACCOUNT, listQuery('trashed'))
    const pending = await repository.listObjects(ACCOUNT, listQuery('pending_purge'))
    const inBin = await repository.listObjects(ACCOUNT, listQuery('in_bin'))

    expect(live.items.map((item) => item.id)).toEqual(['media_live'])
    expect(trashed.items.map((item) => item.id)).toEqual(['media_trashed'])
    expect(trashed.items[0]?.lifecycleState).toBe('trashed')
    expect(pending.items.map((item) => item.id)).toEqual(['media_expired'])
    expect(pending.items[0]?.lifecycleState).toBe('pending_purge')
    expect(inBin.totalCount).toBe(2)
  })

  test('carries derived media through deletion and restore', async () => {
    await seed('media_video', { byteSize: 5_000 })
    await seed('media_cover', { byteSize: 100, parentMediaObjectId: 'media_video' })

    const trashed = await repository.trash({
      accountId: ACCOUNT,
      deletedByUserId: 'user_1',
      ids: ['media_video'],
      origin: 'user',
      restorableUntilIso: addDays(new Date().toISOString(), 7),
      timestamp: new Date().toISOString(),
    })
    expect(trashed.affectedIds.sort()).toEqual(['media_cover', 'media_video'])

    const restored = await repository.restore({
      accountId: ACCOUNT,
      ids: ['media_video'],
      timestamp: new Date().toISOString(),
    })
    expect(restored.affectedIds.sort()).toEqual(['media_cover', 'media_video'])
  })

  test('claims only what is past the retention window, oldest first', async () => {
    const cutoffIso = new Date().toISOString()
    const claimed = await repository.claimPurgeBatch({ accountId: ACCOUNT, cutoffIso, limit: 10 })

    expect(claimed.map((candidate) => candidate.id)).toEqual(['media_expired'])
    expect(claimed[0]?.storageKey).toBe(`users/${ACCOUNT}/media/media_expired/original.png`)

    await repository.markPurged(['media_expired'], new Date().toISOString())
    const purged = await repository.findObject(ACCOUNT, 'media_expired')
    expect(purged?.lifecycleState).toBe('purged')
    expect(await repository.claimPurgeBatch({ accountId: ACCOUNT, cutoffIso, limit: 10 })).toEqual([])
  })

  test('refuses a second live cleanup run', async () => {
    const started = await repository.createCleanupRun({
      graceDays: 7,
      id: 'run_first',
      retentionDays: 30,
      scope: 'platform',
      startedAt: new Date().toISOString(),
      trigger: 'manual',
    })
    expect(started.status).toBe('running')

    await expect(repository.createCleanupRun({
      graceDays: 7,
      id: 'run_second',
      retentionDays: 30,
      scope: 'platform',
      startedAt: new Date().toISOString(),
      trigger: 'scheduled',
    })).rejects.toMatchObject({ cause: { code: '23505' } })

    await repository.finishCleanupRun({
      byteSize: 200,
      failureCount: 0,
      finishedAt: new Date().toISOString(),
      id: 'run_first',
      objectCount: 1,
      status: 'succeeded',
    })
    // Finishing releases the mutex.
    await repository.createCleanupRun({
      graceDays: 7,
      id: 'run_third',
      retentionDays: 30,
      scope: 'platform',
      startedAt: new Date().toISOString(),
      trigger: 'scheduled',
    })
    await repository.finishCleanupRun({
      byteSize: 0,
      failureCount: 0,
      finishedAt: new Date().toISOString(),
      id: 'run_third',
      objectCount: 0,
      status: 'succeeded',
    })
    expect((await repository.listCleanupRuns({ limit: 10, offset: 0 })).totalCount).toBe(2)
  })

  test('saves the retention policy under a compare-and-swap revision', async () => {
    const policy = {
      autoPurgeEnabled: true,
      maxTrashRatio: 2,
      purgeAfterDays: 45,
      sweepBatchSize: 250,
      trashGraceDays: 5,
      overageCleanupEnabled: true,
      overageGraceDays: 30,
    overageRestoreDays: 7,
    }
    expect(await repository.savePolicy({
      actorUserId: 'user_1',
      expectedRevision: 0,
      policy,
      revision: 1,
      updatedAt: new Date().toISOString(),
    })).toBe(true)
    expect((await repository.getPolicy())?.policy.purgeAfterDays).toBe(45)

    // A second writer holding the same stale revision is refused.
    expect(await repository.savePolicy({
      actorUserId: 'user_2',
      expectedRevision: 0,
      policy: { ...policy, purgeAfterDays: 90 },
      revision: 1,
      updatedAt: new Date().toISOString(),
    })).toBe(false)
  })

  test('projects canvas references and counts them among a file’s references', async () => {
    await repository.replaceCanvasReferences('workflow_1', [
      { mediaObjectId: 'media_live', nodeId: 'node_a' },
      { mediaObjectId: 'media_live', nodeId: 'node_b' },
    ])
    expect((await repository.countReferences('media_live'))).toEqual([
      { count: 2, samples: ['node_a', 'node_b'], surface: 'canvas_node' },
    ])

    // The projection is replaced wholesale, so a removed node leaves nothing.
    await repository.replaceCanvasReferences('workflow_1', [])
    expect(await repository.countReferences('media_live')).toEqual([])
  })

  test('counts a community code and its original while the community setting holds them', async () => {
    const image = { qr: { mediaObjectId: 'media_qr', ownerAccountId: 'a' }, source: { mediaObjectId: 'media_src', ownerAccountId: 'a' }, crop: { x: 0, y: 0, size: 10 }, updatedAt: '2026-10-20T00:00:00.000Z' }
    await client`INSERT INTO system_settings(key, config, revision, updated_at) VALUES ('community.channels', ${JSON.stringify({ channels: [{ kind: 'douyin', enabled: true, handle: '', image, validity: { kind: 'forever' } }] })}::jsonb, 1, now())`
    expect(await repository.countReferences('media_qr')).toEqual([{ count: 1, samples: [], surface: 'community' }])
    expect(await repository.countReferences('media_src')).toEqual([{ count: 1, samples: [], surface: 'community' }])
    expect(await repository.countReferences('media_other')).toEqual([])
    await client`DELETE FROM system_settings WHERE key = 'community.channels'`
  })

  test('counts a workspace promotion image and its source while the setting references them', async () => {
    const image = {
      output: { mediaObjectId: 'promo_output', ownerAccountId: 'a' },
      source: { mediaObjectId: 'promo_source', ownerAccountId: 'a' },
      crop: { x: 0, y: 0, width: 800, height: 1_000 },
    }
    await client`INSERT INTO system_settings(key, config, revision, updated_at) VALUES ('workspace.promotions', ${JSON.stringify({ modal: { enabled: true, images: { light: image, dark: null } } })}::jsonb, 1, now())`
    expect(await repository.countReferences('promo_output')).toEqual([{ count: 1, samples: [], surface: 'workspace_promotion' }])
    expect(await repository.countReferences('promo_source')).toEqual([{ count: 1, samples: [], surface: 'workspace_promotion' }])
    await client`DELETE FROM system_settings WHERE key = 'workspace.promotions'`
  })

  test('counts market covers saved only in a draft, including archived drafts', async () => {
    await client`INSERT INTO market_listings (id, seller_account_id, kind, draft, seller_archived_at)
      VALUES ('draft_cover_listing', ${ACCOUNT}, 'studio', ${JSON.stringify({ title: 'Saved package', cover: { cardMediaId: 'draft_card', heroMediaId: 'draft_hero' } })}::jsonb, now())`
    for (const id of ['draft_card', 'draft_hero']) {
      expect(await repository.countReferences(id)).toEqual([{ count: 1, samples: ['Saved package'], surface: 'market_listing' }])
    }
    await client`UPDATE market_listings SET draft = '{}'::jsonb WHERE id = 'draft_cover_listing'`
    expect(await repository.countReferences('draft_card')).toEqual([])
  })

  test('ends the oldest grace windows when the bin is over its ceiling', async () => {
    await seed('media_bin_old', { byteSize: 1_000 })
    await seed('media_bin_new', { byteSize: 1_000 })
    const restorableUntilIso = addDays(new Date().toISOString(), 7)
    await repository.trash({
      accountId: ACCOUNT,
      deletedByUserId: 'user_1',
      ids: ['media_bin_old'],
      origin: 'user',
      restorableUntilIso,
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    })
    await repository.trash({
      accountId: ACCOUNT,
      deletedByUserId: 'user_1',
      ids: ['media_bin_new'],
      origin: 'user',
      restorableUntilIso,
      timestamp: new Date().toISOString(),
    })

    const before = await repository.getUsage(ACCOUNT)
    const outcome = await repository.expireOldestTrashed({
      accountId: ACCOUNT,
      maxTrashBytes: before.trashBytes - 1_000,
      timestamp: new Date().toISOString(),
    })

    expect(outcome.affectedIds).toContain('media_bin_old')
    expect(outcome.affectedIds).not.toContain('media_bin_new')
  })

  test('sees only its own account', async () => {
    const other = await repository.getUsage(OTHER_ACCOUNT)
    expect(other.usedBytes).toBe(9_999)
    expect(await repository.findObject(ACCOUNT, 'media_elsewhere')).toBeUndefined()
  })
})

const listQuery = (state: 'live' | 'trashed' | 'pending_purge' | 'in_bin') => ({
  includeDeleted: false,
  limit: 25,
  offset: 0,
  sort: 'created_desc' as const,
  state,
})

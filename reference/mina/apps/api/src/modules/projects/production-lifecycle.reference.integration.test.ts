import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleProductionLifecycleRepository } from './production-lifecycle.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `lifecycle_reference_test_${crypto.randomUUID().replaceAll('-', '')}`
const tables = ['projects', 'project_workflows', 'workflows', 'episodes', 'episode_assets', 'episode_references', 'story_assets', 'story_asset_images',
  'story_asset_voices', 'story_asset_variants', 'story_documents', 'script_batches', 'style_profiles', 'generation_profiles', 'chat_threads', 'collaboration_invites',
  'project_collaborators', 'workflow_collaborators', 'media_objects']

describe.skipIf(!databaseUrl)('deleting a project or an episode retires its reference videos', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 2, prepare: false, onnotice: () => {} })
    for (const table of ['accounts', 'users']) await client.unsafe(`CREATE TABLE ${table} (id text PRIMARY KEY)`)
    await createSchemaTables(client, tables, ['accounts', 'users'])
    db = drizzle({ client }) as MinaDbClient
    await client`INSERT INTO accounts (id) VALUES ('account')`
    await client`INSERT INTO projects (id, account_id, name) VALUES ('project', 'account', 'P')`
    const media = (id: string, referenceId: string | null, origin = 'system_generated') => client`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention, metadata)
      VALUES (${id}, 'account', 'image', 'ready', 'b', ${id}, ${`https://s/${id}`}, ${origin}, 'preview', 'project_scoped', ${referenceId ? JSON.stringify({ referenceId }) : '{}'}::text::jsonb)`
    await media('media_source', null, 'user_upload')
    await media('media_sheet', 'reference_1')
    await media('media_clip', 'reference_1')
    await media('media_other', 'reference_9')
    await client`INSERT INTO episode_references (id, account_id, project_id, episode_id, source_media_object_id, source_name) VALUES ('reference_1', 'account', 'project', 'episode_1', 'media_source', 'ad.mp4')`
      .catch(async () => {
        // The episode row needs its own required columns; the foreign key to it is what matters here.
        await client`ALTER TABLE episode_references DROP CONSTRAINT IF EXISTS episode_references_episode_id_episodes_id_fkey`
        await client`INSERT INTO episode_references (id, account_id, project_id, episode_id, source_media_object_id, source_name) VALUES ('reference_1', 'account', 'project', 'episode_1', 'media_source', 'ad.mp4')`
      })
    // A second project whose one episode is deleted on its own.
    await client`INSERT INTO projects (id, account_id, name) VALUES ('project_2', 'account', 'Q')`
    await client`INSERT INTO workflows (id, account_id, name, version) VALUES ('workflow_2', 'account', 'E', 1)`
    await client`INSERT INTO project_workflows (project_id, workflow_id) VALUES ('project_2', 'workflow_2')`.catch(() => undefined)
    await client`INSERT INTO episodes (id, account_id, project_id, episode_number, title, workflow_id) VALUES ('episode_2', 'account', 'project_2', 1, 'E1', 'workflow_2')`
    await media('media_source_2', null, 'user_upload')
    await media('media_clip_2', 'reference_2')
    await client`INSERT INTO episode_references (id, account_id, project_id, episode_id, source_media_object_id, source_name) VALUES ('reference_2', 'account', 'project_2', 'episode_2', 'media_source_2', 'b.mp4')`
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('an episode\'s references go with it and their caches are trashed; the person\'s own video stays', async () => {
    expect(await new DrizzleProductionLifecycleRepository(db).deleteEpisode({ accountId: 'account', episodeId: 'episode_2', timestamp: new Date().toISOString() })).toBe(true)
    expect((await client`SELECT id FROM episode_references ORDER BY id`).map(row => row.id)).toEqual(['reference_1'])
    const rows = await client<{ id: string; status: string }[]>`SELECT id, status FROM media_objects WHERE id IN ('media_clip_2', 'media_source_2', 'media_clip') ORDER BY id`
    expect([...rows] as unknown).toEqual([
      { id: 'media_clip', status: 'ready' },
      { id: 'media_clip_2', status: 'deleted' },
      { id: 'media_source_2', status: 'ready' },
    ])
  })

  test('its references go, their caches are trashed, the person\'s own video and other media stay', async () => {
    expect(await new DrizzleProductionLifecycleRepository(db).deleteProject({ accountId: 'account', projectId: 'project', timestamp: new Date().toISOString() })).toBe(true)
    expect(await client`SELECT id FROM episode_references`).toHaveLength(0)
    const rows = await client<{ id: string; status: string; delete_origin: string | null }[]>`SELECT id, status, delete_origin FROM media_objects WHERE id NOT LIKE '%_2' ORDER BY id`
    expect([...rows] as unknown).toEqual([
      { id: 'media_clip', status: 'deleted', delete_origin: 'system' },
      { id: 'media_other', status: 'ready', delete_origin: null },
      { id: 'media_sheet', status: 'deleted', delete_origin: 'system' },
      { id: 'media_source', status: 'ready', delete_origin: null },
    ])
  })
})

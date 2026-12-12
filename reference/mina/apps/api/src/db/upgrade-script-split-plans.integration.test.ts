import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from './database-url'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { upgradeScriptSplitPlans } from './upgrade-script-split-plans'
import { DrizzleSeriesRepository } from '../modules/series/series.drizzle-repository'
import type { MinaDbClient } from './client'
import { splitContentHash } from '../modules/series/script-split-plan'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `split_plan_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('script split provenance upgrade', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    await createSchemaTables(client, ['script_batches'])
    await client`ALTER TABLE script_batches DROP COLUMN import_snapshot`
    await client`INSERT INTO script_batches (id, account_id, project_id, batch_index, label, status, start_episode_number) VALUES ('old', 'a', 'p', 1, 'Old draft', 'draft', 1)`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('additive migration is idempotent and repository round-trips provenance independently of analysis', async () => {
    await upgradeScriptSplitPlans(client)
    await upgradeScriptSplitPlans(client)
    const repository = new DrizzleSeriesRepository(drizzle({ client }) as MinaDbClient)
    expect((await repository.findScriptBatch('a', 'old'))?.label).toBe('Old draft')
    const snapshot = { scriptId: 'script', sourceVersion: 1 as const, sourceHash: splitContentHash('正文'), sourceLength: 2,
      episodes: [{ number: 1, title: '一', start: 0, end: 2, episodeId: 'ep', documentId: 'doc', documentVersion: 7 }] }
    await repository.createScriptBatch({ accountId: 'a', projectId: 'p', id: 'new', batchIndex: 2, label: 'Imported',
      startEpisodeNumber: 1, importSource: 'script_workbench', importSnapshot: snapshot, timestamp: new Date().toISOString() })
    await repository.updateScriptBatch({ accountId: 'a', batchId: 'new', summary: null, outline: [], timestamp: new Date().toISOString() })
    expect((await repository.findScriptBatch('a', 'new'))?.importSnapshot).toEqual(snapshot)
  })
})

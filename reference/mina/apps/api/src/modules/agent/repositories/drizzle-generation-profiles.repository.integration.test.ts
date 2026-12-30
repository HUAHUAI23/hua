import '../../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { getDefaultGenerationProfile } from '@mina/contracts/modules/agent/generation-profile'

import type { MinaDbClient } from '../../../db/client'
import { normalizePostgresUrl } from '../../../db/database-url'
import { createSchemaTables } from '../../../test/db/create-schema-tables'
import { DrizzleGenerationProfilesRepository } from './drizzle-generation-profiles.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `generation_profiles_test_${crypto.randomUUID().replaceAll('-', '')}`
const defaults = getDefaultGenerationProfile()
const at = (minute: number) => `2026-10-04T00:${String(minute).padStart(2, '0')}:00.000Z`

/**
 * The account row and the project/canvas layers share one table and are told
 * apart only by partial unique indexes, which every upsert names as its
 * conflict target. The in-memory double cannot check that inference, so this
 * runs the real statements.
 */
describe.skipIf(!databaseUrl)('generation profile layers against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleGenerationProfilesRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['generation_profiles'])
    repository = new DrizzleGenerationProfilesRepository(drizzle({ client }) as MinaDbClient)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  test('the account row, a project layer and a canvas layer upsert independently', async () => {
    const project = { id: 'project_1', type: 'project' as const }
    const canvas = { id: 'workflow_1', type: 'workflow' as const }
    await repository.upsertProfile({ accountId: 'account_1', id: 'gp_account', imageDefaults: defaults.imageDefaults, timestamp: at(0), videoDefaults: defaults.videoDefaults })
    await repository.upsertLayer({ accountId: 'account_1', id: 'gp_project', imageDefaults: null, scope: project, timestamp: at(1), videoDefaults: defaults.videoDefaults })
    await repository.upsertLayer({ accountId: 'account_1', id: 'gp_canvas', imageDefaults: defaults.imageDefaults, scope: canvas, timestamp: at(2), videoDefaults: null })

    // A second write to each lands on the same row instead of adding one.
    const changedVideo = { ...defaults.videoDefaults, defaultDurationSeconds: 9 }
    await repository.upsertProfile({ accountId: 'account_1', id: 'gp_account_2', imageDefaults: defaults.imageDefaults, timestamp: at(3), videoDefaults: changedVideo })
    await repository.upsertLayer({ accountId: 'account_1', id: 'gp_project_2', imageDefaults: null, scope: project, timestamp: at(4), videoDefaults: null })
    await repository.upsertLayer({ accountId: 'account_1', id: 'gp_canvas_2', imageDefaults: null, scope: canvas, timestamp: at(5), videoDefaults: changedVideo })

    const [row] = await client<{ count: string }[]>`SELECT count(*)::text AS count FROM generation_profiles`
    expect(row?.count).toBe('3')
    await expect(repository.findAccountProfile('account_1')).resolves.toMatchObject({ id: 'gp_account', videoDefaults: { defaultDurationSeconds: 9 } })
    await expect(repository.findLayer({ accountId: 'account_1', scope: project })).resolves.toMatchObject({ imageDefaults: null, videoDefaults: null })
    await expect(repository.findLayer({ accountId: 'account_1', scope: canvas })).resolves.toMatchObject({ imageDefaults: null, videoDefaults: { defaultDurationSeconds: 9 } })
    await expect(repository.findLayer({ accountId: 'account_2', scope: canvas })).resolves.toBeUndefined()
    const change = { accountId: 'account_1', id: 'gp_switch', imageDefaults: null, scope: canvas,
      timestamp: at(6), videoDefaults: null, realPersonMode: true, onlyRealPersonMode: true }
    const db = drizzle({ client }) as MinaDbClient
    await expect(db.transaction(async tx => {
      await repository.upsertLayer(change, tx)
      throw new Error('revoked switch')
    })).rejects.toThrow('revoked switch')
    expect((await repository.findLayer({ accountId: 'account_1', scope: canvas }))?.realPersonMode).not.toBe(true)
    await db.transaction(tx => repository.upsertLayer(change, tx))
    expect(await repository.findLayer({ accountId: 'account_1', scope: canvas }))
      .toMatchObject({ realPersonMode: true, videoDefaults: { defaultDurationSeconds: 9 } })
  })
})

import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { getDefaultGenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeModelPreferences } from '../../db/upgrade-model-preferences'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleGenerationProfilesRepository } from '../agent/repositories/drizzle-generation-profiles.repository'
import { DrizzleProjectRepository } from '../projects/projects.drizzle-repository'
import { DrizzleWorkflowDefinitionRepository } from '../workflows/repositories/drizzle-workflow-definition.repository'
import { DrizzleModelPreferencesRepository } from './model-preferences.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `model_preferences_test_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('model preferences persistence in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: DrizzleModelPreferencesRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await client`CREATE TABLE accounts (id text PRIMARY KEY)`
    await client`INSERT INTO accounts (id) VALUES ('account'), ('other')`
    await upgradeModelPreferences(client)
    await createSchemaTables(client, ['generation_profiles', 'projects', 'workflows', 'project_workflows'], ['accounts'])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleModelPreferencesRepository(db)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })
  test('upgrade is repeatable; per-role and per-scope updates preserve other defaults', async () => {
    await repository.save('account', { assistant: 'official-a', review: 'review-a' })
    await upgradeModelPreferences(client)
    await Promise.all([repository.save('account', { assistant: 'official-b' }), repository.save('account', { fast: 'fast-a' })])
    const scope = { type: 'workflow' as const, id: 'canvas' }
    await repository.save('account', { assistant: 'workspace-a' }, scope)
    expect(await repository.find('account')).toEqual({ assistant: 'official-b', script: null, fast: 'fast-a', review: 'review-a', video: null, audio: null })
    expect((await repository.find('account', scope))?.assistant).toBe('workspace-a')
    expect(await repository.find('other')).toBeUndefined()
    await repository.save('account', { assistant: null }, scope)
    expect((await repository.find('account', scope))?.assistant).toBeNull()
  })
  test('workspace creation persists its model and rolls back metadata if the preference write fails', async () => {
    const projects = new DrizzleProjectRepository(db), workflows = new DrizzleWorkflowDefinitionRepository(db)
    const common = { accountId: 'account', name: 'Workspace', timestamp: new Date().toISOString(), assistantModel: 'official-a' }
    await projects.create({ ...common, id: 'project', workflowIds: [] })
    await workflows.create({ ...common, id: 'workflow', version: 1 })
    expect((await repository.find('account', { type: 'project', id: 'project' }))?.assistant).toBe('official-a')
    expect((await repository.find('account', { type: 'workflow', id: 'workflow' }))?.assistant).toBe('official-a')
    // Force a unique-scope collision after the metadata INSERT, proving the shared transaction.
    await repository.save('account', { assistant: 'existing' }, { type: 'workflow', id: 'collision' })
    await expect(workflows.create({ ...common, id: 'collision', version: 1 })).rejects.toThrow()
    expect(await workflows.findById('collision')).toBeUndefined()
    await repository.save('account', { assistant: 'existing' }, { type: 'project', id: 'collision' })
    await expect(projects.create({ ...common, id: 'collision', workflowIds: [] })).rejects.toThrow()
    expect(await projects.findById('account', 'collision')).toBeUndefined()
  })
  test('a partial media save never overwrites another tab’s newer default', async () => {
    const profiles = new DrizzleGenerationProfilesRepository(db), defaults = getDefaultGenerationProfile()
    const common = { accountId: 'account', id: 'profile', timestamp: new Date().toISOString() }
    await profiles.upsertProfile({ ...defaults, ...common })
    const changedVideo = { ...defaults.videoDefaults, defaultDurationSeconds: 9 }
    await profiles.upsertProfile({ ...common, imageDefaults: defaults.imageDefaults, videoDefaults: changedVideo, updateKinds: ['videoDefaults'] })
    // An older tab still submits stale video data, but intends to update only image defaults.
    const saved = await profiles.upsertProfile({ ...defaults, ...common, imageDefaults: { ...defaults.imageDefaults, model: 'changed-image' }, updateKinds: ['imageDefaults'] })
    expect(saved.videoDefaults.defaultDurationSeconds).toBe(9)
    expect(saved.imageDefaults.model).toBe('changed-image')
  })
})

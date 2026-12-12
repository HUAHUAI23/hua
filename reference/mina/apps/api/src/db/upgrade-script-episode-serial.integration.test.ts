import '../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from './client'
import { normalizePostgresUrl } from './database-url'
import { upgradeScriptEpisodeSerial } from './upgrade-script-episode-serial'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { DrizzleScreenwritingRuntimeRepository } from '../modules/screenwriting/runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from '../modules/screenwriting/screenwriting.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const suffix = crypto.randomUUID().replaceAll('-', '')
const tables = ['accounts', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'script_configuration_requests', 'scripts',
  'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_documents', 'script_document_versions',
  'script_episodes']

describe.skipIf(!url)('script episode serial additive upgrade and auto-write state', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql, db: MinaDbClient
  const shape = async (client: postgres.Sql) => ({
    columns: (await client`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name, column_name`).map(row => Object.values(row).join('|')),
  })
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    const open = async (name: string) => {
      await admin.unsafe(`CREATE SCHEMA "${name}"`)
      const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', name)
      return postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    }
    upgraded = await open(`serial_upgrade_old_${suffix}`); fresh = await open(`serial_upgrade_new_${suffix}`)
    await createSchemaTables(upgraded, tables)
    await upgraded`ALTER TABLE script_stage_runs DROP COLUMN auto_write`
    await upgraded`ALTER TABLE script_documents DROP COLUMN auto_adopted_version`
    await createSchemaTables(fresh, tables)
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account', 'user', 'Test', 'test/account')`
    db = drizzle({ client: upgraded }) as MinaDbClient
  })
  afterAll(async () => {
    await upgraded?.end({ timeout: 1 }); await fresh?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "serial_upgrade_old_${suffix}" CASCADE`)
      await admin.unsafe(`DROP SCHEMA IF EXISTS "serial_upgrade_new_${suffix}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  test('matches a fresh schema and repeats safely', async () => {
    await upgradeScriptEpisodeSerial(upgraded)
    expect(await shape(upgraded)).toEqual(await shape(fresh))
    await upgradeScriptEpisodeSerial(upgraded)
    expect(await shape(upgraded)).toEqual(await shape(fresh))
  })

  test('one worker holds an auto-write lease; a silent one is taken over; review marks follow adoption', async () => {
    const runtime = new DrizzleScreenwritingRuntimeRepository(db), repository = new DrizzleScreenwritingRepository(db)
    const now = new Date().toISOString(), scope = { accountId: 'account', scriptId: 'serial', stage: 3 }
    await repository.createScript({ accountId: 'account', id: 'serial', title: '连写', initialInput: '', locale: 'zh-Hans', timestamp: now })
    await runtime.ensureSession({ accountId: 'account', id: 'session', scriptId: 'serial', stage: 3, timestamp: now })
    await runtime.createStageRun({ accountId: 'account', id: 'run', scriptId: 'serial', sessionId: 'session', stage: 3, cursorFrom: 1, cursorTo: 1, status: 'running', timestamp: now })
    await runtime.writeAutoWrite({ ...scope, timestamp: now, value: { from: 1, toEpisode: 3, status: 'running', written: [], retries: 0, heartbeatAt: now } })
    const claimed = await runtime.claimAutoWrite({ ...scope, owner: 'a', staleBefore: new Date(Date.now() - 60_000).toISOString(), timestamp: now })
    expect(claimed).toMatchObject({ owner: 'a', toEpisode: 3 })
    expect(await runtime.claimAutoWrite({ ...scope, owner: 'b', staleBefore: new Date(Date.now() - 60_000).toISOString(), timestamp: now })).toBeUndefined()
    // Progress is written only by the lease holder.
    expect(await runtime.writeAutoWrite({ ...scope, owner: 'b', timestamp: now, value: { ...claimed!, written: [9] } })).toBe(false)
    expect(await runtime.writeAutoWrite({ ...scope, owner: 'a', timestamp: now, value: { ...claimed!, written: [1] } })).toBe(true)
    expect(await runtime.listStaleAutoWrites({ staleBefore: new Date(Date.now() - 60_000).toISOString(), limit: 10 })).toEqual([])
    const later = new Date(Date.now() + 60_000).toISOString()
    expect(await runtime.listStaleAutoWrites({ staleBefore: later, limit: 10 })).toEqual([scope])
    expect(await runtime.claimAutoWrite({ ...scope, owner: 'b', staleBefore: later, timestamp: later })).toMatchObject({ owner: 'b', written: [1] })
    expect((await runtime.findStageRunStatus('account', 'serial', 3))?.autoWrite).toMatchObject({ owner: 'b', written: [1] })

    const document = await repository.createDocument({ accountId: 'account', docType: 'episode_beatsheet', scriptId: 'serial', id: 'outline', title: '第1集', content: '细纲', versionId: 'outline-v1', timestamp: now })
    await repository.finalizeDocument({ accountId: 'account', documentId: document.id, timestamp: now })
    await repository.markAutoAdopted({ accountId: 'account', scriptId: 'serial', documentIds: [document.id], pending: true })
    const marked = (await repository.listDocumentSummaries({ accountId: 'account', scriptId: 'serial' }))[0]!
    expect(marked.autoAdoptedVersion).toBe(marked.finalizedVersion)
    await repository.markAutoAdopted({ accountId: 'account', scriptId: 'serial', documentIds: [document.id], pending: false })
    expect((await repository.listDocumentSummaries({ accountId: 'account', scriptId: 'serial' }))[0]?.autoAdoptedVersion).toBeUndefined()
  })
})

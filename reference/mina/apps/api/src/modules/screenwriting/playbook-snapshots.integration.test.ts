import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradePlaybookSnapshots } from '../../db/upgrade-playbook-snapshots'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { resolveScriptPlaybook } from './capability/playbook-resolution'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `playbook_snapshots_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('pinned playbook versions on isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, runtime: DrizzleScreenwritingRuntimeRepository
  const timestamp = '2026-10-01T12:00:00.000Z', snapshot = resolveScriptPlaybook('en'), queries: string[] = []
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 5, onnotice() {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author'),('other','user','Other','other')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en'),('other-story','other','Other','en')`
    runtime = new DrizzleScreenwritingRuntimeRepository(drizzle({ client, logger: { logQuery(query) { queries.push(query) } } }) as MinaDbClient)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })
  const create = async (stage: number, accountId = 'author', scriptId = 'story') => {
    const session = await runtime.ensureSession({ accountId, scriptId, stage, id: `${accountId}-session-${stage}`, timestamp })
    return runtime.createStageRun({ accountId, scriptId, stage, sessionId: session.id, id: `${accountId}-stage-${stage}`,
      status: 'running', timestamp, playbookSnapshot: snapshot, playbookVersionTag: snapshot.fingerprint })
  }

  test('stages reuse exact immutable versions within their account and return pinned methods after CAS updates', async () => {
    const first = await create(1), second = await create(2)
    expect(first.playbookSnapshot).toEqual(snapshot); expect(second.playbookSnapshot).toEqual(snapshot)
    const rows = await client`SELECT playbook_snapshot,playbook_snapshot_id FROM script_stage_runs ORDER BY stage`
    expect(rows.every(row => row.playbook_snapshot === null)).toBe(true)
    expect(rows[0]!.playbook_snapshot_id).toBe(rows[1]!.playbook_snapshot_id)
    expect((await client`SELECT count(*)::int AS n FROM script_playbook_snapshots`)[0]!.n).toBe(1)
    const updated = await runtime.updateStageRun({ accountId: 'author', scriptId: 'story', stage: 1, expectedStateRevision: first.stateRevision!,
      status: 'awaiting_checkpoint', timestamp })
    expect(updated?.playbookSnapshot).toEqual(snapshot)
    expect(updated?.stateRevision).toBe(first.stateRevision! + 1)
    await expect(runtime.updateStageRun({ accountId: 'author', scriptId: 'story', stage: 1,
      expectedStateRevision: first.stateRevision!, status: 'stage_done', timestamp })).rejects.toThrow('SCRIPT_STAGE_STATE_CONFLICT')
    expect((await runtime.listStageRuns('author', 'story')).map(run => run.playbookSnapshot)).toEqual([snapshot, snapshot])
    expect(await runtime.findStageRun('other', 'story', 1)).toBeUndefined()
  })

  test('status queries omit method bodies; equal content in another account has an independent version and cannot be rebound', async () => {
    await create(1, 'other', 'other-story')
    expect((await client`SELECT count(*)::int AS n FROM script_playbook_snapshots`)[0]!.n).toBe(2)
    queries.length = 0
    expect((await runtime.findStageRunStatus('author', 'story', 1))?.playbookSnapshot).toBeUndefined()
    expect(queries).toHaveLength(1); expect(queries[0]).not.toContain('playbook_snapshot')
    const [other] = await client`SELECT id FROM script_playbook_snapshots WHERE account_id = 'other'`
    await expect((async () => await client`UPDATE script_stage_runs SET playbook_snapshot_id = ${other!.id} WHERE id = 'author-stage-1'`)())
      .rejects.toMatchObject({ code: '23503' })
  })

  test('internal status updates omit method payloads while preserving CAS and pinned full reads', async () => {
    const before = await runtime.findStageRun('author', 'story', 1)
    queries.length = 0
    const updated = await runtime.updateStageRun({ accountId: 'author', scriptId: 'story', stage: 1,
      expectedStateRevision: before!.stateRevision!, status: 'stage_done', timestamp, includePlaybookSnapshot: false })
    expect(updated?.playbookSnapshot).toBeUndefined()
    expect(updated?.stateRevision).toBe(before!.stateRevision! + 1)
    expect(queries).toHaveLength(1)
    expect(queries[0]).not.toContain('playbook_snapshot')
    expect((await runtime.findStageRun('author', 'story', 1))?.playbookSnapshot).toEqual(snapshot)
    await expect(runtime.updateStageRun({ accountId: 'author', scriptId: 'story', stage: 1,
      expectedStateRevision: before!.stateRevision!, status: 'running', timestamp, includePlaybookSnapshot: false }))
      .rejects.toThrow('SCRIPT_STAGE_STATE_CONFLICT')
  })

  test('failed stage creation rolls back a newly created method version with its transaction', async () => {
    const changed = { ...snapshot, title: 'Uncommitted version' }
    const [before] = await client`SELECT count(*)::int AS n FROM script_playbook_snapshots`
    await expect(runtime.createStageRun({ accountId: 'author', scriptId: 'story', stage: 3, sessionId: 'missing-session',
      id: 'failed-stage', status: 'running', timestamp, playbookSnapshot: changed })).rejects.toMatchObject({ cause: { code: '23503' } })
    expect((await client`SELECT count(*)::int AS n FROM script_playbook_snapshots`)[0]!.n).toBe(before!.n)
    expect(await runtime.findStageRun('author', 'story', 3)).toBeUndefined()
  })

  test('legacy reads and idempotent bounded backfill preserve pinned content and stage revisions', async () => {
    const legacy = { ...snapshot, title: 'Legacy method' }
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,playbook_snapshot,state_revision)
      VALUES ('legacy','author','story',4,${JSON.stringify(legacy)}::text::jsonb,42)`
    expect((await runtime.findStageRun('author', 'story', 4))?.playbookSnapshot).toEqual(legacy)
    await upgradePlaybookSnapshots(client); await upgradePlaybookSnapshots(client)
    expect((await runtime.findStageRun('author', 'story', 4))).toMatchObject({ playbookSnapshot: legacy, stateRevision: 42 })
    expect((await client`SELECT playbook_snapshot FROM script_stage_runs WHERE id = 'legacy'`)[0]!.playbook_snapshot).toBeNull()
    expect((await client`SELECT count(*)::int AS n FROM script_playbook_snapshots WHERE account_id = 'author'`)[0]!.n).toBe(2)
  })

  test('upgrade creates absent version storage and the owner reference on a legacy schema', async () => {
    const legacyScope = `${scope}_legacy`, legacyUrl = new URL(url!)
    legacyUrl.searchParams.set('search_path', legacyScope)
    const legacyClient = postgres(legacyUrl.toString(), { max: 1, onnotice() {} })
    try {
      await admin.unsafe(`CREATE SCHEMA "${legacyScope}"`)
      await createSchemaTables(legacyClient, ['accounts', 'scripts', 'script_stage_runs'])
      await legacyClient`ALTER TABLE script_stage_runs DROP COLUMN playbook_snapshot_id`
      await legacyClient`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
      await legacyClient`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en')`
      await legacyClient`INSERT INTO script_stage_runs(id,account_id,script_id,stage,playbook_snapshot) VALUES ('stage','author','story',1,${JSON.stringify(snapshot)}::text::jsonb)`
      await upgradePlaybookSnapshots(legacyClient); await upgradePlaybookSnapshots(legacyClient)
      const reader = new DrizzleScreenwritingRuntimeRepository(drizzle({ client: legacyClient }) as MinaDbClient)
      expect((await reader.findStageRun('author', 'story', 1))?.playbookSnapshot).toEqual(snapshot)
      expect((await legacyClient`SELECT playbook_snapshot FROM script_stage_runs`)[0]!.playbook_snapshot).toBeNull()
    } finally { await legacyClient.end(); await admin.unsafe(`DROP SCHEMA IF EXISTS "${legacyScope}" CASCADE`) }
  })
})

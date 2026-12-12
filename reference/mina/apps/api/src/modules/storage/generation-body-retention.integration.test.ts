import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import type { MinaDbClient } from '../../db/client'
import { scriptGenerationTargets } from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeGenerationTargets } from '../../db/upgrade-generation-targets'
import { DrizzleGenerationTargetStore } from '../screenwriting/generation-target-store.drizzle-repository'
import { DrizzleGenerationBodyRetention } from '../screenwriting/generation-body-retention.drizzle-repository'
import { RuntimeRetentionService } from './runtime-retention.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `generation_gc_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000
const iso = (time: number) => new Date(time).toISOString()
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

describe.skipIf(!url)('reference-protected generation-body retention, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now: number, service: RuntimeRetentionService
  const policy = (batchSize = 100) => {
    const value = retentionPolicyWithAllDisabled()
    value.rules.temporaryText = { enabled: true, days: 7 }; value.batchSize = batchSize
    return value
  }
  const seed = async (id: string, before = 'Old preview 🐈', created = START + DAY, retired = START + 2 * DAY) => {
    const accountId = 'account', stageRunId = `stage-${id}`, stepRunId = `step-${id}`, roundId = `round-${id}`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES (${id},${accountId},${id},'en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status,updated_at)
      VALUES (${stageRunId},${accountId},${id},1,'stage_done',${iso(retired)})`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status)
      VALUES (${stepRunId},${accountId},${stageRunId},1,1,'succeeded')`
    const configId = `config-${id}`, requestId = `request-${id}`
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record)
      VALUES (${configId},${accountId},${stageRunId},${JSON.stringify({ id: configId, accountId, stageRunId })}::jsonb)`
    const record = { id: roundId, accountId, stageRunId, configId, requestId, attemptsUsed: 0, tokensUsed: 0,
      status: 'completed', targetTasks: [] }
    await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record)
      VALUES (${roundId},${accountId},${stageRunId},${configId},${requestId},${JSON.stringify(record)}::jsonb)`
    const owner = { accountId, stageRunId, roundId, stepRunId }
    const task = { id: `target-${id}`, documentId: `doc-${id}`, docType: 'custom_material' as const, sectionId: 'sec_body',
      stepRunId, inputHash: 'stable', status: 'running' as const, content: before, createdAt: iso(created), updatedAt: iso(created) }
    await db.transaction(async tx => {
      await tx.execute(sql`select id from script_stage_runs where id = ${stageRunId} for update`)
      const store = new DrizzleGenerationTargetStore(tx as unknown as MinaDbClient)
      await store.create(owner, task, 0)
      await store.save({ ...owner, taskId: task.id, content: 'Saved final manuscript 🐈', status: 'complete', timestamp: iso(retired) })
    })
    return { ...owner, task, before, scriptId: id }
  }
  const borrowOld = async (source: Awaited<ReturnType<typeof seed>>) => {
    const [row] = await new DrizzleGenerationTargetStore(db).rows('account', source.roundId)
    await db.insert(scriptGenerationTargets).values({ ...row!, id: `borrower-${source.scriptId}`, ordinal: 1, documentId: `borrower-doc-${source.scriptId}`,
      bodySourceId: source.task.id, bodyRevision: 0, nextSequence: 1,
      contentLength: source.before.length, contentHash: digest(source.before),
      metadata: { ...source.task, id: `borrower-${source.scriptId}`, status: 'complete', documentId: `borrower-doc-${source.scriptId}`, reusedFromId: source.task.id } })
  }
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, onnotice() {} }); db = drizzle({ client }) as MinaDbClient
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_stage_runs', 'script_step_runs',
      'script_generation_configs', 'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks',
      'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','gc@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test')`
  })
  beforeEach(async () => {
    await client`TRUNCATE scripts, runtime_retention_settings, runtime_retention_runs CASCADE`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('only old unreferenced replacements expire; current, borrowed, unfinished and legacy bodies remain byte-identical', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    const safe = await seed('safe'), borrowed = await seed('borrowed'), active = await seed('active')
    await seed('paused'); await seed('running-step'); await seed('pre-policy', 'Legacy preview', START - DAY)
    await seed('recent', 'Recently replaced', START + DAY, START + 19 * DAY)
    await seed('legacy-unknown')
    await client`UPDATE script_generation_target_chunks SET created_at = NULL WHERE task_id = 'target-legacy-unknown'`
    await client`UPDATE script_stage_runs SET status = 'running' WHERE id = ${active.stageRunId}`
    await client`UPDATE script_generation_rounds SET record = record || '{"status":"paused"}'::jsonb WHERE id = 'round-paused'`
    await client`UPDATE script_step_runs SET status = 'running' WHERE id = 'step-running-step'`
    await borrowOld(borrowed)
    now = START + 20 * DAY
    expect((await service.preview()).temporaryText).toBe(1)
    expect((await service.sweep())?.temporaryText).toBe(1)
    expect(await client`SELECT * FROM script_generation_target_chunks WHERE task_id = ${safe.task.id} AND body_revision = 0`).toHaveLength(0)
    const store = new DrizzleGenerationTargetStore(db)
    expect((await store.read('account', safe.roundId))[0]?.content).toBe('Saved final manuscript 🐈')
    expect((await store.read('account', borrowed.roundId)).map(row => row.content)).toEqual(['Saved final manuscript 🐈', borrowed.before])
    expect(await client`SELECT * FROM script_generation_target_chunks WHERE body_revision = 0`).toHaveLength(7)
    expect((await service.listRuns()).items[0]?.temporaryText).toBe(1)
    expect(await store.read('other-account', safe.roundId)).toEqual([])
  })

  test('chunk limits share the audit batch budget and replicas cannot collect the same batch', async () => {
    const configured = policy(2); configured.rules.cleanupAudit = { days: 1, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    const target = await seed('large', 'p'.repeat(70_000))
    for (const id of ['audit-1', 'audit-2']) await client`INSERT INTO runtime_retention_runs(id,revision,call_requests,cleanup_audit,started_at,finished_at)
      VALUES (${id},1,0,0,${iso(START)},${iso(START)})`
    now += 20 * DAY
    expect(await service.preview()).toMatchObject({ temporaryText: 2, cleanupAudit: 0 })
    const peers = await Promise.all([service.sweep(), new RuntimeRetentionService(db, () => now).sweep()])
    expect(peers.filter(Boolean)).toHaveLength(1)
    expect(peers.find(Boolean)).toMatchObject({ temporaryText: 2, cleanupAudit: 0 })
    now += 11 * 60_000
    expect(await service.preview()).toMatchObject({ temporaryText: 1, cleanupAudit: 1 })
    expect(await service.sweep()).toMatchObject({ temporaryText: 1, cleanupAudit: 1 })
    now += 11 * 60_000
    expect(await service.sweep()).toMatchObject({ temporaryText: 0, cleanupAudit: 1 })
    now += 11 * 60_000
    expect(await service.sweep()).toBeUndefined()
    expect((await new DrizzleGenerationTargetStore(db).read('account', target.roundId))[0]?.content).toBe('Saved final manuscript 🐈')
    expect((await client`SELECT sum(octet_length(content))::int AS bytes FROM script_generation_target_chunks`)[0]?.bytes)
      .toBe(Buffer.byteLength('Saved final manuscript 🐈'))
    for (const run of (await service.listRuns()).items) expect(run.temporaryText + run.cleanupAudit).toBeLessThanOrEqual(2)
  })

  test('a writer holding the stage fence is skipped and newly active work is protected after commit', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    const target = await seed('busy'); now += 20 * DAY
    await db.transaction(async tx => {
      await tx.execute(sql`select id from script_stage_runs where id = ${target.stageRunId} for update`)
      await tx.execute(sql`update script_stage_runs set status = 'running' where id = ${target.stageRunId}`)
      expect((await service.preview()).temporaryText).toBe(1)
      expect(await service.sweep()).toBeUndefined()
    })
    now += 11 * 60_000
    expect((await service.preview()).temporaryText).toBe(0)
    expect(await service.sweep()).toBeUndefined()
    expect(await client`SELECT * FROM script_generation_target_chunks WHERE task_id = ${target.task.id}`).toHaveLength(2)
  })

  test('MVCC readers keep their old body snapshot while cleanup commits', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    const target = await seed('reader'); now += 20 * DAY
    await db.transaction(async tx => {
      const store = new DrizzleGenerationTargetStore(tx as unknown as MinaDbClient)
      await tx.execute(sql`select task_id from script_generation_target_chunks where task_id = ${target.task.id}`)
      const oldRows = (await store.rows('account', target.roundId)).map(row => ({ ...row, bodyRevision: 0,
        nextSequence: 1, contentLength: target.before.length, contentHash: digest(target.before), metadata: target.task }))
      expect((await service.sweep())?.temporaryText).toBe(1)
      expect((await store.hydrate(oldRows))[0]?.content).toBe(target.before)
    }, { isolationLevel: 'repeatable read' })
    expect(await client`SELECT * FROM script_generation_target_chunks WHERE task_id = ${target.task.id} AND body_revision = 0`).toHaveLength(0)
  })

  test('a reference committed after candidate selection is rechecked before deleting its body', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    const target = await seed('new-reference'); now += 20 * DAY
    await db.transaction(async tx => {
      const adapter = new DrizzleGenerationBodyRetention(tx as unknown as MinaDbClient)
      let inserted = false
      const count = await adapter.sweep({ cutoff: new Date(now - 7 * DAY), newDataFrom: new Date(START), limit: 100 }, async () => {
        if (!inserted) { inserted = true; await borrowOld(target) }
      })
      expect(inserted).toBe(true)
      expect(count).toBe(0)
    })
    expect((await service.preview()).temporaryText).toBe(0)
    expect((await new DrizzleGenerationTargetStore(db).read('account', target.roundId)).map(item => item.content))
      .toEqual(['Saved final manuscript 🐈', target.before])
  })

  test('audit failure rolls back chunk removal and scheduling in the same transaction', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 }); const target = await seed('rollback')
    const [settings] = await client`SELECT next_sweep_at FROM runtime_retention_settings`
    await client`CREATE FUNCTION reject_gc_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$`
    await client`CREATE TRIGGER reject_gc_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION reject_gc_audit()`
    try {
      now += 20 * DAY
      await expect(service.sweep()).rejects.toMatchObject({ cause: { code: 'P0001', message: 'synthetic audit failure' } })
      expect(await client`SELECT * FROM script_generation_target_chunks WHERE task_id = ${target.task.id}`).toHaveLength(2)
      expect((await client`SELECT next_sweep_at FROM runtime_retention_settings`)[0]?.next_sweep_at).toEqual(settings!.next_sweep_at)
      expect((await service.listRuns()).items).toHaveLength(0)
    } finally {
      await client`DROP TRIGGER reject_gc_audit ON runtime_retention_runs`; await client`DROP FUNCTION reject_gc_audit()`
    }
  })

  test('permanent retention keeps replaced bodies and legacy schema upgrade does not invent deletion eligibility', async () => {
    const configured = policy(); configured.rules.temporaryText.days = 'forever'
    await service.update('admin', { policy: configured, expectedRevision: 0 }); const target = await seed('migration')
    now += 20 * DAY
    expect((await service.preview()).temporaryText).toBe(0)
    expect(await service.sweep()).toBeUndefined()
    await client`ALTER TABLE script_generation_target_chunks DROP COLUMN created_at, DROP COLUMN retired_at`
    await upgradeGenerationTargets(client); await upgradeGenerationTargets(client)
    expect((await client`SELECT created_at,retired_at FROM script_generation_target_chunks`).every(row => row.created_at === null && row.retired_at === null)).toBe(true)
    expect((await new DrizzleGenerationTargetStore(db).read('account', target.roundId))[0]?.content).toBe('Saved final manuscript 🐈')
    await service.update('admin', { policy: policy(), expectedRevision: 1 })
    now += 20 * DAY
    expect((await service.preview()).temporaryText).toBe(0)
    expect(await service.sweep()).toBeUndefined()
  })
})

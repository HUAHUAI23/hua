import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { ModelCallProgress } from '@mina/contracts/schemas/model-call'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeModelProgress } from '../../db/upgrade-model-progress'
import { ScriptModelProgressService } from './services/script-model-progress.service'
import { InMemoryScriptEventBus } from './screenwriting-event-bus'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { RuntimeRetentionService } from '../storage/runtime-retention.service'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `model_progress_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T12:00:00.000Z'), DAY = 86_400_000
describe.skipIf(!url)('independent latest model progress, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let service: ScriptModelProgressService, bus: InMemoryScriptEventBus, sent: ScriptRunEvent[], now: number, writes: number
  const trace = { accountId: 'author', scriptId: 'story', stepRunId: 'step', purpose: 'creative' as const, attempt: 0 }
  const observation = (patch: Partial<ModelCallProgress> = {}): ModelCallProgress => ({ modelCallId: 'call', modelState: 'text',
    modelCallStartedAt: START, modelObservedAt: now, modelTextCharacters: 12, modelReasoningEvents: 0, modelProgressEvents: 1, ...patch })
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 5, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_event_streams',
      'script_run_events', 'script_model_progress', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results', 'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','admin@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','admin','Author','author'),('other','admin','Other','other')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en'),('other-story','other','Other','en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES ('stage','author','story',1,'running')`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('step','author','stage',1,1,'running')`
    db = drizzle({ client, logger: { logQuery(query) { if (query.startsWith('insert into "script_model_progress"')) writes++ } } }) as MinaDbClient
  })
  beforeEach(async () => {
    await client`TRUNCATE script_model_progress,script_run_events,script_event_streams,runtime_retention_settings,runtime_retention_runs`
    await client`UPDATE scripts SET deleted_at = null`
    await client`UPDATE script_stage_runs SET status = 'running',updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_step_runs SET status = 'running'`
    await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch) VALUES ('story','author',7,0,'epoch')`
    now = START; writes = 0; sent = []; bus = new InMemoryScriptEventBus(); bus.subscribe('story', row => sent.push(row))
    service = new ScriptModelProgressService(db, bus, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('120 realtime observations become three paced saves and an immediate final snapshot', async () => {
    const [before] = await client`SELECT xmin::text AS revision FROM scripts WHERE id = 'story'`
    for (let i = 0; i < 120; i++) { now = START + i * 100; await service.record(trace, observation({ modelTextCharacters: i })) }
    expect(writes).toBe(3)
    await service.record(trace, observation({ modelTextCharacters: 119, modelCallFinished: true }))
    expect(writes).toBe(4); expect(sent).toHaveLength(121)
    expect(sent.every(row => row.type === 'stream.progress' && row.sequence === 7)).toBe(true)
    const stored = await new ScriptModelProgressService(db, bus).list('author', 'story')
    expect(stored).toHaveLength(1)
    expect(stored[0]?.payload).toMatchObject({ modelTextCharacters: 119, modelCallFinished: true })
    expect((await client`SELECT count(*)::integer AS n FROM script_run_events`)[0]!.n).toBe(0)
    expect((await client`SELECT last_sequence FROM script_event_streams`)[0]!.last_sequence).toBe(7)
    expect((await client`SELECT xmin::text AS revision FROM scripts WHERE id = 'story'`)[0]!.revision).toBe(before!.revision)
  })

  test('state transitions persist immediately and terminal observations cannot be revived', async () => {
    await service.record(trace, observation({ modelState: 'reasoning' }))
    now++
    await service.record(trace, observation({ modelState: 'text' }))
    expect(writes).toBe(2)
    now++
    await service.record(trace, observation({ modelCallFinished: true }))
    const final = (await service.list('author', 'story'))[0]
    now += 100
    await new ScriptModelProgressService(db, bus, () => now).record(trace, observation())
    expect((await service.list('author', 'story'))[0]).toEqual(final)
    now += 100
    await service.record(trace, observation({ modelCallStartedAt: now, modelTextCharacters: 0 }))
    expect((await service.list('author', 'story'))[0]?.payload.modelCallFinished).not.toBe(true)
    expect(sent).toHaveLength(4)
  })

  test('concurrent workers converge on the newest observation and do not consume durable sequence', async () => {
    const other = new ScriptModelProgressService(db, bus, () => now)
    await Promise.all([service.record(trace, observation({ modelObservedAt: START + 2, modelTextCharacters: 2 })),
      other.record(trace, observation({ modelObservedAt: START + 1, modelTextCharacters: 1 }))])
    expect((await service.list('author', 'story'))[0]?.payload.modelTextCharacters).toBe(2)
    expect((await client`SELECT count(*)::integer AS n FROM script_model_progress`)[0]!.n).toBe(1)
  })

  test('tenant/script ownership, superseded steps and deleted scripts prevent writes and reads', async () => {
    await service.record({ ...trace, accountId: 'other', scriptId: 'other-story' }, observation())
    await service.record({ ...trace, accountId: 'other' }, observation())
    expect(sent).toHaveLength(0)
    await service.record(trace, observation())
    expect(await service.list('other', 'story')).toEqual([])
    await client`UPDATE script_step_runs SET status = 'superseded' WHERE id = 'step'`
    now += 5001; await service.record(trace, observation())
    expect(sent).toHaveLength(1)
    await client`UPDATE scripts SET deleted_at = now() WHERE id = 'story'`
    expect(await service.list('author', 'story')).toEqual([])
  })

  test('the idle probe reads only the cursor and newest snapshot time, scoped to the owner', async () => {
    const runtime = new DrizzleScreenwritingRuntimeRepository(db)
    expect(await runtime.probeEvents('author', 'story')).toEqual({ stream: { lastSequence: 7, replayFloor: 0, epoch: 'epoch' } })
    await service.record(trace, observation())
    const first = await runtime.probeEvents('author', 'story')
    expect(first?.progressAt).toBeString()
    now += 5001; await service.record(trace, observation({ modelTextCharacters: 40 }))
    expect((await runtime.probeEvents('author', 'story'))?.progressAt).not.toBe(first?.progressAt)
    expect(await runtime.probeEvents('other', 'story')).toBeUndefined()
    expect(await runtime.probeEvents('other', 'other-story')).toEqual({})
    await client`UPDATE scripts SET deleted_at = now() WHERE id = 'story'`
    expect(await runtime.probeEvents('author', 'story')).toBeUndefined()
  })

  test('only schema-approved counters are stored and stream control packets cannot enter the durable log', async () => {
    await service.record(trace, { ...observation(), secretPrompt: 'must not persist' } as ModelCallProgress)
    expect(JSON.stringify(await service.list('author', 'story'))).not.toContain('secretPrompt')
    await expect(new DrizzleScreenwritingRuntimeRepository(db).appendEvent({ accountId: 'author', scriptId: 'story',
      id: 'invalid', type: 'stream.progress', payload: {}, timestamp: new Date(now).toISOString() })).rejects.toThrow()
  })

  test('retention shares the batch budget, protects active work and rotates replay epoch after removal', async () => {
    const retention = new RuntimeRetentionService(db, () => now)
    const policy = retentionPolicyWithAllDisabled(); policy.rules.processEvents = { enabled: true, days: 1 }; policy.batchSize = 1
    await retention.update('admin', { expectedRevision: 0, policy })
    now += DAY
    await service.record(trace, observation({ modelCallStartedAt: now }))
    now += 3 * DAY
    expect(await retention.preview()).toMatchObject({ processEvents: 0 })
    expect(await retention.sweep()).toBeUndefined()
    await client`UPDATE script_stage_runs SET status = 'stage_done',updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_step_runs SET status = 'succeeded'`
    now += 11 * 60_000
    expect(await retention.preview()).toMatchObject({ processEvents: 1 })
    expect(await retention.sweep()).toMatchObject({ processEvents: 1 })
    expect(await service.list('author', 'story')).toEqual([])
    const [cursor] = await client`SELECT epoch,last_sequence FROM script_event_streams`
    expect(cursor!.epoch).not.toBe('epoch'); expect(cursor!.last_sequence).toBe(7)
    const reset = await new DrizzleScreenwritingRuntimeRepository(db).listEvents('author', 'story', 7, 50, 'epoch', 0)
    expect(reset[0]?.type).toBe('stream.reset')
  })

  test('cleanup audit failure rolls back latest snapshots and epoch together', async () => {
    const retention = new RuntimeRetentionService(db, () => now)
    const policy = retentionPolicyWithAllDisabled(); policy.rules.processEvents = { enabled: true, days: 1 }
    await retention.update('admin', { expectedRevision: 0, policy })
    now += DAY; await service.record(trace, observation())
    await client`UPDATE script_stage_runs SET status = 'stage_done',updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_step_runs SET status = 'succeeded'`
    await client`CREATE FUNCTION fail_progress_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$`
    await client`CREATE TRIGGER fail_progress_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION fail_progress_audit()`
    try {
      now += 3 * DAY
      await expect(retention.sweep()).rejects.toThrow()
      expect(await service.list('author', 'story')).toHaveLength(1)
      expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).toBe('epoch')
    } finally { await client`DROP TRIGGER fail_progress_audit ON runtime_retention_runs`; await client`DROP FUNCTION fail_progress_audit()` }
  })

  test('new storage migration is additive, works from absent tables and is idempotent', async () => {
    await client`DROP TABLE script_model_progress`
    await upgradeModelProgress(client); await upgradeModelProgress(client)
    await service.record(trace, observation())
    expect(await service.list('author', 'story')).toHaveLength(1)
    expect((await client`SELECT last_sequence FROM script_event_streams`)[0]!.last_sequence).toBe(7)
  })
})

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeCastSyncJobs } from '../../db/upgrade-cast-sync-jobs'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { CastSyncJobStore, CAST_JOB_LEASE_MS } from './cast-sync-job-store'
import { ScriptCastAutomation } from './services/script-cast-automation'
import type { ScriptModelGateway } from './capability/model-gateway'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL, scope = `cast_jobs_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('durable cast indexing outbox, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let runtime: DrizzleScreenwritingRuntimeRepository, jobs: CastSyncJobStore
  let observeQuery: ((query: string) => void) | undefined
  const timestamp = '2026-10-01T12:00:00.000Z', snapshot = resolveScriptPlaybook('en')
  const definition = snapshot.stages[0]!, finalStep = definition.steps.at(-1)!.no, queries: string[] = []
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 5, onnotice() {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots',
      'script_step_runs', 'script_cast_sync_jobs', 'script_configuration_requests'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author'),('other','user','Other','other')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en')`
    db = drizzle({ client, logger: { logQuery(query) { queries.push(query); observeQuery?.(query) } } }) as MinaDbClient
    runtime = new DrizzleScreenwritingRuntimeRepository(db); jobs = new CastSyncJobStore(db)
    const session = await runtime.ensureSession({ accountId: 'author', scriptId: 'story', stage: definition.stage, id: 'session', timestamp })
    await runtime.createStageRun({ accountId: 'author', scriptId: 'story', stage: definition.stage, id: 'stage', sessionId: session.id,
      status: 'running', timestamp, playbookSnapshot: snapshot })
  })
  beforeEach(async () => {
    await client`TRUNCATE script_cast_sync_jobs,script_step_runs,script_configuration_requests CASCADE`
    await client`UPDATE scripts SET deleted_at = NULL`; queries.length = 0
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })
  const seed = async (id = 'step', step = finalStep) => {
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES (${id},'author','stage',${definition.stage},${step},'running')`
  }
  const finish = (stepRunId = 'step') => runtime.updateStepRun({ accountId: 'author', stepRunId, status: 'succeeded', finishedAt: timestamp })
  const automation = () => {
    let calls = 0
    const gateway: ScriptModelGateway = { async generateCreativeText() { throw new Error('Unexpected generation') },
      async extractStructuredData() { calls++; throw new Error('Unexpected paid indexing call') } }
    return { service: new ScriptCastAutomation(db, gateway), calls: () => calls }
  }

  test('successful completion commits exactly one job; concurrent or foreign completion cannot add another', async () => {
    await seed(); const result = await Promise.all([finish(), finish()])
    expect(result.filter(Boolean)).toHaveLength(1)
    expect(await runtime.updateStepRun({ accountId: 'other', stepRunId: 'step', status: 'succeeded', finishedAt: timestamp })).toBeUndefined()
    expect([...(await client`SELECT step_run_id,reason,status FROM script_cast_sync_jobs`)]).toEqual([{ step_run_id: 'step', reason: 'stage_result', status: 'pending' }])
  })

  test('a failed outbox insert rolls back successful completion, and caller rollback rolls back both effects', async () => {
    await seed()
    await client`CREATE FUNCTION reject_cast_job() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected outbox failure'; END $$`
    await client`CREATE TRIGGER reject_cast_job BEFORE INSERT ON script_cast_sync_jobs FOR EACH ROW EXECUTE FUNCTION reject_cast_job()`
    try { await expect(finish()).rejects.toThrow() }
    finally { await client`DROP TRIGGER reject_cast_job ON script_cast_sync_jobs`; await client`DROP FUNCTION reject_cast_job()` }
    expect((await client`SELECT status FROM script_step_runs`)[0]!.status).toBe('running')
    expect(await client`SELECT * FROM script_cast_sync_jobs`).toHaveLength(0)
    await expect(db.transaction(async tx => {
      await new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).updateStepRun({ accountId: 'author', stepRunId: 'step', status: 'succeeded', finishedAt: timestamp })
      throw new Error('caller rollback')
    })).rejects.toThrow('caller rollback')
    expect((await client`SELECT status FROM script_step_runs`)[0]!.status).toBe('running')
    expect(await client`SELECT * FROM script_cast_sync_jobs`).toHaveLength(0)
  })

  test('replicas claim once and old lease completions cannot overwrite a reclaimed lease', async () => {
    await seed(); await finish()
    const now = new Date(), claimed = await Promise.all([jobs.claim(now), new CastSyncJobStore(db).claim(now)])
    expect(claimed.filter(Boolean)).toHaveLength(1)
    const first = claimed.find(Boolean)!, second = (await jobs.claim(new Date(now.getTime() + CAST_JOB_LEASE_MS + 1)))!
    expect(second.leaseToken).not.toBe(first.leaseToken)
    await jobs.finish(first, true)
    expect((await client`SELECT status,lease_token FROM script_cast_sync_jobs`)[0]).toMatchObject({ status: 'running', lease_token: second.leaseToken })
    await jobs.finish(second, true); expect(await jobs.claim()).toBeUndefined()
  })

  test('completion waits for the stage before locking its step, preserving concurrent rollback lock order', async () => {
    await seed()
    let locked!: () => void, waiting!: () => void
    const stageLocked = new Promise<void>(resolve => { locked = resolve })
    const completionAtStage = new Promise<void>(resolve => { waiting = resolve })
    observeQuery = query => { if (query.includes('from "script_stage_runs"') && query.includes('for key share')) waiting() }
    try {
      const rollback = client.begin(async tx => {
        await tx`SELECT id FROM script_stage_runs WHERE id = 'stage' FOR UPDATE`
        locked(); await completionAtStage
        await tx`SELECT id FROM script_step_runs WHERE id = 'step' FOR UPDATE NOWAIT`
      })
      await stageLocked
      const completion = finish()
      await Promise.all([rollback, completion])
      expect((await client`SELECT status FROM script_step_runs`)[0]!.status).toBe('succeeded')
      expect(await client`SELECT * FROM script_cast_sync_jobs`).toHaveLength(1)
    } finally { observeQuery = undefined }
  })

  test('queued intermediate work skips the model, and empty repeated ticks back off historical scans', async () => {
    await seed('step', definition.steps[0]!.no); await finish()
    const h = automation(); queries.length = 0
    await h.service.tick()
    expect(h.calls()).toBe(0)
    expect((await client`SELECT response->>'status' AS status FROM script_configuration_requests`)[0]!.status).toBe('skipped')
    expect((await client`SELECT status FROM script_cast_sync_jobs`)[0]!.status).toBe('done')
    expect(queries.some(query => query.includes('from "script_step_runs"'))).toBe(false)
    queries.length = 0
    await h.service.tick(); await h.service.tick(); await h.service.tick()
    expect(queries.filter(query => query.includes('from "script_step_runs"'))).toHaveLength(1)
  })

  test('one tick drains a bounded batch, and only week-old finished jobs are pruned', async () => {
    for (const id of ['a', 'b', 'c']) { await seed(id, definition.steps[0]!.no); await finish(id) }
    const h = automation()
    await h.service.tick()
    expect(h.calls()).toBe(0)
    expect([...(await client`SELECT status, count(*)::int AS n FROM script_cast_sync_jobs GROUP BY status`)]).toEqual([{ status: 'done', n: 3 }])
    await seed('waiting', definition.steps[0]!.no); await finish('waiting')
    await client`UPDATE script_cast_sync_jobs SET updated_at = now() - interval '8 days' WHERE step_run_id IN ('a', 'waiting')`
    // Pruning is hourly; a fresh instance prunes on its first tick.
    await automation().service.tick()
    const left = await client<{ step_run_id: string; status: string }[]>`SELECT step_run_id, status FROM script_cast_sync_jobs ORDER BY step_run_id`
    // 'a' (done, old) is removed; 'waiting' was pending when pruned and is then processed.
    expect(left.map(row => row.step_run_id)).toEqual(['b', 'c', 'waiting'])
    // Its receipt still blocks the historical scan from queueing it again.
    await automation().service.tick()
    expect(await client`SELECT 1 FROM script_cast_sync_jobs WHERE step_run_id = 'a'`).toHaveLength(0)
  })

  test('a stale uncertain receipt is never resent after lease recovery; deleted scripts retire without a call', async () => {
    await seed(); await finish()
    const old = new Date(Date.now() - CAST_JOB_LEASE_MS - 1000).toISOString()
    await client`INSERT INTO script_configuration_requests(account_id,request_id,payload_hash,response,created_at)
      VALUES ('author','cast_step_step','hash',${JSON.stringify({ kind: 'cast_step', scriptId: 'story', stepRunId: 'step', status: 'running' })}::text::jsonb,${old})`
    const h = automation(); await h.service.tick(); await h.service.tick()
    expect(h.calls()).toBe(0)
    expect((await client`SELECT status FROM script_cast_sync_jobs`)[0]!.status).toBe('done')
    await seed('deleted'); await finish('deleted'); await client`UPDATE scripts SET deleted_at = now()`
    await h.service.tick(); expect(h.calls()).toBe(0)
    expect((await client`SELECT status FROM script_cast_sync_jobs WHERE step_run_id = 'deleted'`)[0]!.status).toBe('done')
  })

  test('upgrade works from absent storage, is idempotent, classifies legacy final steps and respects receipts', async () => {
    await seed('legacy-final'); await client`UPDATE script_step_runs SET status = 'succeeded'`
    await seed('already-handled', definition.steps[0]!.no); await client`UPDATE script_step_runs SET status = 'succeeded'`
    await client`INSERT INTO script_configuration_requests(account_id,request_id,payload_hash,response) VALUES ('author','cast_step_already-handled','hash','{}'::jsonb)`
    await client`DROP TABLE script_cast_sync_jobs`
    await upgradeCastSyncJobs(client); await upgradeCastSyncJobs(client)
    expect([...(await client`SELECT step_run_id,reason FROM script_cast_sync_jobs`)]).toEqual([{ step_run_id: 'legacy-final', reason: 'stage_result' }])
    await expect((async () => await client`INSERT INTO script_cast_sync_jobs(step_run_id,stage_run_id,account_id,script_id,reason)
      VALUES ('already-handled','stage','other','story','recovery')`)()).rejects.toMatchObject({ code: '23503' })
  })
})

import { performance } from 'node:perf_hooks'
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import { DrizzleScreenwritingRuntimeRepository } from '../../apps/api/src/modules/screenwriting/runtime.drizzle-repository'
import { ScriptModelProgressService } from '../../apps/api/src/modules/screenwriting/services/script-model-progress.service'
import { InMemoryScriptEventBus } from '../../apps/api/src/modules/screenwriting/screenwriting-event-bus'

if (process.env.MINA_OFFLINE_TEST !== 'true' || !process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('Use scripts/test-offline.py.')
const scope = `progress_benchmark_${crypto.randomUUID().replaceAll('-', '')}`
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
url.searchParams.set('search_path', scope)
const client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
try {
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  await createSchemaTables(client, ['accounts', 'scripts', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_event_streams', 'script_run_events', 'script_model_progress'])
  await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
  for (const kind of ['baseline', 'normalized']) {
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES (${kind},'author',${kind},'en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES (${kind},'author',${kind},1,'running')`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES (${kind},'author',${kind},1,1,'running')`
    await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch) VALUES (${kind},'author',7,0,'benchmark')`
  }
  let statements = 0, snapshotWrites = 0, received = 0
  const db = drizzle({ client, logger: { logQuery(query) { statements++; if (query.startsWith('insert into "script_model_progress"')) snapshotWrites++ } } }) as MinaDbClient
  const runtime = new DrizzleScreenwritingRuntimeRepository(db), bus = new InMemoryScriptEventBus()
  bus.subscribe('normalized', () => received++)
  const startTime = Date.parse('2026-10-01T12:00:00Z'), observations = 600, logicalIntervalMs = 250
  let now = startTime
  const service = new ScriptModelProgressService(db, bus, () => now)
  const value = (i: number) => ({ modelCallId: 'call', modelState: 'text' as const, modelCallStartedAt: startTime,
    modelObservedAt: now, modelTextCharacters: i * 100, modelReasoningEvents: 0, modelProgressEvents: i, modelCallFinished: i === observations - 1 })
  const lsn = async () => String((await client`SELECT pg_current_wal_insert_lsn() AS value`)[0]!.value)
  const measure = async (save: (i: number) => Promise<unknown>) => {
    statements = 0; snapshotWrites = 0
    const start = await lsn(), clock = performance.now()
    for (let i = 0; i < observations; i++) { now = startTime + i * logicalIntervalMs; await save(i) }
    return { elapsedMs: Math.round(performance.now() - clock), sqlStatements: statements, snapshotWrites,
      walBytes: Number((await client`SELECT pg_wal_lsn_diff(${await lsn()}::pg_lsn,${start}::pg_lsn) AS bytes`)[0]!.bytes) }
  }
  const baseline = await measure(i => runtime.appendEvent({ accountId: 'author', scriptId: 'baseline', id: `event-${i}`,
    type: 'step.delta', timestamp: new Date(now).toISOString(), payload: { phase: 'model_progress', stepRunId: 'baseline', ...value(i) } }))
  const normalized = await measure(i => service.record({ accountId: 'author', scriptId: 'normalized', stepRunId: 'normalized', purpose: 'creative', attempt: 0 }, value(i)))
  const latest = await service.list('author', 'normalized')
  if (latest.length !== 1 || latest[0]!.payload.modelTextCharacters !== (observations - 1) * 100 || latest[0]!.payload.modelCallFinished !== true || received !== observations)
    throw new Error('Realtime or terminal progress mismatch')
  const counts = await client`SELECT 'events' AS kind,script_id,count(*)::integer AS rows FROM script_run_events GROUP BY script_id
    UNION ALL SELECT 'snapshots',script_id,count(*)::integer FROM script_model_progress GROUP BY script_id`
  const cursors = await client`SELECT script_id,last_sequence FROM script_event_streams ORDER BY script_id`
  const evidence = { capturedAt: new Date().toISOString(), observations, logicalIntervalMs, baseline, normalized, counts, cursors,
    realtimeObservationsDelivered: received, terminalVerified: true, realAiCalls: 0, canaryConnections: 0,
    walReductionPercent: Math.round((1 - normalized.walBytes / baseline.walBytes) * 10_000) / 100,
    limitation: '600 synthetic observations with a simulated clock; actual PostgreSQL writes. Baseline uses the existing event repository, normalized uses the paced progress service. Excludes socket/Redis transport and concurrent application load.' }
  await Bun.write('docs/performance/evidence/model-progress-storage-2026-10-16.json', JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence))
} finally { await client.end(); await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }

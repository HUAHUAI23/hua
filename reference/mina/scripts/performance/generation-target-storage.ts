import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { DrizzleScreenwritingRuntimeRepository } from '../../apps/api/src/modules/screenwriting/runtime.drizzle-repository'
import { scriptValidationSnapshot } from '../../apps/api/src/modules/screenwriting/validation/runtime'
import { defaultScriptValidationSettings } from '../../apps/api/src/modules/screenwriting/validation/defaults'
import { resolveScriptPlaybook } from '../../apps/api/src/modules/screenwriting/capability/playbook-resolution'

if (process.env.MINA_OFFLINE_TEST !== 'true' || !process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('Use scripts/test-offline.py.')
const schemaName = `target_storage_${crypto.randomUUID().replaceAll('-', '')}`
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
url.searchParams.set('search_path', schemaName)
const client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
try {
  await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
  await createSchemaTables(client, ['accounts', 'scripts', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_generation_configs',
    'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks', 'script_delivery_checks'])
  await client`CREATE TABLE baseline_round (id text PRIMARY KEY, record jsonb NOT NULL)`
  await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','owner','Test','test')`
  await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Storage sample','en')`
  await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES ('stage','account','script',1,'running')`
  const db = drizzle({ client }) as MinaDbClient, runtime = new DrizzleScreenwritingRuntimeRepository(db)
  const timestamp = new Date().toISOString()
  const initial = await runtime.validation.begin({ accountId: 'account', stageRunId: 'stage', requestId: 'request', requestHash: 'request', inputHash: 'input',
    snapshot: scriptValidationSnapshot(resolveScriptPlaybook('en')), settings: defaultScriptValidationSettings, timestamp })
  const owner = { accountId: 'account', stageRunId: 'stage', roundId: initial.round!.id, stepRunId: 'step' }
  await runtime.createOrFindStepRun({ ...owner, id: 'step', generationRoundId: owner.roundId, stage: 1, step: 1, cursorFrom: 0, cursorTo: 0,
    attempt: 0, moduleKeys: [], moduleFingerprints: {}, modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
  const targetCount = 5, increments = 64, charactersPerIncrement = 2048
  const tasks = Array.from({ length: targetCount }, (_, i) => ({ id: `target-${i}`, documentId: `document-${i}`, docType: 'custom_material', sectionId: 'body',
    inputHash: `input-${i}`, stepRunId: 'step', status: 'running' as const, content: '', createdAt: timestamp, updatedAt: timestamp }))
  for (const task of tasks) await runtime.validation.claimTarget({ ...owner, task, targetCount, timestamp })
  await client`INSERT INTO baseline_round VALUES ('round',${JSON.stringify({ ...initial.round, targetCount, targetTasks: tasks })}::text::jsonb)`
  const bodies = tasks.map((_, i) => Array.from({ length: increments }, (_, j) => Array.from({ length: charactersPerIncrement / 64 }, (_, k) =>
    createHash('sha256').update(`synthetic-${i}-${j}-${k}`).digest('hex')).join('')))
  const lsn = async () => String((await client`SELECT pg_current_wal_insert_lsn() AS value`)[0]!.value)
  const walDifference = async (before: string, after: string) => Number((await client`SELECT pg_wal_lsn_diff(${after}::pg_lsn,${before}::pg_lsn) AS bytes`)[0]!.bytes)
  const measure = async (save: (target: number, content: string) => Promise<unknown>) => {
    const before = await lsn(), started = performance.now()
    for (let target = 0; target < targetCount; target++) {
      let content = ''
      for (const delta of bodies[target]!) { content += delta; await save(target, content) }
    }
    return { elapsedMs: Math.round(performance.now() - started), walBytes: await walDifference(before, await lsn()) }
  }
  const baseline = await measure(async (index, content) => {
    tasks[index]!.content = content
    await client`UPDATE baseline_round SET record = ${JSON.stringify({ ...initial.round, targetCount, targetTasks: tasks })}::text::jsonb WHERE id = 'round'`
  })
  const normalized = await measure((target, content) => runtime.validation.saveTarget({ ...owner, taskId: `target-${target}`, content, status: 'running', timestamp }))
  const stored = (await runtime.validation.read('account', 'stage')).round!
  if (!stored.targetTasks.every((task, i) => task.content === bodies[i]!.join(''))) throw new Error('Persisted body differs')
  const evidence = { capturedAt: new Date().toISOString(), targetCount, increments, charactersPerIncrement,
    finalCharacters: targetCount * increments * charactersPerIncrement, saves: targetCount * increments, baseline, normalized,
    walReductionPercent: Math.round((1 - normalized.walBytes / baseline.walBytes) * 10_000) / 100,
    exactBodiesVerified: true, realAiCalls: 0, canaryConnections: 0,
    limitation: 'Synthetic deterministic high-entropy text on disposable PostgreSQL. Includes normalized ownership checks and commits; excludes provider latency, replication and concurrent application load. This is not a production capacity benchmark.' }
  await Bun.write('docs/performance/evidence/generation-target-storage-2026-10-16.json', JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence))
} finally {
  await client.end()
  await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
  await admin.end()
}

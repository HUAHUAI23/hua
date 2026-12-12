import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import { DrizzleScreenwritingRuntimeRepository } from '../../apps/api/src/modules/screenwriting/runtime.drizzle-repository'
import { resolveScriptPlaybook } from '../../apps/api/src/modules/screenwriting/capability/playbook-resolution'

if (process.env.MINA_OFFLINE_TEST !== 'true' || !process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('Use scripts/test-offline.py.')
const scope = `method_benchmark_${crypto.randomUUID().replaceAll('-', '')}`
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
url.searchParams.set('search_path', scope)
const client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
try {
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  await createSchemaTables(client, ['accounts', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots'])
  await client`CREATE TABLE baseline_stage(id text PRIMARY KEY,stage integer NOT NULL,playbook_snapshot jsonb NOT NULL,status text NOT NULL)`
  await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
  await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en')`
  const runtime = new DrizzleScreenwritingRuntimeRepository(drizzle({ client }) as MinaDbClient)
  const timestamp = '2026-10-01T12:00:00.000Z', stages = 4, polls = 200
  const body = Array.from({ length: 2048 }, (_, i) => createHash('sha256').update(`method-${i}`).digest('hex')).join('')
  const resolved = resolveScriptPlaybook('en')
  const snapshot = { ...resolved, stages: resolved.stages.map(stage => ({ ...stage, instruction: body })) }
  for (let stage = 1; stage <= stages; stage++) {
    await client`INSERT INTO baseline_stage VALUES (${`baseline-${stage}`},${stage},${JSON.stringify(snapshot)}::text::jsonb,'running')`
    const session = await runtime.ensureSession({ accountId: 'author', scriptId: 'story', stage, id: `session-${stage}`, timestamp })
    await runtime.createStageRun({ accountId: 'author', scriptId: 'story', stage, sessionId: session.id, id: `stage-${stage}`,
      status: 'running', timestamp, playbookSnapshot: snapshot })
  }
  const measure = async (read: () => Promise<unknown>) => {
    let responseBytes = 0
    const clock = performance.now()
    for (let i = 0; i < polls; i++) responseBytes += Buffer.byteLength(JSON.stringify(await read()))
    return { elapsedMs: Math.round(performance.now() - clock), responseBytes }
  }
  const baseline = await measure(() => client`SELECT * FROM baseline_stage WHERE stage = 1`)
  const normalized = await measure(() => runtime.findStageRunStatus('author', 'story', 1))
  const [storage] = await client`SELECT
    (SELECT sum(pg_column_size(playbook_snapshot))::bigint FROM baseline_stage) AS baseline_bytes,
    (SELECT sum(pg_column_size(snapshot))::bigint FROM script_playbook_snapshots) AS normalized_bytes,
    (SELECT count(*)::int FROM script_playbook_snapshots) AS versions,
    (SELECT count(*)::int FROM script_stage_runs WHERE playbook_snapshot IS NOT NULL) AS legacy_bodies`
  for (const stage of await runtime.listStageRuns('author', 'story')) {
    if (JSON.stringify(stage.playbookSnapshot) !== JSON.stringify(snapshot)) {
      // jsonb reorders object keys; compare deterministic content rather than key insertion order.
      const { checkHash } = await import('../../apps/api/src/modules/screenwriting/validation/core')
      if (checkHash(stage.playbookSnapshot) !== checkHash(snapshot)) throw new Error('Pinned method changed')
    }
  }
  const evidence = { capturedAt: new Date().toISOString(), stages, polls, baseline, normalized, storage,
    responseReductionPercent: Math.round((1 - normalized.responseBytes / baseline.responseBytes) * 10000) / 100,
    exactPinnedMethodsVerified: true, canaryConnections: 0, realAiCalls: 0,
    limitation: 'Synthetic method bodies on isolated PostgreSQL. Baseline reads full stage JSON; normalized uses the actual status repository. No production latency or WAL prediction.' }
  await Bun.write('docs/performance/evidence/playbook-snapshot-storage-2026-10-16.json', JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence))
} finally {
  await client.end(); await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end()
}

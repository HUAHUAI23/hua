import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import { DrizzleScreenwritingRepository } from '../../apps/api/src/modules/screenwriting/screenwriting.drizzle-repository'

if (process.env.MINA_OFFLINE_TEST !== 'true' || !process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('Use scripts/test-offline.py.')
const scope = `proposal_benchmark_${crypto.randomUUID().replaceAll('-', '')}`
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
url.searchParams.set('search_path', scope)
const client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
try {
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  await createSchemaTables(client, ['accounts', 'scripts', 'script_documents', 'script_document_versions',
    'script_document_proposals', 'script_document_proposal_revisions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs'])
  await client`CREATE TABLE baseline_proposal(id text PRIMARY KEY,proposed_content text NOT NULL,revisions jsonb NOT NULL,updated_at timestamptz NOT NULL)`
  await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
  const repository = new DrizzleScreenwritingRepository(drizzle({ client }) as MinaDbClient)
  const timestamp = '2026-10-01T00:00:00.000Z', edits = 24, charactersPerBody = 32_768
  const content = (i: number) => Array.from({ length: charactersPerBody / 64 }, (_, j) => createHash('sha256').update(`proposal-${i}-${j}`).digest('hex')).join('')
  const bodies = Array.from({ length: edits + 1 }, (_, i) => content(i))
  await repository.createScript({ accountId: 'author', id: 'script', title: 'Benchmark', locale: 'en', timestamp })
  await repository.createDocument({ accountId: 'author', scriptId: 'script', id: 'doc', docType: 'custom_material',
    content: 'Original', title: 'Benchmark', timestamp, versionId: 'v1', contentFormat: 'freeform' })
  const initial = [{ id: 'revision-0', before: 'Original', after: bodies[0]!, changeKind: 'ai' as const, authoredAt: timestamp }]
  await client`INSERT INTO baseline_proposal VALUES ('baseline',${bodies[0]!},${JSON.stringify(initial)}::jsonb,${timestamp})`
  let current = await repository.createDocumentProposal({ accountId: 'author', documentId: 'doc', id: 'proposal', baseVersion: 1,
    proposedContent: bodies[0]!, revisions: initial, timestamp })
  const revisions = [...initial] as Array<{ id: string; before: string; after: string; changeKind: 'ai' | 'manual'; authoredAt: string }>
  for (let i = 1; i <= edits; i++) revisions.push({ id: `revision-${i}`, before: bodies[i - 1]!, after: bodies[i]!, changeKind: 'manual',
    authoredAt: new Date(Date.parse(timestamp) + i * 1000).toISOString() })
  const lsn = async () => String((await client`SELECT pg_current_wal_insert_lsn() AS value`)[0]!.value)
  const measure = async (save: (i: number) => Promise<unknown>) => {
    const start = await lsn(), clock = performance.now()
    for (let i = 1; i <= edits; i++) await save(i)
    return { elapsedMs: Math.round(performance.now() - clock), walBytes: Number((await client`SELECT pg_wal_lsn_diff(${await lsn()}::pg_lsn,${start}::pg_lsn) AS bytes`)[0]!.bytes) }
  }
  const baseline = await measure(i => client`UPDATE baseline_proposal SET proposed_content = ${bodies[i]!}, revisions = ${JSON.stringify(revisions.slice(0, i + 1))}::jsonb,
    updated_at = ${revisions[i]!.authoredAt} WHERE id = 'baseline' RETURNING *`)
  const normalized = await measure(async i => {
    const next = await repository.updateDocumentProposalContent({ accountId: 'author', documentId: 'doc', proposalId: 'proposal',
      expectedUpdatedAt: current.updatedAt, content: bodies[i]!, revisions: revisions.slice(0, i + 1), timestamp: revisions[i]!.authoredAt })
    if (!next) throw new Error('Unexpected edit conflict'); current = next
  })
  if (current.proposedContent !== bodies.at(-1) || JSON.stringify(current.revisions) !== JSON.stringify(revisions)) throw new Error('Body or history mismatch')
  const [hot] = await client`SELECT octet_length(proposed_content) AS body_bytes,pg_column_size(revisions) AS legacy_history_bytes,revision FROM script_document_proposals WHERE id = 'proposal'`
  const detailsBytes = Buffer.byteLength(JSON.stringify(current))
  const history = await repository.listDocumentProposals({ accountId: 'author', documentId: 'doc', limit: 30 })
  const historyBytes = Buffer.byteLength(JSON.stringify(history))
  const evidence = { capturedAt: new Date().toISOString(), edits, charactersPerBody, baseline, normalized,
    walReductionPercent: Math.round((1 - normalized.walBytes / baseline.walBytes) * 10_000) / 100,
    hotRow: hot, detailsBytes, historyBytes, exactBodyAndHistoryVerified: true, canaryConnections: 0, realAiCalls: 0,
    limitation: 'Synthetic high-entropy bodies on isolated PostgreSQL. Baseline returns updated JSON; normalized uses the actual repository with ownership locks and full detail responses. No concurrent load or production capacity claim.' }
  await Bun.write('docs/performance/evidence/proposal-revision-storage-2026-10-16.json', JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence))
} finally {
  await client.end(); await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end()
}

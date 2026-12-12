import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { minaTableNames } from './schema-tables'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { upgradeCheckpointSummaries } from './upgrade-checkpoint-summaries'
import { upgradeGenerationTargets } from './upgrade-generation-targets'
import { upgradeLlmCallPayloads } from './upgrade-llm-call-payloads'
import { upgradeRuntimeRetention } from './upgrade-runtime-retention'
import { upgradeCheckpointRetention } from './upgrade-checkpoint-retention'
import { upgradeProposalRetention } from './upgrade-proposal-retention'
import { upgradeDocumentHistoryRetention } from './upgrade-document-history-retention'
import { upgradeProposalRevisions } from './upgrade-proposal-revisions'
import { upgradeModelProgress } from './upgrade-model-progress'
import { upgradePlaybookSnapshots } from './upgrade-playbook-snapshots'
import { upgradeCastSyncJobs } from './upgrade-cast-sync-jobs'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `coordinated_upgrades_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('coordinated runtime upgrade rehearsal, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, prepare: false, onnotice() {} })
    const selected = minaTableNames.filter(name => new Set([
      'users','accounts','scripts','script_sessions','script_session_messages','script_stage_runs','script_playbook_snapshots','script_step_runs',
      'script_configuration_requests','script_checkpoints','script_rollback_previews','script_document_versions','script_documents','script_document_proposals',
      'script_document_proposal_revisions','script_step_run_outputs','script_cast_entries','script_generation_configs','script_generation_rounds',
      'script_generation_targets','script_generation_target_chunks','script_llm_calls','script_llm_call_payloads','script_llm_call_results',
      'agent_llm_calls','agent_llm_call_payloads','agent_llm_call_results','chat_threads','chat_messages','chat_assistant_runs',
      'script_run_events','script_event_streams','runtime_retention_settings','runtime_retention_runs','script_model_progress','script_cast_sync_jobs',
    ]).has(name))
    await createSchemaTables(client, selected)
  }, 30_000)
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('applies the release order twice on a fresh schema without enabling cleanup or leaving partial tables', async () => {
    const upgrades = [
      // Same order as temp/runtime-storage-upgrade: proposal retention indexes current_revision_id.
      upgradeCheckpointSummaries, upgradeCheckpointRetention, upgradeGenerationTargets,
      (db: typeof client) => upgradeLlmCallPayloads(db), upgradeRuntimeRetention,
      upgradeProposalRevisions, upgradeProposalRetention, upgradeDocumentHistoryRetention,
      upgradeModelProgress, upgradePlaybookSnapshots, upgradeCastSyncJobs,
    ] as const
    for (let pass = 0; pass < 2; pass++) for (const upgrade of upgrades) await upgrade(client)
    expect((await client`SELECT count(*)::int AS n FROM runtime_retention_settings`)[0]!.n).toBe(0)
    expect((await client`SELECT count(*)::int AS n FROM runtime_retention_runs`)[0]!.n).toBe(0)
    expect((await client`SELECT count(*)::int AS n FROM script_event_streams`)[0]!.n).toBe(0)
    const tables = await client<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = ${scope}`
    for (const table of ['script_generation_targets', 'script_generation_target_chunks', 'script_llm_call_payloads',
      'script_llm_call_results', 'script_model_progress', 'script_playbook_snapshots', 'script_cast_sync_jobs']) {
      expect(tables.some(row => row.tablename === table)).toBe(true)
    }
  }, 60_000)
})

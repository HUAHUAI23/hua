// Run from the repository root: bun scripts/performance/read-only-audit.ts
// Reads metadata/aggregates only. This never changes application tables or calls AI providers.
import postgres from '../../apps/api/node_modules/postgres'
import { mkdir } from 'node:fs/promises'

const url = new URL(process.env.MINA_AUDIT_DATABASE_URL ?? process.env.MINA_DATABASE_URL ?? '')
url.searchParams.delete('directConnection')
const client = postgres(url.toString(), {
  max: 1, prepare: false, connect_timeout: 5,
  connection: { default_transaction_read_only: 'on', statement_timeout: 10_000, application_name: 'mina-readonly-performance-audit' },
})
const candidates = ['oauth_accounts', 'oauth_clients', 'oauth_authorization_codes', 'oauth_refresh_tokens', 'oauth_consents',
  'billing_top_ups', 'script_execution_archives', 'script_validation_configs', 'script_review_jobs', 'script_step_artifacts',
  'script_validation_rules', 'script_validation_runs', 'script_check_feedback', 'script_validation_resolutions',
  'script_continuity', 'script_validation_rule_revisions']
const out: Record<string, unknown> = { observedAt: new Date().toISOString(), scope: 'development database; read-only aggregates; not a capacity test' }
try {
  out.settings = await client`select name,setting,unit from pg_settings where name = any(${[
    'server_version','max_connections','shared_buffers','work_mem','idle_in_transaction_session_timeout',
  ]})`
  out.tables = await client`select schemaname,relname,n_live_tup,n_dead_tup,seq_scan,idx_scan,
    pg_total_relation_size(relid)::text as total_bytes,last_autovacuum,last_autoanalyze
    from pg_stat_user_tables order by pg_total_relation_size(relid) desc`
  out.rls = await client`select count(*)::int as public_tables, count(*) filter(where relrowsecurity)::int as rls_enabled
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`
  out.candidateCounts = await Promise.all(candidates.map(async table => {
    const [exists] = await client`select to_regclass(${'public.' + table}) is not null as present`
    if (!exists?.present) return { table, present: false }
    const [row] = await client`select count(*)::int as rows from ${client('public.' + table)}`
    return { table, present: true, ...row }
  }))
  out.candidateForeignKeys = await client`select conrelid::regclass::text as referencing_table,
    confrelid::regclass::text as referenced_table,conname as constraint_name
    from pg_constraint where contype='f' and (conrelid in
      (select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any(${candidates}))
      or confrelid in (select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any(${candidates})))`
  out.roundSizes = await client`select count(*)::int as rows, round(avg(octet_length(record::text)))::int as average_logical_bytes,
    max(octet_length(record::text))::int as max_logical_bytes,
    round(avg(pg_column_size(record)))::int as average_stored_value_bytes from script_generation_rounds`
  out.proposalSizes = await client`select count(*)::int as rows,
    round(avg(octet_length(revisions::text)))::int as average_revision_bytes,
    max(octet_length(revisions::text))::int as max_revision_bytes,
    max(jsonb_array_length(revisions))::int as max_revision_count from script_document_proposals`
  out.cleanup = await client`select count(*)::int as rows,
    count(*) filter(where object_count=0 and failure_count=0)::int as zero_work_rows,
    min(started_at) as oldest,max(started_at) as newest from storage_cleanup_runs`
  const [scope] = await client`select account_id,stage_run_id,count(*)::int as rows from script_generation_rounds
    group by account_id,stage_run_id order by count(*) desc limit 1`
  if (scope) {
    const plan = await client`explain (analyze,buffers,format json)
      select * from script_generation_rounds where account_id=${scope.account_id} and stage_run_id=${scope.stage_run_id}
      order by record->>'createdAt' desc limit 30`
    out.generationHistoryPlan = JSON.parse(JSON.stringify({scopeRows:scope.rows,plan})
      .replaceAll(scope.account_id, '<account>').replaceAll(scope.stage_run_id, '<stage>'))
  }
  await mkdir('docs/performance/evidence', { recursive: true })
  await Bun.write('docs/performance/evidence/development-database-2026-09-26.json', JSON.stringify(out, null, 2) + '\n')
  console.log(JSON.stringify({ output: 'docs/performance/evidence/development-database-2026-09-26.json',
    candidateCounts: out.candidateCounts, roundSizes: out.roundSizes, proposalSizes: out.proposalSizes, cleanup: out.cleanup, rls: out.rls }))
} catch (error) {
  // Never print connection details, query parameters, or credentials on failure.
  console.error(JSON.stringify({ error: error instanceof Error ? error.name : 'UnknownError',
    code: (error as { code?: string }).code }))
  process.exitCode = 1
} finally { await client.end({ timeout: 2 }) }

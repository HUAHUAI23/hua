import type { Sql } from 'postgres'

/** Development conversion: archive the shared-document execution graph, then
 * let the next start freeze the new compiled method. Manuscripts, versions,
 * episode slots, characters and personal methods retain their original IDs.
 * The archive is intentionally outside the live execution model. */
export async function archiveLegacyScriptExecution(client: Sql, execute = false) {
  if (process.env.NODE_ENV === 'production') throw new Error('Script execution conversion is development-only')
  return client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '10s'`
    // Stop concurrent starts, saves and commits while taking the archive. A
    // live model lease is rejected below, so no in-flight result is discarded.
    if (execute) await tx`LOCK TABLE scripts, script_stage_runs, script_playbook_snapshots, script_cast_sync_jobs, script_step_runs, script_documents, script_document_versions,
      script_document_proposals, script_document_proposal_revisions, script_step_run_outputs, script_sessions, script_session_messages,
      script_generation_configs, script_generation_rounds, script_delivery_checks, script_checkpoints,
      script_rollback_previews, script_generation_targets, script_generation_target_chunks, script_llm_calls, script_llm_call_payloads,
      script_llm_call_results, script_run_events, script_event_streams, script_model_progress, script_configuration_requests IN SHARE ROW EXCLUSIVE MODE`
    const legacy = await tx<{ script_id: string; account_id: string }[]>`
      SELECT DISTINCT script_id, account_id FROM script_stage_runs r
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.playbook_snapshot,
        (SELECT snapshot FROM script_playbook_snapshots p WHERE p.id = r.playbook_snapshot_id AND p.account_id = r.account_id))->'stages') s
        WHERE (s->>'stage')::integer = r.stage AND s->>'outputModel' = 'isolated_steps')`
    if (!legacy.length) return { scripts: 0, stages: 0, executing: 0, archivedRows: 0, archiveId: null }
    const scriptIds = legacy.map(row => row.script_id)
    // Reset every stage of a affected script together: downstream branches
    // cannot retain references to an archived upstream execution.
    const stages = await tx<{ id: string }[]>`SELECT id FROM script_stage_runs WHERE script_id = ANY(${scriptIds})`
    const stageIds = stages.map(row => row.id)
    const pinned = await tx<{ id: string }[]>`SELECT DISTINCT playbook_snapshot_id AS id FROM script_stage_runs
      WHERE id = ANY(${stageIds}) AND playbook_snapshot_id IS NOT NULL`
    const steps = await tx<{ id: string; active: boolean }[]>`SELECT id,
      status = 'running' AND updated_at > now() - interval '90 seconds' AS active
      FROM script_step_runs WHERE stage_run_id = ANY(${stageIds})`
    const executing = steps.filter(row => row.active).length
    const result = { scripts: legacy.length, stages: stages.length, executing, archivedRows: 0, archiveId: null as string | null }
    if (!execute) return result
    if (executing) throw new Error('SCRIPT_EXECUTION_UPGRADE_BUSY: wait for active AI requests to finish before retrying')
    const archiveId = `isolated_steps_${crypto.randomUUID()}`
    await tx`CREATE TABLE IF NOT EXISTS script_execution_archives (
      archive_id text NOT NULL, table_name text NOT NULL, row_key text NOT NULL,
      record jsonb NOT NULL, archived_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (archive_id, table_name, row_key))`
    const stepIds = steps.map(row => row.id)
    const sessions = await tx<{ id: string }[]>`SELECT id FROM script_sessions WHERE script_id = ANY(${scriptIds})`
    const sessionIds = sessions.map(row => row.id)
    const documents = await tx<{ id: string }[]>`SELECT id FROM script_documents WHERE script_id = ANY(${scriptIds})`
    const documentIds = documents.map(row => row.id)
    const proposals = await tx<{ id: string }[]>`SELECT id FROM script_document_proposals WHERE document_id = ANY(${documentIds})`
    // Request copies and durable results cascade with their call; archive them first.
    const calls = await tx<{ id: string }[]>`SELECT id FROM script_llm_calls WHERE script_id = ANY(${scriptIds})`
    // Table/column identifiers are a closed list, never user input. Record
    // copies include drafts and immutable versions before any runtime reset.
    const groups: Array<[string, string, string[]]> = [
      ['scripts', 'id', scriptIds], ['script_episodes', 'script_id', scriptIds],
      ['script_documents', 'script_id', scriptIds], ['script_document_versions', 'document_id', documentIds],
      ['script_document_proposals', 'document_id', documentIds],
      ['script_document_proposal_revisions', 'proposal_id', proposals.map(row => row.id)],
      ['script_stage_runs', 'script_id', scriptIds], ['script_step_runs', 'stage_run_id', stageIds],
      ['script_playbook_snapshots', 'id', pinned.map(row => row.id)],
      ['script_cast_sync_jobs', 'stage_run_id', stageIds],
      ['script_sessions', 'script_id', scriptIds], ['script_session_messages', 'session_id', sessionIds],
      ['script_step_run_outputs', 'step_run_id', stepIds], ['script_llm_calls', 'script_id', scriptIds],
      ['script_llm_call_payloads', 'call_id', calls.map(row => row.id)], ['script_llm_call_results', 'call_id', calls.map(row => row.id)],
      ['script_run_events', 'script_id', scriptIds],
      ['script_event_streams', 'script_id', scriptIds],
      ['script_model_progress', 'stage_run_id', stageIds],
      ['script_generation_targets', 'stage_run_id', stageIds], ['script_generation_target_chunks', 'stage_run_id', stageIds],
      ...['script_generation_configs', 'script_generation_rounds', 'script_delivery_checks', 'script_checkpoints', 'script_rollback_previews']
        .map(table => [table, 'stage_run_id', stageIds] as [string, string, string[]]),
    ]
    for (const [table, column, ids] of groups) {
      const rowKey = table === 'script_event_streams' ? 'script_id' : table === 'script_cast_sync_jobs' ? 'step_run_id'
        : table === 'script_llm_call_payloads' || table === 'script_llm_call_results' ? 'call_id'
        : table === 'script_generation_target_chunks' ? "task_id || ':' || body_revision || ':' || sequence" : 'id'
      const copied = await tx.unsafe(`INSERT INTO script_execution_archives (archive_id, table_name, row_key, record)
        SELECT $1, $2, ${rowKey}, to_jsonb(t) FROM "${table}" t WHERE "${column}" = ANY($3::text[])`, [archiveId, table, ids])
      result.archivedRows += copied.count
    }
    // A receipt can embed a stage/checkpoint ID at different depths. Only
    // receipts containing a affected script or stage identity are retired.
    const identities = [...scriptIds, ...stageIds]
    await tx`CREATE TEMP TABLE script_upgrade_receipts ON COMMIT DROP AS
      SELECT r.* FROM script_configuration_requests r WHERE EXISTS
      (SELECT 1 FROM unnest(${identities}::text[]) id WHERE strpos(r.response::text, to_json(id)::text) > 0)`
    const receipts = await tx`INSERT INTO script_execution_archives (archive_id, table_name, row_key, record)
      SELECT ${archiveId}, 'script_configuration_requests', account_id || ':' || request_id, to_jsonb(t) FROM script_upgrade_receipts t`
    result.archivedRows += receipts.count
    await tx`DELETE FROM script_configuration_requests r USING script_upgrade_receipts t WHERE r.account_id = t.account_id AND r.request_id = t.request_id`
    await tx`UPDATE script_stage_runs SET checkpoint_head_id = NULL WHERE id = ANY(${stageIds})`
    // Keep proposed text/revisions available for inspection, but stale pending
    // proposals must never be applied to the new independent-step workflow.
    await tx`UPDATE script_document_proposals SET source_step_run_id = NULL,
      status = CASE WHEN status IN ('pending', 'conflict') THEN 'rejected' ELSE status END
      WHERE source_step_run_id = ANY(${stepIds})`
    const remove = ['script_rollback_previews', 'script_checkpoints', 'script_delivery_checks', 'script_generation_target_chunks', 'script_generation_targets', 'script_generation_rounds',
      'script_generation_configs', 'script_step_run_outputs', 'script_session_messages', 'script_llm_call_payloads', 'script_llm_call_results', 'script_llm_calls',
      'script_run_events', 'script_model_progress', 'script_cast_sync_jobs', 'script_step_runs', 'script_stage_runs', 'script_sessions']
    for (const table of remove) {
      const [, column, ids] = groups.find(group => group[0] === table)!
      await tx.unsafe(`DELETE FROM "${table}" WHERE "${column}" = ANY($1::text[])`, [ids])
    }
    // Runtime conversion clears process history, not the monotonic cursor.
    // Existing browser sessions must discard their old process view as well.
    await tx`UPDATE script_event_streams SET replay_floor = last_sequence,
      epoch = md5(random()::text || clock_timestamp()::text) WHERE script_id = ANY(${scriptIds})`
    return { ...result, archiveId }
  })
}

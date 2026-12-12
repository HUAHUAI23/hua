import type { Sql } from 'postgres'

/** Run after the pinned-method upgrade. Existing receipts remain the resend fence. */
export async function upgradeCastSyncJobs(client: Sql, options: { backfill?: boolean } = {}) {
  await client`CREATE UNIQUE INDEX IF NOT EXISTS script_stage_runs_script_owner_uidx ON script_stage_runs(id,script_id,account_id)`
  await client`CREATE TABLE IF NOT EXISTS script_cast_sync_jobs (
    step_run_id text PRIMARY KEY,stage_run_id text NOT NULL,account_id text NOT NULL,
    script_id text NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,reason text NOT NULL,
    status text NOT NULL DEFAULT 'pending',available_at timestamptz NOT NULL DEFAULT now(),lease_token text,lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT script_cast_jobs_owner_fk FOREIGN KEY(step_run_id,stage_run_id,account_id)
      REFERENCES script_step_runs(id,stage_run_id,account_id) ON DELETE CASCADE,
    CONSTRAINT script_cast_jobs_script_owner_fk FOREIGN KEY(stage_run_id,script_id,account_id)
      REFERENCES script_stage_runs(id,script_id,account_id) ON DELETE CASCADE)`
  await client`CREATE INDEX IF NOT EXISTS script_cast_jobs_pending_idx ON script_cast_sync_jobs(available_at,step_run_id) WHERE status = 'pending'`
  await client`CREATE INDEX IF NOT EXISTS script_cast_jobs_lease_idx ON script_cast_sync_jobs(lease_until,step_run_id) WHERE status = 'running'`
  // Structure-only rollouts leave existing rows on the legacy read fallback.
  if (options.backfill === false) return
  for (;;) {
    const inserted = await client`INSERT INTO script_cast_sync_jobs(step_run_id,stage_run_id,account_id,script_id,reason)
      SELECT s.id,s.stage_run_id,s.account_id,r.script_id,
        CASE WHEN definition.final_step IS NULL THEN 'recovery'
          WHEN s.step = definition.final_step THEN 'stage_result' ELSE 'intermediate' END
      FROM script_step_runs s JOIN script_stage_runs r ON r.id = s.stage_run_id AND r.account_id = s.account_id
      JOIN scripts story ON story.id = r.script_id AND story.account_id = s.account_id
      LEFT JOIN LATERAL (SELECT (entry->'steps'->-1->>'no')::int AS final_step
        FROM jsonb_array_elements(coalesce(r.playbook_snapshot,
          (SELECT snapshot FROM script_playbook_snapshots p WHERE p.id = r.playbook_snapshot_id AND p.account_id = r.account_id))->'stages') entry
        WHERE (entry->>'stage')::int = s.stage LIMIT 1) definition ON true
      WHERE s.status = 'succeeded' AND story.deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM script_cast_sync_jobs j WHERE j.step_run_id = s.id)
        AND NOT EXISTS(SELECT 1 FROM script_configuration_requests receipt WHERE receipt.account_id = s.account_id AND receipt.request_id = 'cast_step_' || s.id)
      ORDER BY s.id LIMIT 100 ON CONFLICT DO NOTHING`
    if (!inserted.count) break
  }
}

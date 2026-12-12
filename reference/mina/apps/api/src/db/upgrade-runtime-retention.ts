import type { Sql } from 'postgres'

/** Additive only: no settings are enabled and no existing request is expired. */
export async function upgradeRuntimeRetention(client: Sql) {
  await client`ALTER TABLE script_llm_calls ADD COLUMN IF NOT EXISTS request_details_expired_at timestamptz`
  await client`CREATE INDEX IF NOT EXISTS script_llm_calls_retention_idx ON script_llm_calls(started_at,id)
    WHERE request_details_expired_at IS NULL AND finish_reason IS NOT NULL AND finish_reason <> 'pending'`
  await client`CREATE TABLE IF NOT EXISTS runtime_retention_settings (
    id text PRIMARY KEY, policy jsonb NOT NULL, revision integer NOT NULL,
    new_data_from timestamptz NOT NULL, effective_at timestamptz NOT NULL, next_sweep_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL, updated_by_user_id text REFERENCES users(id))`
  await client`CREATE TABLE IF NOT EXISTS runtime_retention_runs (
    id text PRIMARY KEY, revision integer NOT NULL, call_requests integer NOT NULL, process_events integer NOT NULL DEFAULT 0,
    key_events integer NOT NULL DEFAULT 0, cleanup_audit integer NOT NULL,
    started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL)`
  await client`CREATE INDEX IF NOT EXISTS runtime_retention_runs_finished_idx ON runtime_retention_runs(finished_at,id)`
  await client`ALTER TABLE runtime_retention_settings ADD COLUMN IF NOT EXISTS cursors jsonb NOT NULL DEFAULT '{}'::jsonb`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS process_events integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS key_events integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS temporary_text integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS successful_diagnostics integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS failed_diagnostics integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS checkpoints integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS proposal_copies integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS document_history integer NOT NULL DEFAULT 0`
  await client`ALTER TABLE runtime_retention_runs ADD COLUMN IF NOT EXISTS validation_checks integer NOT NULL DEFAULT 0`
  for (const table of ['script_llm_calls', 'agent_llm_calls']) {
    await client`ALTER TABLE ${client(table)} ADD COLUMN IF NOT EXISTS diagnostic_details_expired_at timestamptz`
    await client`CREATE INDEX IF NOT EXISTS ${client(`${table}_diagnostic_retention_idx`)} ON ${client(table)}(started_at,id)
      WHERE diagnostic_details_expired_at IS NULL AND diagnostics IS NOT NULL AND finish_reason IS NOT NULL AND finish_reason <> 'pending'`
  }
  await client`CREATE TABLE IF NOT EXISTS script_event_streams (
    script_id text PRIMARY KEY REFERENCES scripts(id) ON DELETE CASCADE, account_id text NOT NULL REFERENCES accounts(id),
    last_sequence integer NOT NULL DEFAULT 0, replay_floor integer NOT NULL DEFAULT 0, epoch text NOT NULL,
    CHECK (last_sequence >= replay_floor AND replay_floor >= 0))`
  await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch)
    SELECT e.script_id, e.account_id, max(e.sequence), 0, md5(random()::text || clock_timestamp()::text)
    FROM script_run_events e JOIN scripts s ON s.id = e.script_id AND s.account_id = e.account_id
    GROUP BY e.script_id,e.account_id ON CONFLICT (script_id) DO NOTHING`
  await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch)
    SELECT s.id, s.account_id, 0, 0, md5(random()::text || clock_timestamp()::text)
    FROM scripts s WHERE s.deleted_at IS NULL ON CONFLICT (script_id) DO NOTHING`
  await client`CREATE INDEX IF NOT EXISTS script_run_events_retention_idx ON script_run_events(created_at,script_id,sequence)`
  await client`CREATE INDEX IF NOT EXISTS script_run_events_progress_snapshot_idx ON script_run_events(
    account_id,script_id,(payload->>'stepRunId'),(coalesce(payload->>'modelCallId',id)),sequence DESC)
    WHERE type = 'step.delta' AND coalesce(payload->>'phase','') = 'model_progress'`
}

import type { Sql } from 'postgres'

/** Additive: retained event history remains readable through its existing cursor. */
export async function upgradeModelProgress(client: Sql) {
  await client`CREATE TABLE IF NOT EXISTS script_model_progress (
    id text PRIMARY KEY,account_id text NOT NULL,script_id text NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
    stage_run_id text NOT NULL,step_run_id text NOT NULL,model_call_id text NOT NULL,sequence integer NOT NULL,
    call_started_at timestamptz NOT NULL,observed_at timestamptz NOT NULL,finished boolean NOT NULL,progress jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT script_model_progress_owner_fk FOREIGN KEY(step_run_id,stage_run_id,account_id)
      REFERENCES script_step_runs(id,stage_run_id,account_id) ON DELETE CASCADE)`
  await client`CREATE UNIQUE INDEX IF NOT EXISTS script_model_progress_call_uidx ON script_model_progress(step_run_id,model_call_id)`
  await client`CREATE INDEX IF NOT EXISTS script_model_progress_list_idx ON script_model_progress(account_id,script_id,updated_at,id)`
  await client`CREATE INDEX IF NOT EXISTS script_model_progress_retention_idx ON script_model_progress(created_at,id)`
}

import type { Sql } from 'postgres'

/** Additive workbench upgrade; existing scripts and episode identities are preserved. */
export async function upgradeStudioWorkbench(client: Sql) {
  await client`ALTER TABLE chat_assistant_runs ADD COLUMN IF NOT EXISTS deadline_at timestamptz`
  await client`ALTER TABLE script_batches ADD COLUMN IF NOT EXISTS analysis_version integer`
  await client`CREATE TABLE IF NOT EXISTS studio_operations (
    id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), project_id text NOT NULL REFERENCES projects(id),
    state text NOT NULL, revision integer NOT NULL, lease_until timestamptz, payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`
  await client`CREATE INDEX IF NOT EXISTS studio_operations_project_idx ON studio_operations(account_id, project_id, created_at)`
  await client`CREATE INDEX IF NOT EXISTS studio_operations_pending_idx ON studio_operations(state, lease_until, updated_at)`
  await client`ALTER TABLE style_profiles ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1`
  await client`CREATE TABLE IF NOT EXISTS style_profile_revisions (
    id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), scope_type text NOT NULL,
    scope_id text NOT NULL, version integer NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`
  await client`CREATE UNIQUE INDEX IF NOT EXISTS style_revisions_scope_version_uidx ON style_profile_revisions(account_id, scope_type, scope_id, version)`

}

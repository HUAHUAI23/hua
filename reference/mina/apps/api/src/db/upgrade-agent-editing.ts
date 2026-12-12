import type { Sql } from 'postgres'

/** Additive and repeatable; no existing session or document is rewritten. */
export async function upgradeAgentEditing(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`SET LOCAL statement_timeout = '30s'`
    await tx`ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb`
    await tx`CREATE TABLE IF NOT EXISTS media_viewings (
      id text PRIMARY KEY, account_id text NOT NULL,
      media_object_id text NOT NULL,
      range_from_ms integer NOT NULL, range_to_ms integer NOT NULL,
      method text NOT NULL, density text NOT NULL, model text NOT NULL,
      result jsonb NOT NULL, metadata jsonb, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT media_viewings_account_id_accounts_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id),
      CONSTRAINT media_viewings_media_object_id_media_objects_id_fkey FOREIGN KEY (media_object_id) REFERENCES media_objects(id) ON DELETE CASCADE
    )`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS media_viewings_cache_uidx ON media_viewings
      (account_id, media_object_id, range_from_ms, range_to_ms, method, density, model)`
    await tx`CREATE INDEX IF NOT EXISTS media_viewings_media_idx ON media_viewings (media_object_id)`
    await tx`CREATE TABLE IF NOT EXISTS media_processing_jobs (
      id text PRIMARY KEY, account_id text NOT NULL,
      media_object_id text,
      key text NOT NULL, kind text NOT NULL, status text NOT NULL DEFAULT 'queued',
      user_id text, workflow_id text, attempt integer NOT NULL DEFAULT 0,
      lease_token text, lease_until timestamptz, available_at timestamptz NOT NULL DEFAULT now(),
      error text, metadata jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT media_processing_jobs_account_id_accounts_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id),
      CONSTRAINT media_processing_jobs_media_object_id_media_objects_id_fkey FOREIGN KEY (media_object_id) REFERENCES media_objects(id) ON DELETE CASCADE
    )`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS media_processing_jobs_key_uidx ON media_processing_jobs (key)`
    await tx`CREATE INDEX IF NOT EXISTS media_processing_jobs_queue_idx ON media_processing_jobs (kind, status, available_at)`
  })
}

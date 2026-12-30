import type { Sql } from 'postgres'

/** Development structure replacement only. No historical publication backfill. */
export async function upgradeStoryAssetImageSync(client: Sql, options: { dropLegacyTables?: boolean } = {}) {
  await client.begin(async tx => {
    await tx`ALTER TABLE story_asset_variants ADD COLUMN IF NOT EXISTS primary_selection_version integer NOT NULL DEFAULT 0`
    await tx`ALTER TABLE story_asset_variants ADD COLUMN IF NOT EXISTS primary_selection_mode text NOT NULL DEFAULT 'auto'`
    await tx`ALTER TABLE story_asset_images ADD COLUMN IF NOT EXISTS is_auto_managed boolean NOT NULL DEFAULT false`
    await tx`DROP INDEX IF EXISTS story_asset_images_auto_reference_uidx`
    await tx`CREATE TABLE IF NOT EXISTS story_asset_image_sync_jobs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id text NOT NULL REFERENCES accounts(id), run_id text NOT NULL, node_id text NOT NULL, task_id text NOT NULL,
      asset_id text NOT NULL, variant_id text NOT NULL, render_key text NOT NULL, profile jsonb,
      selection_version integer NOT NULL, is_primary boolean NOT NULL, eligible boolean NOT NULL,
      status text NOT NULL DEFAULT 'pending', reason text, attempts integer NOT NULL DEFAULT 0,
      available_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS story_asset_image_sync_jobs_run_node_uidx ON story_asset_image_sync_jobs(run_id,node_id)`
    await tx`CREATE INDEX IF NOT EXISTS story_asset_image_sync_jobs_task_idx ON story_asset_image_sync_jobs(task_id) WHERE status IN ('pending','waiting')`
    await tx`CREATE INDEX IF NOT EXISTS story_asset_image_sync_jobs_ready_idx ON story_asset_image_sync_jobs(available_at,id) WHERE status IN ('ready','retry')`
    await tx`ALTER TABLE story_asset_image_sync_jobs
      ADD COLUMN IF NOT EXISTS plan_id text, ADD COLUMN IF NOT EXISTS identity_key text,
      ADD COLUMN IF NOT EXISTS replace_primary boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS candidate boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS dismissed integer[] NOT NULL DEFAULT ARRAY[]::int[]`
    await tx`DROP INDEX IF EXISTS story_asset_image_sync_jobs_target_idx`
    await tx`CREATE INDEX IF NOT EXISTS story_asset_image_sync_jobs_primary_idx ON story_asset_image_sync_jobs(variant_id,id) WHERE is_primary`
    await tx`CREATE INDEX IF NOT EXISTS story_asset_image_sync_jobs_plan_idx ON story_asset_image_sync_jobs(account_id,plan_id,identity_key)`
    await tx`CREATE INDEX IF NOT EXISTS story_asset_image_sync_jobs_cleanup_idx ON story_asset_image_sync_jobs(updated_at,id) WHERE status IN ('done','skipped')`
    await tx`CREATE TABLE IF NOT EXISTS story_asset_image_receipts (
      account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, plan_id text NOT NULL,
      identity_key text NOT NULL, node_id text NOT NULL, last_job_id bigint NOT NULL, status text NOT NULL, reason text,
      PRIMARY KEY (account_id, plan_id, identity_key, node_id))`
    if (options.dropLegacyTables) {
      await tx`DROP TABLE IF EXISTS asset_publications`
      await tx`DROP TABLE IF EXISTS task_completion_events`
    }
  })
}

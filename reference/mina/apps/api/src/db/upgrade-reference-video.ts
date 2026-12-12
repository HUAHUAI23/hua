/**
 * Structure-only upgrade for reference videos (docs/design/agent-plaza/11). Repeatable: every
 * statement checks what exists first; added columns accept null, so adding them rewrites nothing.
 * Built-in catalogue models the vendors document as reading video are marked where nobody set it.
 * Statements that lock live tables (foreign keys lock the tables they reference) wait briefly and
 * try again instead of queueing others behind them (see {@link runDdl}).
 */
import type { Sql } from 'postgres'

import { runDdl } from './ddl-lock'

const createTable = `CREATE TABLE IF NOT EXISTS "episode_references" (
  "id" text PRIMARY KEY,
  "account_id" text NOT NULL,
  "project_id" text NOT NULL,
  "episode_id" text NOT NULL,
  "created_by_user_id" text,
  "source_media_object_id" text NOT NULL,
  "source_name" text NOT NULL,
  "status" text DEFAULT 'analyzing' NOT NULL,
  "method" text,
  "model" text,
  "probe" jsonb,
  "cuts" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "overview_sheet_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "segments" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "breakdown" jsonb,
  "focus" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cast_mapping" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "allow_media_reference" boolean DEFAULT false NOT NULL,
  "clips" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "progress" jsonb,
  "analysis_run_id" text,
  "error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
)`

const foreignKeys = [
  `ALTER TABLE "episode_references" ADD CONSTRAINT "episode_references_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE`,
  `ALTER TABLE "episode_references" ADD CONSTRAINT "episode_references_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE`,
  `ALTER TABLE "episode_references" ADD CONSTRAINT "episode_references_episode_id_episodes_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE CASCADE`,
  `ALTER TABLE "episode_references" ADD CONSTRAINT "episode_references_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
]

const constraintName = (statement: string): string => /ADD CONSTRAINT "([^"]+)"/.exec(statement)![1]!

/** Built-in models whose vendor documents video input (火山方舟 `video_url`, checked 2026-11-22). */
export const VIDEO_INPUT_MODELS = ['doubao-seed-2-1-turbo-260628', 'doubao-seed-2-1-pro-260628'] as const

export const upgradeReferenceVideo = async (client: Sql, options: { lockTimeout?: string; pauseMs?: number } = {}): Promise<void> => {
  await runDdl(client, createTable, options)
  await runDdl(client, 'CREATE INDEX IF NOT EXISTS "episode_references_episode_idx" ON "episode_references" ("account_id", "episode_id", "created_at")', options)
  for (const statement of foreignKeys) {
    const [existing] = await client`select 1 from pg_constraint where conname = ${constraintName(statement)} and connamespace = current_schema()::regnamespace`
    if (!existing) await runDdl(client, statement, options)
  }
  const [models] = await client`SELECT to_regclass('language_models') IS NOT NULL AS present`
  if (models?.present) {
    await runDdl(client, 'ALTER TABLE "language_models" ADD COLUMN IF NOT EXISTS "video" boolean', options)
    // Only rows nobody has decided on: an administrator's explicit value stays.
    await client`UPDATE language_models SET video = true WHERE origin = 'builtin' AND video IS NULL AND id IN ${client([...VIDEO_INPUT_MODELS])}`
  }
  const [preferences] = await client`SELECT to_regclass('language_model_preferences') IS NOT NULL AS present`
  if (preferences?.present) await runDdl(client, 'ALTER TABLE "language_model_preferences" ADD COLUMN IF NOT EXISTS "video_model" text', options)
  const [capabilities] = await client`SELECT to_regclass('ai_model_capabilities') IS NOT NULL AS present`
  if (capabilities?.present) await runDdl(client, 'ALTER TABLE "ai_model_capabilities" ADD COLUMN IF NOT EXISTS "video_input" boolean', options)
}

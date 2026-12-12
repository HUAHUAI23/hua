/**
 * Structure-only upgrade for free chat (docs/design/free-chat). Repeatable: every statement checks
 * what exists first. New columns on chat tables are nullable or carry a constant default, so adding
 * them rewrites nothing; their indexes are built concurrently. The sole association backfill sets a
 * conversation's prompt set from its active lane's prompt, without changing any chat message.
 * Generated from `schema.ts` so every constraint and index name matches it.
 */
import type { Sql } from 'postgres'

const newTables = [  `CREATE TABLE IF NOT EXISTS "chat_message_versions" (
	"message_id" text,
	"version" integer,
	"account_id" text NOT NULL,
	"parts" jsonb NOT NULL,
	"status" text NOT NULL,
	"paired_user_version" integer,
	"model" text,
	"run_id" text,
	"token_estimate" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_message_versions_pkey" PRIMARY KEY("message_id","version")
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_conversations" (
	"thread_id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"active_lane_id" text NOT NULL,
	"lane_count" integer DEFAULT 1 NOT NULL,
	"output_count" integer DEFAULT 0 NOT NULL,
	"pinned_at" timestamp with time zone,
	"last_read_at" timestamp with time zone,
	"auto_compaction" jsonb,
	"project_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_lane_compactions" (
	"lane_id" text,
	"seq" integer,
	"account_id" text NOT NULL,
	"up_to_order" integer NOT NULL,
	"folded_turns" integer NOT NULL,
	"summary" text NOT NULL,
	"token_estimate" integer NOT NULL,
	"trigger" text NOT NULL,
	"model" text,
	"run_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_chat_lane_compactions_pkey" PRIMARY KEY("lane_id","seq")
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_lane_references" (
	"lane_id" text,
	"position" integer,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"source_lane_id" text,
	"source_label" text NOT NULL,
	"summary_message_id" text,
	"content" text NOT NULL,
	"content_mode" text DEFAULT 'both' NOT NULL,
	"turn_count" integer NOT NULL,
	"omitted_turns" integer DEFAULT 0 NOT NULL,
	"source_user_orders" jsonb NOT NULL,
	"token_estimate" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_chat_lane_references_pkey" PRIMARY KEY("lane_id","position")
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_lanes" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"name" text NOT NULL,
	"preset_id" text,
	"preset_revision" integer,
	"carry" jsonb NOT NULL,
	"compress" jsonb,
	"seed" jsonb DEFAULT '[]' NOT NULL,
	"seed_token_estimate" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"compress_source" jsonb,
	"auto_compaction" jsonb,
	"created_from_message_id" text,
	"created_by_user_id" text,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_chat_lanes_preset_pair_check" CHECK (("preset_id" is null) = ("preset_revision" is null))
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_output_revisions" (
	"output_id" text,
	"revision" integer,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_chat_output_revisions_pkey" PRIMARY KEY("output_id","revision")
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_outputs" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"name" text NOT NULL,
	"content" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"char_count" integer NOT NULL,
	"source_lane_id" text,
	"source_message_id" text,
	"source_version" integer,
	"source_excerpt" jsonb,
	"origin_output_id" text,
	"origin_thread_id" text,
	"origin_revision" integer,
	"created_by_user_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_packs" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"market_listing_id" text,
	"market_purchase_id" text,
	"market_trial" boolean DEFAULT false NOT NULL,
	"origin_listing_id" text,
	"origin_version_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_preset_revisions" (
	"preset_id" text,
	"revision" integer,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"system_prompt" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "free_chat_preset_revisions_pkey" PRIMARY KEY("preset_id","revision")
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_presets" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"pack_id" text NOT NULL,
	"name" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"system_prompt" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_projects" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "free_chat_settings" (
	"account_id" text PRIMARY KEY,
	"auto_compaction" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
]

const newColumns: Array<[table: string, column: string, type: string]> = [
  ['free_chat_conversations', 'system_pack_id', 'text'],
  ['free_chat_lanes', 'system_preset', 'jsonb'],
  ['chat_messages', 'lane_id', 'text'], ['chat_messages', 'preview', 'text'], ['chat_messages', 'token_estimate', 'integer DEFAULT 0 NOT NULL'], ['chat_messages', 'version_count', 'integer DEFAULT 1 NOT NULL'], ['chat_messages', 'selected_version', 'integer DEFAULT 1 NOT NULL'], ['chat_messages', 'paired_user_version', 'integer'], ['chat_assistant_runs', 'model', 'text'], ['free_chat_outputs', 'origin_output_id', 'text'], ['free_chat_outputs', 'origin_thread_id', 'text'], ['free_chat_outputs', 'origin_revision', 'integer'], ['free_chat_conversations', 'project_id', 'text'], ['free_chat_conversations', 'pack_id', 'text']]

const newTableIndexes = [  `CREATE INDEX IF NOT EXISTS "free_chat_conversations_project_idx" ON "free_chat_conversations" ("project_id") WHERE "project_id" is not null`,
  `CREATE INDEX IF NOT EXISTS "free_chat_projects_account_recent_idx" ON "free_chat_projects" ("account_id","updated_at")`,
  `CREATE INDEX IF NOT EXISTS "free_chat_conversations_pinned_idx" ON "free_chat_conversations" ("account_id","pinned_at") WHERE "pinned_at" is not null and "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "free_chat_conversations_deleted_idx" ON "free_chat_conversations" ("deleted_at") WHERE "deleted_at" is not null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "free_chat_lanes_thread_ordinal_uidx" ON "free_chat_lanes" ("thread_id","ordinal")`,
  `CREATE INDEX IF NOT EXISTS "free_chat_outputs_thread_idx" ON "free_chat_outputs" ("thread_id","created_at") WHERE "deleted_at" is null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "free_chat_outputs_thread_name_uidx" ON "free_chat_outputs" ("thread_id",lower("name")) WHERE "deleted_at" is null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "free_chat_outputs_thread_origin_uidx" ON "free_chat_outputs" ("thread_id","origin_output_id") WHERE "origin_output_id" is not null and "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "free_chat_outputs_account_recent_idx" ON "free_chat_outputs" ("account_id","updated_at") WHERE "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "free_chat_packs_account_order_idx" ON "free_chat_packs" ("account_id","sort_order") WHERE "deleted_at" is null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "free_chat_packs_account_default_uidx" ON "free_chat_packs" ("account_id") WHERE "is_default" and "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "free_chat_presets_pack_order_idx" ON "free_chat_presets" ("account_id","pack_id","sort_order") WHERE "deleted_at" is null`,
]

/** Built without blocking writes on tables that already hold conversations. */
const existingTableIndexes = [  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "chat_assistant_runs_account_running_idx" ON "chat_assistant_runs" ("account_id","chain_key") WHERE "status" = 'running'`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "chat_messages_lane_order_idx" ON "chat_messages" ("thread_id","lane_id","order_index") WHERE "lane_id" is not null`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "chat_threads_free_chat_recent_idx" ON "chat_threads" ("account_id","status","last_message_at","id") WHERE "purpose" = 'free_chat'`,
]

const foreignKeys = [  `ALTER TABLE "chat_message_versions" ADD CONSTRAINT "chat_message_versions_message_id_chat_messages_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_conversations" ADD CONSTRAINT "free_chat_conversations_project_id_free_chat_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "free_chat_projects"("id") ON DELETE SET NULL`,
  `ALTER TABLE "free_chat_conversations" ADD CONSTRAINT "free_chat_conversations_pack_id_free_chat_packs_id_fkey" FOREIGN KEY ("pack_id") REFERENCES "free_chat_packs"("id") ON DELETE SET NULL`,
  `ALTER TABLE "free_chat_projects" ADD CONSTRAINT "free_chat_projects_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "chat_message_versions" ADD CONSTRAINT "chat_message_versions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_conversations" ADD CONSTRAINT "free_chat_conversations_thread_id_chat_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_conversations" ADD CONSTRAINT "free_chat_conversations_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_lane_compactions" ADD CONSTRAINT "free_chat_lane_compactions_lane_id_free_chat_lanes_id_fkey" FOREIGN KEY ("lane_id") REFERENCES "free_chat_lanes"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_lane_compactions" ADD CONSTRAINT "free_chat_lane_compactions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_lane_compactions" ADD CONSTRAINT "free_chat_lane_compactions_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "free_chat_lane_references" ADD CONSTRAINT "free_chat_lane_references_lane_id_free_chat_lanes_id_fkey" FOREIGN KEY ("lane_id") REFERENCES "free_chat_lanes"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_lane_references" ADD CONSTRAINT "free_chat_lane_references_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_lanes" ADD CONSTRAINT "free_chat_lanes_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_lanes" ADD CONSTRAINT "free_chat_lanes_thread_id_chat_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_lanes" ADD CONSTRAINT "free_chat_lanes_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "free_chat_output_revisions" ADD CONSTRAINT "free_chat_output_revisions_output_id_free_chat_outputs_id_fkey" FOREIGN KEY ("output_id") REFERENCES "free_chat_outputs"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_outputs" ADD CONSTRAINT "free_chat_outputs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_outputs" ADD CONSTRAINT "free_chat_outputs_thread_id_chat_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_outputs" ADD CONSTRAINT "free_chat_outputs_source_message_id_chat_messages_id_fkey" FOREIGN KEY ("source_message_id") REFERENCES "chat_messages"("id") ON DELETE SET NULL`,
  `ALTER TABLE "free_chat_outputs" ADD CONSTRAINT "free_chat_outputs_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "free_chat_packs" ADD CONSTRAINT "free_chat_packs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_preset_revisions" ADD CONSTRAINT "free_chat_preset_revisions_preset_id_free_chat_presets_id_fkey" FOREIGN KEY ("preset_id") REFERENCES "free_chat_presets"("id") ON DELETE CASCADE`,
  `ALTER TABLE "free_chat_preset_revisions" ADD CONSTRAINT "free_chat_preset_revisions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_presets" ADD CONSTRAINT "free_chat_presets_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "free_chat_presets" ADD CONSTRAINT "free_chat_presets_pack_id_free_chat_packs_id_fkey" FOREIGN KEY ("pack_id") REFERENCES "free_chat_packs"("id")`,
  `ALTER TABLE "free_chat_settings" ADD CONSTRAINT "free_chat_settings_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
]

/** Columns an earlier draft of this upgrade created and free chat no longer has; never released. */
const droppedColumns: Array<[table: string, column: string]> = [['free_chat_presets', 'assistant_prompt'], ['free_chat_preset_revisions', 'assistant_prompt']]

const constraintName = (statement: string): string => /ADD CONSTRAINT "([^"]+)"/.exec(statement)![1]!

export async function upgradeFreeChat(sql: Sql): Promise<void> {
  for (const statement of newTables) await sql.unsafe(statement)
  for (const [table, column, type] of newColumns) await sql.unsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "${column}" ${type}`)
  await sql.unsafe(`UPDATE free_chat_conversations c SET pack_id = p.pack_id FROM free_chat_lanes l JOIN free_chat_presets p ON p.id = l.preset_id WHERE c.pack_id IS NULL AND c.system_pack_id IS NULL AND l.id = c.active_lane_id`)
  for (const [table, column] of droppedColumns) await sql.unsafe(`ALTER TABLE "${table}" DROP COLUMN IF EXISTS "${column}"`)
  for (const statement of newTableIndexes) await sql.unsafe(statement)
  for (const statement of existingTableIndexes) await sql.unsafe(statement)
  for (const statement of foreignKeys) {
    const [present] = await sql`SELECT 1 FROM pg_constraint WHERE conname = ${constraintName(statement)} AND connamespace = current_schema()::regnamespace`
    if (!present) await sql.unsafe(statement)
  }
}

/**
 * Structure-only upgrade for the help assistant (docs/design/assistants/02). Repeatable: every
 * statement checks what exists first. All tables are new, so nothing existing is rewritten.
 * Generated from `product-help-schema.ts` so every constraint and index name matches it.
 */
import type { Sql } from 'postgres'

const newTables = [
  `CREATE TABLE IF NOT EXISTS "help_active_release" (
	"id" text PRIMARY KEY,
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_active_release_singleton_check" CHECK ("id" = 'platform')
);
`,
  `CREATE TABLE IF NOT EXISTS "help_article_revisions" (
	"id" text PRIMARY KEY,
	"article_id" text NOT NULL,
	"locale" text NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"body" text NOT NULL,
	"areas" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_article_revisions_version_unique" UNIQUE("article_id","locale","version"),
	CONSTRAINT "help_article_revisions_locale_check" CHECK ("locale" in ('zh-Hans', 'en'))
);
`,
  `CREATE TABLE IF NOT EXISTS "help_articles" (
	"id" text PRIMARY KEY,
	"key" text NOT NULL CONSTRAINT "help_articles_key_unique" UNIQUE,
	"archived_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_compactions" (
	"conversation_id" text,
	"through_position" integer,
	"through_message_id" text NOT NULL,
	"summary" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_compactions_pkey" PRIMARY KEY("conversation_id","through_position")
);
`,
  `CREATE TABLE IF NOT EXISTS "help_conversations" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_embedding_spaces" (
	"id" text PRIMARY KEY,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_embedding_spaces_model_unique" UNIQUE("model","dimensions")
);
`,
  `CREATE TABLE IF NOT EXISTS "help_embeddings" (
	"space_id" text,
	"content_hash" text,
	"vector" real[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_embeddings_pkey" PRIMARY KEY("space_id","content_hash")
);
`,
  `CREATE TABLE IF NOT EXISTS "help_feedback" (
	"message_id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"rating" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_index_builds" (
	"release_id" text,
	"space_id" text,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sections" integer DEFAULT 0 NOT NULL,
	"embedded" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_index_builds_pkey" PRIMARY KEY("release_id","space_id"),
	CONSTRAINT "help_index_builds_status_check" CHECK ("status" in ('queued', 'building', 'ready', 'failed'))
);
`,
  `CREATE TABLE IF NOT EXISTS "help_messages" (
	"id" text PRIMARY KEY,
	"conversation_id" text NOT NULL,
	"account_id" text NOT NULL,
	"position" integer NOT NULL,
	"role" text NOT NULL,
	"parts" jsonb NOT NULL,
	"context" jsonb,
	"status" text NOT NULL,
	"mode" text,
	"model" text,
	"release_id" text,
	"retrieval" jsonb,
	"unavailable" jsonb,
	"activities" jsonb,
	"usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_messages_position_unique" UNIQUE("conversation_id","position"),
	CONSTRAINT "help_messages_role_check" CHECK ("role" in ('user', 'assistant'))
);
`,
  `CREATE TABLE IF NOT EXISTS "help_model_calls" (
	"id" text PRIMARY KEY,
	"account_id" text,
	"conversation_id" text,
	"message_id" text,
	"purpose" text NOT NULL,
	"credential_source" text NOT NULL,
	"provider_name" text NOT NULL,
	"model_id" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"charged_credits" real,
	"error_code" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
`,
  `CREATE TABLE IF NOT EXISTS "help_releases" (
	"id" text PRIMARY KEY,
	"sequence" integer NOT NULL CONSTRAINT "help_releases_sequence_unique" UNIQUE,
	"manifest" jsonb NOT NULL,
	"manifest_hash" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_sections" (
	"id" text PRIMARY KEY,
	"release_id" text NOT NULL,
	"article_revision_id" text NOT NULL,
	"article_key" text NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"heading_path" jsonb NOT NULL,
	"body" text NOT NULL,
	"areas" jsonb NOT NULL,
	"position" integer NOT NULL,
	"content_hash" text NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_settings_revisions" (
	"id" text PRIMARY KEY,
	"version" integer NOT NULL CONSTRAINT "help_settings_revisions_version_unique" UNIQUE,
	"prompts" jsonb NOT NULL,
	"recommended_model" text,
	"suggestions" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
`,
  `CREATE TABLE IF NOT EXISTS "help_vector_settings" (
	"id" text PRIMARY KEY,
	"embedding_model" text,
	"dimensions" integer,
	"active_space_id" text,
	"pending_space_id" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_vector_settings_singleton_check" CHECK ("id" = 'platform')
);
`,
]

const newTableIndexes = [
  `CREATE INDEX IF NOT EXISTS "help_conversations_account_idx" ON "help_conversations" ("account_id","updated_at")`,
  `CREATE INDEX IF NOT EXISTS "help_feedback_rating_idx" ON "help_feedback" ("rating","updated_at")`,
  `CREATE INDEX IF NOT EXISTS "help_index_builds_due_idx" ON "help_index_builds" ("status","next_retry_at")`,
  `CREATE INDEX IF NOT EXISTS "help_messages_created_idx" ON "help_messages" ("created_at")`,
  `CREATE INDEX IF NOT EXISTS "help_model_calls_started_idx" ON "help_model_calls" ("started_at")`,
  `CREATE INDEX IF NOT EXISTS "help_model_calls_message_idx" ON "help_model_calls" ("message_id")`,
  `CREATE INDEX IF NOT EXISTS "help_sections_release_idx" ON "help_sections" ("release_id","locale","article_key","position")`,
]

const foreignKeys = [
  `ALTER TABLE "help_active_release" ADD CONSTRAINT "help_active_release_release_id_help_releases_id_fkey" FOREIGN KEY ("release_id") REFERENCES "help_releases"("id")`,
  `ALTER TABLE "help_article_revisions" ADD CONSTRAINT "help_article_revisions_article_id_help_articles_id_fkey" FOREIGN KEY ("article_id") REFERENCES "help_articles"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_compactions" ADD CONSTRAINT "help_compactions_conversation_id_help_conversations_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "help_conversations"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_conversations" ADD CONSTRAINT "help_conversations_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_embeddings" ADD CONSTRAINT "help_embeddings_space_id_help_embedding_spaces_id_fkey" FOREIGN KEY ("space_id") REFERENCES "help_embedding_spaces"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_feedback" ADD CONSTRAINT "help_feedback_message_id_help_messages_id_fkey" FOREIGN KEY ("message_id") REFERENCES "help_messages"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_index_builds" ADD CONSTRAINT "help_index_builds_release_id_help_releases_id_fkey" FOREIGN KEY ("release_id") REFERENCES "help_releases"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_index_builds" ADD CONSTRAINT "help_index_builds_space_id_help_embedding_spaces_id_fkey" FOREIGN KEY ("space_id") REFERENCES "help_embedding_spaces"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_conversation_id_help_conversations_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "help_conversations"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_release_id_help_releases_id_fkey" FOREIGN KEY ("release_id") REFERENCES "help_releases"("id") ON DELETE SET NULL`,
  `ALTER TABLE "help_sections" ADD CONSTRAINT "help_sections_release_id_help_releases_id_fkey" FOREIGN KEY ("release_id") REFERENCES "help_releases"("id") ON DELETE CASCADE`,
  `ALTER TABLE "help_sections" ADD CONSTRAINT "help_sections_i4pAGLa5KauP_fkey" FOREIGN KEY ("article_revision_id") REFERENCES "help_article_revisions"("id")`,
  `ALTER TABLE "help_vector_settings" ADD CONSTRAINT "help_vector_settings_T2QcgI0iLQgz_fkey" FOREIGN KEY ("active_space_id") REFERENCES "help_embedding_spaces"("id")`,
  `ALTER TABLE "help_vector_settings" ADD CONSTRAINT "help_vector_settings_Y2cHgU1sPKja_fkey" FOREIGN KEY ("pending_space_id") REFERENCES "help_embedding_spaces"("id")`,
]

const constraintName = (statement: string): string => /ADD CONSTRAINT "([^"]+)"/.exec(statement)![1]!

export async function upgradeProductHelp(sql: Sql): Promise<void> {
  for (const statement of newTables) await sql.unsafe(statement)
  for (const statement of newTableIndexes) await sql.unsafe(statement)
  for (const statement of foreignKeys) {
    const [present] = await sql`SELECT 1 FROM pg_constraint WHERE conname = ${constraintName(statement)} AND connamespace = current_schema()::regnamespace`
    if (!present) await sql.unsafe(statement)
  }
}

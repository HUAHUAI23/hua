/**
 * Structure-only upgrade for the creative market (docs/design/creative-market). Repeatable: every
 * statement checks what exists first. Indexes on tables that already hold rows are built
 * concurrently; constraints added to existing tables are added NOT VALID and validated afterwards.
 * No data is copied or rewritten.
 */
import type { Sql } from 'postgres'
import { upgradeMarketListingArchive } from './upgrade-market-listing-archive'

const newTables = [
  `CREATE TABLE IF NOT EXISTS "market_contents" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"locale" text NOT NULL,
	"format_version" integer DEFAULT 1 NOT NULL,
	"structure_tag" text NOT NULL,
	"module_count" integer NOT NULL,
	"coverage" jsonb NOT NULL,
	"byte_size" integer NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "market_listing_daily_stats" (
	"day" date,
	"listing_id" text,
	"seller_account_id" text NOT NULL,
	"kind" text NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"ranked_orders" integer DEFAULT 0 NOT NULL,
	"free_claims" integer DEFAULT 0 NOT NULL,
	"gross" numeric(16,6) DEFAULT '0' NOT NULL,
	"commission" numeric(16,6) DEFAULT '0' NOT NULL,
	"seller_income" numeric(16,6) DEFAULT '0' NOT NULL,
	"refunds" integer DEFAULT 0 NOT NULL,
	"refund_amount" numeric(16,6) DEFAULT '0' NOT NULL,
	"trial_accounts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "market_listing_daily_stats_pkey" PRIMARY KEY("day","listing_id")
)`,
  `CREATE TABLE IF NOT EXISTS "market_listing_versions" (
	"id" text PRIMARY KEY,
	"listing_id" text NOT NULL,
	"version_no" integer NOT NULL,
	"status" text NOT NULL,
	"content_id" text NOT NULL,
	"source_package_id" text NOT NULL,
	"origin_listing_id" text,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"description" text NOT NULL,
	"cover_card_media_id" text NOT NULL,
	"cover_hero_media_id" text NOT NULL,
	"cover_template" jsonb,
	"tag_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"trial_scope" jsonb NOT NULL,
	"examples" jsonb DEFAULT '[]' NOT NULL,
	"changelog" text DEFAULT '' NOT NULL,
	"submitted_by_user_id" text,
	"submitted_at" timestamp with time zone NOT NULL,
	"reviewed_by_user_id" text,
	"reviewed_at" timestamp with time zone,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "market_listings" (
	"id" text PRIMARY KEY,
	"seller_account_id" text NOT NULL,
	"kind" text NOT NULL,
	"locale" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"visibility" text DEFAULT 'hidden' NOT NULL,
	"price_credits" integer DEFAULT 0 NOT NULL,
	"current_version_id" text,
	"pending_version_id" text,
	"version_seq" integer DEFAULT 0 NOT NULL,
	"draft" jsonb DEFAULT '{}' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"cover_card_media_id" text,
	"cover_hero_media_id" text,
	"tag_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"featured_rank" integer,
	"featured_note" text,
	"sales_count" integer DEFAULT 0 NOT NULL,
	"popularity_30d" integer DEFAULT 0 NOT NULL,
	"rating_sum" integer DEFAULT 0 NOT NULL,
	"rating_count" integer DEFAULT 0 NOT NULL,
	"rating_score" numeric(6,4) DEFAULT '0' NOT NULL,
	"first_published_at" timestamp with time zone,
	"last_version_at" timestamp with time zone,
	"delisted_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_listings_price_check" CHECK ("price_credits" >= 0),
	CONSTRAINT "market_listings_rating_check" CHECK ("rating_count" >= 0 and "rating_sum" between "rating_count" and "rating_count" * 5)
)`,
  `CREATE TABLE IF NOT EXISTS "market_moderation_events" (
	"id" text PRIMARY KEY,
	"actor_user_id" text,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"listing_id" text,
	"reason" text,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "market_purchases" (
	"id" text PRIMARY KEY,
	"order_no" text NOT NULL,
	"listing_id" text NOT NULL,
	"version_id" text NOT NULL,
	"buyer_account_id" text NOT NULL,
	"buyer_user_id" text,
	"seller_account_id" text NOT NULL,
	"price" numeric(16,6) NOT NULL,
	"commission_bps" integer NOT NULL,
	"commission_amount" numeric(16,6) NOT NULL,
	"seller_amount" numeric(16,6) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settlement_status" text NOT NULL,
	"settle_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"refund_amount" numeric(16,6) DEFAULT '0' NOT NULL,
	"clawback_amount" numeric(16,6) DEFAULT '0' NOT NULL,
	"platform_absorbed" numeric(16,6) DEFAULT '0' NOT NULL,
	"refunded_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"risk_flags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"ranked" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_purchases_amount_check" CHECK ("price" >= 0 and "commission_amount" >= 0 and "seller_amount" >= 0 and "commission_amount" + "seller_amount" = "price" and "refund_amount" <= "price")
)`,
  `CREATE TABLE IF NOT EXISTS "market_reports" (
	"id" text PRIMARY KEY,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"listing_id" text NOT NULL,
	"reporter_account_id" text NOT NULL,
	"reporter_user_id" text,
	"reason" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"evidence_listing_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"action" text,
	"resolution" text,
	"handled_by_user_id" text,
	"handled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "market_reviews" (
	"id" text PRIMARY KEY,
	"listing_id" text NOT NULL,
	"purchase_id" text NOT NULL,
	"author_account_id" text NOT NULL,
	"author_user_id" text,
	"rating" smallint NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"seller_reply" text,
	"seller_replied_at" timestamp with time zone,
	"status" text DEFAULT 'visible' NOT NULL,
	"hidden_reason" text,
	"counted" boolean DEFAULT true NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_reviews_rating_check" CHECK ("rating" between 1 and 5),
	CONSTRAINT "market_reviews_length_check" CHECK (char_length("body") <= 500 and ("seller_reply" is null or char_length("seller_reply") <= 500))
)`,
  `CREATE TABLE IF NOT EXISTS "market_tags" (
	"id" text PRIMARY KEY,
	"slug" text NOT NULL,
	"name_zh_hans" text NOT NULL,
	"name_en" text NOT NULL,
	"scope" text DEFAULT 'both' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "market_trial_usage" (
	"account_id" text,
	"listing_id" text,
	"turns_used" integer DEFAULT 0 NOT NULL,
	"first_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_trial_usage_pkey" PRIMARY KEY("account_id","listing_id")
)`,
  `CREATE TABLE IF NOT EXISTS "script_shared_playbook_snapshots" (
	"id" text PRIMARY KEY,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
)`,
]

const newColumns = [
  `ALTER TABLE "agent_prompt_packages" ADD COLUMN IF NOT EXISTS "market_listing_id" text`,
  `ALTER TABLE "agent_prompt_packages" ADD COLUMN IF NOT EXISTS "market_purchase_id" text`,
  `ALTER TABLE "agent_prompt_packages" ADD COLUMN IF NOT EXISTS "market_trial" boolean DEFAULT false NOT NULL`,
  `ALTER TABLE "agent_prompt_packages" ADD COLUMN IF NOT EXISTS "origin_listing_id" text`,
  `ALTER TABLE "agent_prompt_packages" ADD COLUMN IF NOT EXISTS "origin_version_id" text`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "order_no" text`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "user_id" text`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "pack_id" text`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "bonus_credits" numeric(16,6) DEFAULT '0' NOT NULL`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "payment_id" text`,
  `ALTER TABLE "billing_top_ups" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone`,
  `ALTER TABLE "chat_threads" ADD COLUMN IF NOT EXISTS "market_trial_listing_id" text`,
  `ALTER TABLE "membership_orders" ADD COLUMN IF NOT EXISTS "payment_kind" text DEFAULT 'money' NOT NULL`,
  `ALTER TABLE "membership_orders" ADD COLUMN IF NOT EXISTS "credit_amount" numeric(16,6)`,
  `ALTER TABLE "membership_plans" ADD COLUMN IF NOT EXISTS "credit_price" numeric(16,6)`,
  `ALTER TABLE "script_playbooks" ADD COLUMN IF NOT EXISTS "market_listing_id" text`,
  `ALTER TABLE "script_playbooks" ADD COLUMN IF NOT EXISTS "market_purchase_id" text`,
  `ALTER TABLE "script_playbooks" ADD COLUMN IF NOT EXISTS "market_trial" boolean DEFAULT false NOT NULL`,
  `ALTER TABLE "script_playbooks" ADD COLUMN IF NOT EXISTS "origin_listing_id" text`,
  `ALTER TABLE "script_playbooks" ADD COLUMN IF NOT EXISTS "origin_version_id" text`,
  `ALTER TABLE "script_stage_runs" ADD COLUMN IF NOT EXISTS "shared_playbook_snapshot_id" text`,
  `ALTER TABLE "scripts" ADD COLUMN IF NOT EXISTS "market_trial_listing_id" text`,
]

/** Indexes of the new tables: empty, so built directly. */
const newTableIndexes = [
  `CREATE INDEX IF NOT EXISTS "market_listing_daily_stats_listing_idx" ON "market_listing_daily_stats" ("listing_id","day")`,
  `CREATE INDEX IF NOT EXISTS "market_listing_daily_stats_seller_idx" ON "market_listing_daily_stats" ("seller_account_id","day")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_listing_versions_no_uidx" ON "market_listing_versions" ("listing_id","version_no")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_listing_versions_pending_uidx" ON "market_listing_versions" ("listing_id") WHERE "status" = 'pending'`,
  `CREATE INDEX IF NOT EXISTS "market_listing_versions_queue_idx" ON "market_listing_versions" ("submitted_at","id") WHERE "status" = 'pending'`,
  `CREATE INDEX IF NOT EXISTS "market_listing_versions_content_idx" ON "market_listing_versions" ("content_id")`,
  `CREATE INDEX IF NOT EXISTS "market_listings_popular_idx" ON "market_listings" ("kind","popularity_30d" desc,"id" desc) WHERE "status" = 'published'`,
  `CREATE INDEX IF NOT EXISTS "market_listings_latest_idx" ON "market_listings" ("kind","last_version_at" desc,"id" desc) WHERE "status" = 'published'`,
  `CREATE INDEX IF NOT EXISTS "market_listings_rating_idx" ON "market_listings" ("kind","rating_score" desc,"id" desc) WHERE "status" = 'published'`,
  `CREATE INDEX IF NOT EXISTS "market_listings_featured_idx" ON "market_listings" ("kind","featured_rank","id") WHERE "status" = 'published' and "featured_rank" is not null`,
  `CREATE INDEX IF NOT EXISTS "market_listings_tags_idx" ON "market_listings" USING gin ("tag_ids") WHERE "status" = 'published'`,
  `CREATE INDEX IF NOT EXISTS "market_listings_seller_idx" ON "market_listings" ("seller_account_id","updated_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_listings_status_idx" ON "market_listings" ("status","updated_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_moderation_events_listing_idx" ON "market_moderation_events" ("listing_id","created_at" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_moderation_events_created_idx" ON "market_moderation_events" ("created_at" desc,"id" desc)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_purchases_buyer_listing_uidx" ON "market_purchases" ("buyer_account_id","listing_id")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_purchases_order_no_uidx" ON "market_purchases" ("order_no")`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_buyer_idx" ON "market_purchases" ("buyer_account_id","created_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_seller_idx" ON "market_purchases" ("seller_account_id","created_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_seller_pending_idx" ON "market_purchases" ("seller_account_id") WHERE "settlement_status" = 'pending'`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_settle_idx" ON "market_purchases" ("settle_at","id") WHERE "settlement_status" = 'pending'`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_listing_idx" ON "market_purchases" ("listing_id","created_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_purchases_created_idx" ON "market_purchases" ("created_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_reports_queue_idx" ON "market_reports" ("status","created_at","id")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_reports_open_uidx" ON "market_reports" ("reporter_account_id","target_type","target_id") WHERE "status" = 'open'`,
  `CREATE INDEX IF NOT EXISTS "market_reports_reporter_idx" ON "market_reports" ("reporter_account_id","created_at" desc,"id" desc)`,
  `CREATE INDEX IF NOT EXISTS "market_reports_listing_idx" ON "market_reports" ("listing_id","created_at" desc)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_reviews_purchase_uidx" ON "market_reviews" ("purchase_id")`,
  `CREATE INDEX IF NOT EXISTS "market_reviews_listing_idx" ON "market_reviews" ("listing_id","created_at" desc,"id" desc) WHERE "status" = 'visible'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "market_tags_slug_uidx" ON "market_tags" ("slug")`,
  `CREATE INDEX IF NOT EXISTS "market_trial_usage_first_used_idx" ON "market_trial_usage" ("first_used_at")`,
]

/** Indexes on tables that already hold rows: built without blocking writes. */
const existingTableIndexes = [
  `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "agent_prompt_packages_account_purchase_uidx" ON "agent_prompt_packages" ("account_id","market_purchase_id") WHERE "market_purchase_id" is not null and "deleted_at" is null`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "agent_prompt_packages_market_listing_idx" ON "agent_prompt_packages" ("market_listing_id") WHERE "market_listing_id" is not null`,
  `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "billing_top_ups_order_no_uidx" ON "billing_top_ups" ("order_no") WHERE "order_no" is not null`,
  `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "billing_top_ups_pending_uidx" ON "billing_top_ups" ("account_id") WHERE "status" = 'pending' and "payment_id" is not null`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "chat_threads_market_trial_idx" ON "chat_threads" ("market_trial_listing_id","created_at") WHERE "market_trial_listing_id" is not null`,
  `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "script_playbooks_account_purchase_uidx" ON "script_playbooks" ("account_id","market_purchase_id") WHERE "market_purchase_id" is not null and "deleted_at" is null`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "script_playbooks_market_listing_idx" ON "script_playbooks" ("market_listing_id") WHERE "market_listing_id" is not null`,
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS "scripts_market_trial_idx" ON "scripts" ("market_trial_listing_id","created_at") WHERE "market_trial_listing_id" is not null`,
]

const constraints: Array<[table: string, name: string, definition: string]> = [
  ['billing_top_ups', 'billing_top_ups_user_id_users_id_fkey', `FOREIGN KEY ("user_id") REFERENCES "users"("id")`],
  ['market_listing_daily_stats', 'market_listing_daily_stats_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['market_listing_versions', 'market_listing_versions_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['market_listing_versions', 'market_listing_versions_content_id_market_contents_id_fkey', `FOREIGN KEY ("content_id") REFERENCES "market_contents"("id")`],
  ['market_listing_versions', 'market_listing_versions_submitted_by_user_id_users_id_fkey', `FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id")`],
  ['market_listing_versions', 'market_listing_versions_reviewed_by_user_id_users_id_fkey', `FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id")`],
  ['market_listings', 'market_listings_seller_account_id_accounts_id_fkey', `FOREIGN KEY ("seller_account_id") REFERENCES "accounts"("id")`],
  ['market_moderation_events', 'market_moderation_events_actor_user_id_users_id_fkey', `FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")`],
  ['market_purchases', 'market_purchases_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['market_purchases', 'market_purchases_buyer_account_id_accounts_id_fkey', `FOREIGN KEY ("buyer_account_id") REFERENCES "accounts"("id")`],
  ['market_purchases', 'market_purchases_buyer_user_id_users_id_fkey', `FOREIGN KEY ("buyer_user_id") REFERENCES "users"("id")`],
  ['market_purchases', 'market_purchases_seller_account_id_accounts_id_fkey', `FOREIGN KEY ("seller_account_id") REFERENCES "accounts"("id")`],
  ['market_reports', 'market_reports_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['market_reports', 'market_reports_reporter_account_id_accounts_id_fkey', `FOREIGN KEY ("reporter_account_id") REFERENCES "accounts"("id")`],
  ['market_reports', 'market_reports_reporter_user_id_users_id_fkey', `FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id")`],
  ['market_reports', 'market_reports_handled_by_user_id_users_id_fkey', `FOREIGN KEY ("handled_by_user_id") REFERENCES "users"("id")`],
  ['market_reviews', 'market_reviews_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['market_reviews', 'market_reviews_purchase_id_market_purchases_id_fkey', `FOREIGN KEY ("purchase_id") REFERENCES "market_purchases"("id")`],
  ['market_reviews', 'market_reviews_author_account_id_accounts_id_fkey', `FOREIGN KEY ("author_account_id") REFERENCES "accounts"("id")`],
  ['market_reviews', 'market_reviews_author_user_id_users_id_fkey', `FOREIGN KEY ("author_user_id") REFERENCES "users"("id")`],
  ['market_trial_usage', 'market_trial_usage_account_id_accounts_id_fkey', `FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE`],
  ['market_trial_usage', 'market_trial_usage_listing_id_market_listings_id_fkey', `FOREIGN KEY ("listing_id") REFERENCES "market_listings"("id")`],
  ['script_stage_runs', 'script_stage_runs_vaFI3ZYvpcNA_fkey', `FOREIGN KEY ("shared_playbook_snapshot_id") REFERENCES "script_shared_playbook_snapshots"("id")`],
  ['membership_plans', 'membership_plans_credit_price_check', `CHECK ("credit_price" is null or "credit_price" > 0)`],
  ['script_stage_runs', 'script_stage_runs_one_snapshot_check', `CHECK ("playbook_snapshot_id" is null or "shared_playbook_snapshot_id" is null)`],
]
export async function upgradeCreativeMarket(client: Sql) {
  for (const statement of newTables) await client.unsafe(statement)
  for (const statement of newColumns) await client.unsafe(statement)
  await upgradeMarketListingArchive(client)
  // Market listings take frequent small counter updates: leave room for HOT updates.
  await client`ALTER TABLE market_listings SET (fillfactor = 90)`
  // Package prompts are the market's only large column; lz4 compresses and decompresses them faster.
  await client`ALTER TABLE market_contents ALTER COLUMN content SET COMPRESSION lz4`.catch(() => undefined)
  for (const statement of newTableIndexes) await client.unsafe(statement)
  for (const statement of existingTableIndexes) await client.unsafe(statement)

  // The script list index skips trial scripts: build the partial index beside the old one, then swap.
  const [listIndex] = await client<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE indexname = 'scripts_account_idx'`
  if (!listIndex?.indexdef.includes('market_trial_listing_id')) {
    await client`DROP INDEX CONCURRENTLY IF EXISTS scripts_account_market_idx`
    await client.unsafe(`CREATE INDEX CONCURRENTLY scripts_account_market_idx ON "scripts" ("account_id","deleted_at","updated_at","id") WHERE "market_trial_listing_id" is null`)
    await client`DROP INDEX CONCURRENTLY IF EXISTS scripts_account_idx`
    await client`ALTER INDEX scripts_account_market_idx RENAME TO scripts_account_idx`
  }

  // Added NOT VALID so existing rows are checked without holding a long lock, then validated.
  for (const [table, name, definition] of constraints) {
    await client.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}') THEN
        ALTER TABLE "${table}" ADD CONSTRAINT "${name}" ${definition} NOT VALID;
      END IF;
    END $$`)
    await client.unsafe(`ALTER TABLE "${table}" VALIDATE CONSTRAINT "${name}"`)
  }
}

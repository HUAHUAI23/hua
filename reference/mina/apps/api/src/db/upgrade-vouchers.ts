import type { Sql } from 'postgres'

/** Additive, repeatable schema upgrade for voucher batches and their redemption ledger. */
const statements = [
  `CREATE TABLE IF NOT EXISTS "voucher_batches" (
    "id" text PRIMARY KEY,
    "idempotency_key" text NOT NULL,
    "request_hash" text NOT NULL,
    "reward_type" text NOT NULL,
    "tier_id" text,
    "tier_name" text,
    "membership_days" integer,
    "credit_amount" numeric(16,6),
    "quantity" integer NOT NULL,
    "expires_at" timestamp with time zone,
    "note" text,
    "created_by_user_id" text NOT NULL,
    "sealed_codes" jsonb,
    "codes_recoverable_until" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "voucher_batches_quantity_check" CHECK ("quantity" between 1 and 500),
    CONSTRAINT "voucher_batches_reward_check" CHECK (("reward_type" = 'membership' and "tier_name" is not null and "membership_days" between 1 and 3650 and "credit_amount" is null) or ("reward_type" = 'credits' and "tier_id" is null and "membership_days" is null and "credit_amount" > 0))
  )`,
  `CREATE TABLE IF NOT EXISTS "voucher_codes" (
    "id" text PRIMARY KEY,
    "batch_id" text NOT NULL,
    "code_digest" text NOT NULL,
    "masked_code" text NOT NULL,
    "status" text DEFAULT 'available' NOT NULL,
    "redeemed_by_user_id" text,
    "account_id" text,
    "redeemed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "voucher_codes_redemption_state_check" CHECK (("status" = 'available' and "redeemed_at" is null) or ("status" = 'redeemed' and "redeemed_at" is not null) or "status" = 'revoked')
  )`,
  `CREATE TABLE IF NOT EXISTS "voucher_redemptions" (
    "id" text PRIMARY KEY,
    "voucher_code_id" text NOT NULL,
    "batch_id" text NOT NULL,
    "user_id" text NOT NULL,
    "account_id" text NOT NULL,
    "reward_type" text NOT NULL,
    "tier_id" text,
    "tier_name" text,
    "membership_days" integer,
    "credit_amount" numeric(16,6),
    "membership_period_id" text,
    "billing_transaction_id" text,
    "membership_expires_at" timestamp with time zone,
    "redeemed_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "voucher_redemptions_reward_check" CHECK (("reward_type" = 'membership' and "tier_name" is not null and "membership_days" > 0 and "credit_amount" is null) or ("reward_type" = 'credits' and "tier_id" is null and "membership_days" is null and "credit_amount" > 0))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "voucher_batches_idempotency_uidx" ON "voucher_batches" ("idempotency_key")`,
  `CREATE INDEX IF NOT EXISTS "voucher_batches_created_idx" ON "voucher_batches" ("created_at", "id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_batches_type_created_idx" ON "voucher_batches" ("reward_type", "created_at", "id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_batches_recovery_expiry_idx" ON "voucher_batches" ("codes_recoverable_until") WHERE "sealed_codes" is not null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "voucher_codes_digest_uidx" ON "voucher_codes" ("code_digest")`,
  `CREATE INDEX IF NOT EXISTS "voucher_codes_batch_status_idx" ON "voucher_codes" ("batch_id", "status", "id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_codes_account_redeemed_idx" ON "voucher_codes" ("account_id", "redeemed_at", "id")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "voucher_redemptions_code_uidx" ON "voucher_redemptions" ("voucher_code_id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_redemptions_account_created_idx" ON "voucher_redemptions" ("account_id", "redeemed_at", "id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_redemptions_created_idx" ON "voucher_redemptions" ("redeemed_at", "id")`,
  `CREATE INDEX IF NOT EXISTS "voucher_redemptions_batch_created_idx" ON "voucher_redemptions" ("batch_id", "redeemed_at", "id")`,
  `ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_tier_id_membership_tiers_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "membership_tiers"("id") ON DELETE SET NULL`,
  `ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "voucher_codes" ADD CONSTRAINT "voucher_codes_batch_id_voucher_batches_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "voucher_batches"("id") ON DELETE CASCADE`,
  `ALTER TABLE "voucher_codes" ADD CONSTRAINT "voucher_codes_redeemed_by_user_id_users_id_fkey" FOREIGN KEY ("redeemed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL`,
  `ALTER TABLE "voucher_codes" ADD CONSTRAINT "voucher_codes_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_voucher_code_id_voucher_codes_id_fkey" FOREIGN KEY ("voucher_code_id") REFERENCES "voucher_codes"("id")`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_batch_id_voucher_batches_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "voucher_batches"("id")`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_tier_id_membership_tiers_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "membership_tiers"("id") ON DELETE SET NULL`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_membership_period_id_membership_periods_id_fkey" FOREIGN KEY ("membership_period_id") REFERENCES "membership_periods"("id") ON DELETE SET NULL`,
  `ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_billing_transaction_id_billing_transactions_id_fkey" FOREIGN KEY ("billing_transaction_id") REFERENCES "billing_transactions"("id") ON DELETE SET NULL`,
] as const

export async function upgradeVouchers(client: Sql): Promise<void> {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    for (const statement of statements) {
      if (statement.startsWith('ALTER TABLE')) {
        const name = /ADD CONSTRAINT "([^"]+)"/.exec(statement)?.[1]
        const [present] = await tx`SELECT 1 FROM pg_constraint WHERE conname = ${name!} AND connamespace = current_schema()::regnamespace`
        if (!present) await tx.unsafe(statement)
      } else {
        await tx.unsafe(statement)
      }
    }
  })
}

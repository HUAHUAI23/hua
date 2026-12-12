import type { Sql } from 'postgres'

/** Additive, repeatable upgrade. Existing account and membership tables are not rewritten. */
const statements = [
  "CREATE TABLE \"membership_grant_batches\" (\n\t\"id\" text PRIMARY KEY,\n\t\"idempotency_key\" text NOT NULL,\n\t\"tier_id\" text,\n\t\"request_hash\" text NOT NULL,\n\t\"tier_name\" text NOT NULL,\n\t\"status\" text NOT NULL,\n\t\"total_rows\" integer NOT NULL,\n\t\"granted_rows\" integer DEFAULT 0 NOT NULL,\n\t\"problem_rows\" integer DEFAULT 0 NOT NULL,\n\t\"created_by_user_id\" text NOT NULL,\n\t\"created_at\" timestamp with time zone DEFAULT now() NOT NULL,\n\t\"completed_at\" timestamp with time zone,\n\tCONSTRAINT \"membership_grant_batches_counts_check\" CHECK (\"total_rows\" between 1 and 500 and \"granted_rows\" >= 0 and \"problem_rows\" >= 0 and \"granted_rows\" + \"problem_rows\" <= \"total_rows\")\n);\n",
  "CREATE TABLE \"membership_grant_batch_items\" (\n\t\"id\" text PRIMARY KEY,\n\t\"batch_id\" text NOT NULL,\n\t\"row_number\" integer NOT NULL,\n\t\"phone\" text NOT NULL,\n\t\"months\" integer NOT NULL,\n\t\"account_id\" text,\n\t\"status\" text NOT NULL,\n\t\"issue\" text,\n\t\"current_tier_name\" text,\n\t\"current_expires_at\" timestamp with time zone,\n\t\"granted_expires_at\" timestamp with time zone,\n\t\"period_id\" text,\n\t\"created_at\" timestamp with time zone DEFAULT now() NOT NULL,\n\tCONSTRAINT \"membership_grant_batch_items_input_check\" CHECK (\"row_number\" >= 2 and \"months\" between 1 and 120)\n);\n",
  "CREATE UNIQUE INDEX \"membership_grant_batches_idempotency_uidx\" ON \"membership_grant_batches\" (\"idempotency_key\");",
  "CREATE INDEX \"membership_grant_batches_created_idx\" ON \"membership_grant_batches\" (\"created_at\",\"id\");",
  "CREATE UNIQUE INDEX \"membership_grant_batch_items_row_uidx\" ON \"membership_grant_batch_items\" (\"batch_id\",\"row_number\");",
  "CREATE UNIQUE INDEX \"membership_grant_batch_items_account_uidx\" ON \"membership_grant_batch_items\" (\"batch_id\",\"account_id\") WHERE \"account_id\" is not null;",
  "ALTER TABLE \"membership_grant_batches\" ADD CONSTRAINT \"membership_grant_batches_tier_id_membership_tiers_id_fkey\" FOREIGN KEY (\"tier_id\") REFERENCES \"membership_tiers\"(\"id\") ON DELETE SET NULL;",
  "ALTER TABLE \"membership_grant_batches\" ADD CONSTRAINT \"membership_grant_batches_created_by_user_id_users_id_fkey\" FOREIGN KEY (\"created_by_user_id\") REFERENCES \"users\"(\"id\");",
  "ALTER TABLE \"membership_grant_batch_items\" ADD CONSTRAINT \"membership_grant_batch_items_RTobnDT6uSe3_fkey\" FOREIGN KEY (\"batch_id\") REFERENCES \"membership_grant_batches\"(\"id\") ON DELETE CASCADE;",
  "ALTER TABLE \"membership_grant_batch_items\" ADD CONSTRAINT \"membership_grant_batch_items_account_id_accounts_id_fkey\" FOREIGN KEY (\"account_id\") REFERENCES \"accounts\"(\"id\") ON DELETE SET NULL;",
  "ALTER TABLE \"membership_grant_batch_items\" ADD CONSTRAINT \"membership_grant_batch_items_YuY4zXuMAnvH_fkey\" FOREIGN KEY (\"period_id\") REFERENCES \"membership_periods\"(\"id\") ON DELETE SET NULL;"
]

export async function upgradeMembershipImports(client: Sql): Promise<void> {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    for (const statement of statements) {
      if (statement.startsWith('ALTER TABLE')) {
        const name = /ADD CONSTRAINT \"([^\"]+)\"/.exec(statement)?.[1]
        const [present] = await tx`SELECT 1 FROM pg_constraint WHERE conname = ${name!} AND connamespace = current_schema()::regnamespace`
        if (!present) await tx.unsafe(statement)
      } else await tx.unsafe(statement.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ').replace('CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ').replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS '))
    }
  })
}

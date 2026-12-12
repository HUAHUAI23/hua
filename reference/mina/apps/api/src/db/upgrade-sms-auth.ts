import type { Sql } from 'postgres'

/** Additive, idempotent upgrade for an existing deployment; does not invent phone identities. */
export async function upgradeSmsAuth(client: Sql) {
  await client.begin(async (tx) => {
    await tx`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uidx ON users (phone)`
    await tx.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_phone_format_check') THEN
        ALTER TABLE users ADD CONSTRAINT users_phone_format_check CHECK (phone IS NULL OR phone ~ '^\\+861[3-9][0-9]{9}$');
      END IF;
    END $$;`)
    await tx`CREATE TABLE IF NOT EXISTS auth_rate_limits (
      key text PRIMARY KEY, count integer NOT NULL, expires_at timestamptz NOT NULL
    )`
    await tx`CREATE INDEX IF NOT EXISTS auth_rate_limits_expiry_idx ON auth_rate_limits (expires_at)`
    await tx`CREATE TABLE IF NOT EXISTS sms_challenges (
      key text PRIMARY KEY, id text NOT NULL, code_hash text NOT NULL,
      attempts_remaining integer NOT NULL, active boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL
    )`
    await tx`CREATE INDEX IF NOT EXISTS sms_challenges_expiry_idx ON sms_challenges (expires_at)`
  })
}

import type { Sql } from 'postgres'

/** Additive. Historical connection defaults stay untouched and are never promoted arbitrarily. */
export async function upgradeModelPreferences(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`CREATE TABLE IF NOT EXISTS language_model_preferences (
      id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      scope_type text NOT NULL, scope_id text NOT NULL,
      assistant_model text, script_model text, fast_model text, review_model text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS language_model_preferences_scope_uidx
      ON language_model_preferences (account_id, scope_type, scope_id)`
    // The reference-video role (docs/design/agent-plaza/11), also added by upgrade-reference-video.
    await tx`ALTER TABLE language_model_preferences ADD COLUMN IF NOT EXISTS video_model text`
    // The speech role (docs/design/agent-plaza/19), also added by upgrade-reference-remake.
    await tx`ALTER TABLE language_model_preferences ADD COLUMN IF NOT EXISTS audio_model text`
  })
}

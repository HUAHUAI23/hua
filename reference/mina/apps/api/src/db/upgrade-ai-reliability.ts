import type { Sql } from 'postgres'

/** Additive and repeatable. No prior draft, call, or usage data is changed. */
export async function upgradeAiReliability(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE agent_llm_calls ADD COLUMN IF NOT EXISTS diagnostics jsonb`
    await tx`ALTER TABLE script_llm_calls ADD COLUMN IF NOT EXISTS diagnostics jsonb`
    await tx`ALTER TABLE chat_assistant_runs ADD COLUMN IF NOT EXISTS generated_response jsonb`
    await tx`CREATE TABLE IF NOT EXISTS model_provider_leases (
      id text PRIMARY KEY, channel_key text NOT NULL, state text NOT NULL,
      expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`
    await tx`CREATE INDEX IF NOT EXISTS model_provider_leases_channel_idx ON model_provider_leases (channel_key, state, created_at)`
    await tx`CREATE INDEX IF NOT EXISTS model_provider_leases_expiry_idx ON model_provider_leases (expires_at)`
  })
}

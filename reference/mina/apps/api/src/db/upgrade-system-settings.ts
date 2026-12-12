import type { SystemModelOption } from '@mina/contracts/modules/admin'
import type { Sql } from 'postgres'
import { systemModelSeeds } from './system-model-seeds'
/** Additive and repeatable. No environment secrets are copied during migration. */
export async function upgradeSystemSettings(client: Sql, initialModels: SystemModelOption[] = []) {
  await client`CREATE TABLE IF NOT EXISTS system_settings (
    key text PRIMARY KEY, config jsonb, secret jsonb, revision integer NOT NULL,
    updated_by_user_id text REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
  )`
  await client`CREATE TABLE IF NOT EXISTS system_model_options (
    provider text NOT NULL, capability text NOT NULL, model_id text NOT NULL,
    label text NOT NULL, origin text NOT NULL,
    created_by_user_id text REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, capability, model_id),
    CHECK (provider IN ('google', 'volcengine', 'openai', 'llm')),
    CHECK (capability IN ('image', 'video', 'llm')),
    CHECK ((provider = 'llm') = (capability = 'llm')),
    CHECK (provider <> 'openai' OR capability = 'image'),
    CHECK (origin IN ('builtin', 'custom'))
  )`
  // Tables created before a provider was added still carry the narrower check; widen it in place.
  await client`ALTER TABLE system_model_options DROP CONSTRAINT IF EXISTS system_model_options_provider_check`
  await client`ALTER TABLE system_model_options ADD CONSTRAINT system_model_options_provider_check
    CHECK (provider IN ('google', 'volcengine', 'openai', 'llm'))`
  // `db:push` does not notice a changed CHECK body under an unchanged name, so a database created
  // before OpenAI image credentials keeps rejecting them. One statement, so the table is never
  // left without the check; the definition must match `ai_provider_credentials` in schema.ts.
  const [credentials] = await client`SELECT to_regclass('ai_provider_credentials') IS NOT NULL AS present`
  if (credentials?.present) {
    await client`ALTER TABLE ai_provider_credentials
      DROP CONSTRAINT IF EXISTS ai_provider_credentials_pair_check,
      ADD CONSTRAINT ai_provider_credentials_pair_check CHECK (
        (capability IN ('image', 'video') AND provider IN ('google', 'volcengine'))
        OR (capability = 'image' AND provider = 'openai')
        OR (capability = 'llm' AND provider = 'openai_compatible'))`
  }
  for (const item of [...systemModelSeeds, ...initialModels]) {
    await client`INSERT INTO system_model_options (provider, capability, model_id, label, origin)
      VALUES (${item.provider}, ${item.capability}, ${item.modelId}, ${item.label}, ${item.origin})
      ON CONFLICT (provider, capability, model_id) DO NOTHING`
  }
}

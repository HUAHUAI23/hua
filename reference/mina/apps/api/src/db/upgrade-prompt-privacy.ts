import type { Sql } from 'postgres'

/** Incremental upgrade; also safe after db:push and safe to repeat. No content is deleted. */
export async function upgradePromptPrivacy(client: Sql) {
  await client.begin(async tx => {
    await tx`ALTER TABLE agent_prompt_packages ADD COLUMN IF NOT EXISTS is_system boolean`
    await tx`ALTER TABLE script_playbooks ADD COLUMN IF NOT EXISTS is_system boolean`
    await tx`ALTER TABLE agent_llm_calls ADD COLUMN IF NOT EXISTS prompt_source text NOT NULL DEFAULT 'system'`
    await tx`ALTER TABLE script_step_runs ADD COLUMN IF NOT EXISTS prompt_source text NOT NULL DEFAULT 'system'`
    await tx`UPDATE agent_prompt_packages SET is_system = (
      id LIKE 'prompt_package_seed_%' OR (name = 'Default prompt package' AND description = 'Current canvas agent prompt configuration.')
    ) WHERE is_system IS NULL`
    await tx`UPDATE script_playbooks SET is_system = (name = 'Mina Method') WHERE is_system IS NULL`
  })
}

import type { Sql } from 'postgres'

/**
 * Design 34 P0.1. Additive and repeatable: a chain run called by the agent keeps the session's
 * context (the person's words, the brief) it was asked with, so a retry is asked with the same.
 * Earlier runs have none and are read as before.
 */
export async function upgradeChainCallerContext(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE chat_assistant_runs ADD COLUMN IF NOT EXISTS caller_context jsonb`
  })
}

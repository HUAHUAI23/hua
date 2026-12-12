import type { Sql } from 'postgres'

/**
 * Additive and repeatable (docs/design/agent-plaza/36): existing layers get no value, so every
 * project and canvas follows the level above, which with nothing set anywhere is "on".
 */
export async function upgradeShotContinuity(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE generation_profiles ADD COLUMN IF NOT EXISTS shot_continuity boolean`
  })
}

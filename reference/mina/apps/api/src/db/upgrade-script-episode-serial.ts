import type { Sql } from 'postgres'

/**
 * Episodes written one at a time and auto-write (docs/design/script-episode-serial).
 * Additive and repeatable: two nullable columns, nothing rewritten. Batches already
 * open keep their range and narrow on their own when they next start.
 */
export async function upgradeScriptEpisodeSerial(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`SET LOCAL statement_timeout = '30s'`
    await tx`ALTER TABLE script_stage_runs ADD COLUMN IF NOT EXISTS auto_write jsonb`
    await tx`ALTER TABLE script_documents ADD COLUMN IF NOT EXISTS auto_adopted_version integer`
  })
}

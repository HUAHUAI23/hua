import type { Sql } from 'postgres'

/** Additive and repeatable; existing episodes and their canvases are untouched. */
export async function upgradeScriptSplitPlans(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE script_batches ADD COLUMN IF NOT EXISTS import_snapshot jsonb`
  })
}

import type { Sql } from 'postgres'

/** Additive and repeatable; runs created before it have no digest and never read as stale. */
export async function upgradeNodeInputDigest(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE workflow_run_node_states ADD COLUMN IF NOT EXISTS input_digest text`
  })
}

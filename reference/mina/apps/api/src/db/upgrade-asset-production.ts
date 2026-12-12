import type { Sql } from 'postgres'

/** Nullable additions preserve unknown metadata and every existing default/image/node. */
export async function upgradeAssetProduction(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE story_asset_variants ADD COLUMN IF NOT EXISTS production_context jsonb`
    await tx`ALTER TABLE episode_assets ADD COLUMN IF NOT EXISTS usages jsonb`
  })
}

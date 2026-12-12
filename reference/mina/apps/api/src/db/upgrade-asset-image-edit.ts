/**
 * Structure-only upgrade for editing asset images from pictures (docs/design/agent-plaza/12).
 * Repeatable; the added column has a constant default, so adding it rewrites no row. Safe before
 * the new code is deployed: the running code never names the column and inserts get `false`.
 * The table lock it needs is waited for briefly and tried again (see {@link runDdl}).
 */
import type { Sql } from 'postgres'

import { runDdl } from './ddl-lock'

export const upgradeAssetImageEdit = async (client: Sql, options: { lockTimeout?: string; pauseMs?: number } = {}): Promise<void> => {
  const [jobs] = await client`SELECT to_regclass('story_asset_image_sync_jobs') IS NOT NULL AS present`
  if (!jobs?.present) return
  await runDdl(client, 'ALTER TABLE "story_asset_image_sync_jobs" ADD COLUMN IF NOT EXISTS "replace_primary" boolean DEFAULT false NOT NULL', options)
}

/** 注册模块迁移和 Host 服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { installBindings } from './bindings.ts'
import { STORY_ASSET_MIGRATIONS } from './migrations.ts'
import type { AssetId, StoryAssetsChange } from './contract.ts'
import { StoryAssetsController } from './controller.ts'
import { storyAssetProjectScope } from './scope.ts'
import { createStoryAssets } from './store.ts'

/** Host migration plugin name. */
export const name = 'hua-story-assets'

/** The schema owns only story asset tables. */
export const inject = ['huaDb', 'mediaStore', 'mediaDerive']

/**
 * Registers migrations and atomic outbox writes for the lifetime of this plugin.
 * @param ctx - Host context with the local database.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('story_assets', STORY_ASSET_MIGRATIONS), 'story asset migrations')
  for (const entityType of ['story_asset', 'story_asset_variant', 'story_asset_image']) {
    const table = `${entityType}s`
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('story_asset_image', 'backup'), 'story asset image references')
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('story_asset_video', 'backup'), 'story asset video references')
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('story_asset_voice', 'backup'), 'story asset voice references')
  ctx.inject(['canvas'], scope => {
    for (const kind of ['story_asset_image', 'story_asset_voice', 'story_asset_video'] as const) {
      scope.effect(() => scope.mediaStore.registerOwnerScope(kind, storyAssetProjectScope(scope.huaDb, scope.canvas, kind)), `${kind} project scope`)
    }
  })
  function publish(change: StoryAssetsChange): void {
    try {
      ctx.emit('hua/story-assets/changed', change)
    } catch (error) {
      // A failed subscriber cannot roll back the committed change.
      ctx.logger.error(error)
    }
  }
  const assets = createStoryAssets(ctx.huaDb, ctx.mediaStore, publish, scope => ctx.get('styleProfiles')?.read(scope)?.image)
  ctx.on('hua/style-profiles/image-changed', scope => {
    const affected = ctx.huaDb.read(db => db.all(`SELECT DISTINCT asset_id FROM story_asset_images
      WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL AND style_revision IS NOT NULL`, [scope.kind, scope.id]))
    for (const row of affected) publish({ kind: 'upsert', scope, assetId: row.asset_id as AssetId })
  })
  ctx.provide('storyAssets', assets)
  new StoryAssetsController(ctx, assets)
  ctx.inject(['canvas', 'genTasks', 'styleProfiles', 'storyAssets', 'huaDb'], installBindings)
}

/** Project resolution for story asset media owners. */
import { scopeProject, type CanvasService } from '@hua/canvas'
import type { HuaDb } from '@hua/db'
import type { MediaOwnerScope } from '@hua/media-store'

const tables = { story_asset_image: 'story_asset_images', story_asset_voice: 'story_assets', story_asset_video: 'story_assets' } as const

/** Media owner kinds registered by story assets. */
export type StoryAssetOwnerKind = keyof typeof tables

/**
 * Resolves story asset media owners through the owning row scope.
 * @param database - Host database holding story asset tables.
 * @param canvas - Canvas service that maps canvas scopes to projects.
 * @param kind - Image owners use image IDs; voice and video owners use asset IDs.
 * @returns MED owner scope; deleted or unknown rows and unscoped canvases grant no project.
 */
export function storyAssetProjectScope(database: HuaDb, canvas: Pick<CanvasService, 'get'>, kind: StoryAssetOwnerKind): MediaOwnerScope {
  return id => {
    const row = database.read(db => db.get(`SELECT scope_kind, scope_id FROM ${tables[kind]} WHERE id=? AND deleted_at IS NULL`, [id]))
    // The schema CHECK limits scope_kind to these values.
    return row && scopeProject(canvas, row.scope_kind === 'canvas' ? 'canvas' : 'project', String(row.scope_id))
  }
}

/** Project resolution for reference video media owners. */
import { scopeProject, type CanvasService } from '@hua/canvas'
import type { HuaDb } from '@hua/db'
import type { MediaOwnerScope } from '@hua/media-store'

/**
 * Resolves `reference_video` media owners through the binding scope.
 * @param database - Host database holding `reference_videos`.
 * @param canvas - Canvas service that maps canvas scopes to projects.
 * @returns MED owner scope; unbound references and unscoped canvases grant no project.
 */
export function referenceProjectScope(database: HuaDb, canvas: Pick<CanvasService, 'get'>): MediaOwnerScope {
  return id => {
    const row = database.read(db => db.get('SELECT scope_kind, scope_id FROM reference_videos WHERE id=? AND deleted_at IS NULL', [id]))
    // The schema CHECK limits scope_kind to these values.
    return row && scopeProject(canvas, row.scope_kind === 'canvas' ? 'canvas' : 'project', String(row.scope_id))
  }
}

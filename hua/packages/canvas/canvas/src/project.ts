/** Canvas-to-project lookup shared by domains whose entities are scoped to a project or a canvas. */
import { CanvasIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { CanvasId, ProjectId } from '@hua/ids'
import { CanvasError } from './error.ts'
import type { CanvasService } from './index.ts'

/**
 * Reads the project of a live canvas.
 * @param canvas - Host canvas service.
 * @param id - Canvas to look up.
 * @returns The canvas project, or undefined when the canvas is deleted, missing or has no project.
 */
export function canvasProject(canvas: Pick<CanvasService, 'get'>, id: CanvasId): ProjectId | undefined {
  try {
    return canvas.get(id).projectId
  } catch (error) {
    if (error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND') return undefined
    throw error
  }
}

/**
 * Resolves a stored `(scope_kind, scope_id)` pair to its project.
 * @param canvas - Host canvas service used for canvas scopes.
 * @param kind - Stored scope kind.
 * @param id - Stored UUIDv7 scope ID.
 * @returns The project, or undefined when a canvas scope has no live project.
 */
export function scopeProject(canvas: Pick<CanvasService, 'get'>, kind: 'project' | 'canvas', id: string): ProjectId | undefined {
  return kind === 'project' ? ProjectIdSchema.parse(id) : canvasProject(canvas, CanvasIdSchema.parse(id))
}

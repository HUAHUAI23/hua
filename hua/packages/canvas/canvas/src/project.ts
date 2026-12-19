/** Canvas-to-project lookup shared by domains whose entities are scoped to a canvas. */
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

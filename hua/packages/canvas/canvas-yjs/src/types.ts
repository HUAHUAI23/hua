/** Client-safe request and result values for the Canvas Remote namespace. */
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId } from '@hua/ids'

/** Input for creating a canvas from Home. */
export interface CanvasCreateRequest {
  readonly title: string
}

/** Canvas metadata returned from the Home canvas list. */
export interface CanvasListValue {
  readonly views: readonly CanvasView[]
  readonly items: readonly CanvasMeta[]
}

/** Window layout saved separately from canvas content and undo history. */
export interface CanvasView {
  readonly canvasId: CanvasId
  readonly width: number
  readonly mode: 'docked' | 'floating' | 'conversation' | 'canvas' | 'collapsed'
}

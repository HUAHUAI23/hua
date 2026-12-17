/** Client-safe request and result values for the Canvas Remote namespace. */
import type { CanvasMeta, CanvasOrigin } from '@hua/canvas/types'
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

/** M0 mutations omit caller identity and preserve stored node sizes. */
export type CanvasEdit =
  | { readonly op: 'add'; readonly title: string; readonly text: string }
  | { readonly op: 'undo_add_image'; readonly seq: number }
  | { readonly op: 'add_image'; readonly title: string; readonly model?: string; readonly x: number; readonly y: number }
  | { readonly op: 'move'; readonly positions: readonly { readonly id: string; readonly x: number; readonly y: number }[] }

/** A Host-confirmed delta for the renderer mirror. */
export interface CanvasDelta { readonly seq: number; readonly update: Uint8Array; readonly origin?: CanvasOrigin }
/** A persisted transaction encoded for the JSON stream. */
export interface CanvasFrame { readonly seq: number; readonly update: string; readonly origin?: CanvasOrigin }
/** Highest contiguous transaction applied by this receiver. */
export interface CanvasAck { readonly appliedSeq: number }

/** Canvas addressed by a renderer gesture or subscription. */
export interface CanvasTarget { readonly canvasId: CanvasId }

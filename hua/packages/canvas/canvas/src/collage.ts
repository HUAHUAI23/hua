/** Canvas collage requests and metadata-only preview results shared with the client. */
import type { CanvasNode } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'

export const COLLAGE_LAYOUTS = ['horizontal', 'vertical', 'grid'] as const

/**
 * @param data - Selected image node.
 * @returns The list and caption text without a trailing image extension.
 */
export function collageImageName(data: CanvasNode['data']): string {
  const name = data.nodeType === 'local_upload' ? data.media?.name?.trim() || data.title : data.title
  return name.replace(/\.(?:png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff?|svg)$/iu, '') || name
}

export interface CollageSettings {
  readonly layout: typeof COLLAGE_LAYOUTS[number]
  readonly gap: number
  readonly background: string
  readonly showNames: boolean
}

export interface CanvasCollageInput extends CollageSettings {
  readonly canvasId: CanvasId
  readonly nodeIds: readonly NodeId[]
  /** Captured active versions guard against changes while an editor is open. */
  readonly sourceMediaIds?: readonly MediaObjectId[]
  readonly preview?: boolean
}

export interface CollageTile {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly caption: string
}

export type CanvasCollageResult =
  | { status: 'count'; maxImages: number }
  | { status: 'size'; width: number; height: number; maxEdge: number; maxPixels: number }
  | { status: 'preview'; plan: { width: number; height: number; tiles: CollageTile[]; captionHeight: number } }
  | { status: 'created'; seq: number; nodeId: NodeId; mediaId: MediaObjectId; width: number; height: number }

/** Client-safe request and result values for the Canvas Remote namespace. */
import type { CanvasDraft, CanvasGenerationChoice, CanvasIncomingEdge, CanvasMeta, CanvasOrigin } from '@hua/canvas/types'
import type { CanvasNode, LocalUploadMedia } from '@hua/contracts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasId, MediaObjectId, ProjectId } from '@hua/ids'

const media = { w: 390, h: 292 }

/** Default sizes shared by Host placement and client projection. */
export const canvasNodeSizes = {
  text: { w: 224, h: 160 },
  image_generation: media,
  video_generation: media,
  local_upload: media,
  document_ref: { w: 420, h: 180 },
  node_group: { w: 560, h: 340 },
} as const

/** Input for creating a canvas from Home. */
export interface CanvasCreateRequest {
  readonly sessionId?: SessionId
  readonly title: string
}

/** Bounded preview for a visible Home card. */
export interface CanvasPreview {
  readonly count: number
  /** Up to three image or video IDs, newest first, for thumbnail fallback. */
  readonly covers: readonly MediaObjectId[]
}

/** Canvas metadata returned from the Home canvas list. */
export interface CanvasListValue {
  readonly workspaces?: readonly { readonly projectId: ProjectId; readonly title: string; readonly registered: boolean }[]
  readonly currentProjectId?: ProjectId
  /** Desktop profile used to identify generated workspace files. */
  readonly desktopProfileDir?: string
  readonly views: readonly CanvasView[]
  readonly items: readonly (CanvasMeta & { readonly draft?: CanvasDraft })[]
}

/** Window layout saved separately from canvas content and undo history. */
export interface CanvasView {
  readonly canvasId: CanvasId
  readonly width: number
  readonly mode: 'docked' | 'floating' | 'conversation' | 'canvas' | 'collapsed'
}

/** A standalone node a person can create from the canvas add menu. */
export type CanvasAddLeaf =
  | {
    readonly nodeType: 'image_generation' | 'video_generation'
    readonly title: string
    readonly model?: string
    readonly prompt?: string
    readonly params?: Readonly<Record<string, string | number | boolean>>
  }
  | { readonly nodeType: 'text'; readonly title: string }
  | { readonly nodeType: 'local_upload'; readonly title: string; readonly media?: LocalUploadMedia }

/** Groups start empty and use their own frame until populated. */
export type CanvasAddNode = CanvasAddLeaf | { readonly nodeType: 'node_group'; readonly title: string }

/** Visible rectangle in absolute canvas coordinates. */
export interface CanvasViewport { x: number; y: number; width: number; height: number }

/** Person gestures omit caller identity. */
export type CanvasEdit =
  | { readonly op: 'set_real_person_mode'; readonly enabled: boolean }
  | { readonly op: 'set_generation_default'; readonly kind: 'image' | 'video'; readonly choice: CanvasGenerationChoice | null }
  | { readonly op: 'add'; readonly title: string; readonly text: string }
  | { readonly op: 'undo_add_image'; readonly seq: number }
  | { readonly op: 'add_image'; readonly title: string; readonly model?: string; readonly x: number; readonly y: number }
  | { readonly op: 'copy_nodes'; readonly nodeIds: readonly string[] }
  | { readonly op: 'duplicate_nodes'; readonly nodeIds: readonly string[]; readonly viewport?: CanvasViewport; readonly groupBounds?: readonly CanvasViewport[] }
  | { readonly op: 'paste_nodes'; readonly viewport?: CanvasViewport; readonly groupBounds?: readonly CanvasViewport[] }
  | { readonly op: 'rename_group'; readonly nodeId: string; readonly expectedTitle: string; readonly title: string }
  | { readonly op: 'attach_to_group'; readonly groupId: string; readonly nodeIds: readonly string[]; readonly position?: { x: number; y: number } }
  | { readonly op: 'resize_group'; readonly groupId: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly op: 'detach'; readonly nodeId: string }
  | { readonly op: 'remove_nodes'; readonly nodeIds: readonly string[] }
  | { readonly op: 'add_node'; readonly node: CanvasAddNode; readonly incoming?: CanvasIncomingEdge; readonly x: number; readonly y: number }
  | { readonly op: 'move'; readonly positions: readonly { readonly id: string; readonly x: number; readonly y: number }[] }

/** A Host-confirmed delta for the renderer mirror. */
export interface CanvasDelta { readonly seq: number; readonly update: Uint8Array; readonly origin?: CanvasOrigin }
/** A persisted transaction encoded for the JSON stream. */
export interface CanvasFrame { readonly seq: number; readonly update: string; readonly origin?: CanvasOrigin }
/** Highest contiguous transaction applied by this receiver. */
export interface CanvasAck { readonly appliedSeq: number }

/** Canvas addressed by a renderer gesture or subscription. */
export interface CanvasTarget { readonly canvasId: CanvasId }

export { placeNode } from './placement.ts'

function parseRatio(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string') return
  const match = pattern.exec(value.trim())
  if (!match) return
  const ratio = Number(match[1]) / Number(match[2])
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined
}

const aspectPattern = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/
const sizePattern = /^(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)$/

/**
 * @param data - New or persisted node, including media dimensions and generation parameters.
 * @param fallback - Registered size when no aspect ratio is available.
 * @returns Dimensions in flow coordinates before a manual resize.
 */
export function nodeSize(data: CanvasNode['data'] | CanvasAddNode | Pick<Extract<CanvasNode['data'], { nodeType: 'local_upload' }>, 'nodeType' | 'media'>, fallback: { w: number; h: number } = canvasNodeSizes[data.nodeType]) {
  let ratio: number | undefined
  if (data.nodeType === 'local_upload') {
    if (data.media?.kind === 'audio') return { w: 340, h: 112 }
    const { width, height } = data.media ?? {}
    if (width && height) ratio = Math.min(3.25, Math.max(0.5, width / height))
  } else if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
    const params = data.params ?? {}
    ratio = parseRatio(params.aspectRatio, aspectPattern) ?? parseRatio(params.ratio, aspectPattern)
      ?? parseRatio(params.size, sizePattern) ?? parseRatio(params.imageSize, sizePattern)
      ?? parseRatio(params.resolution, sizePattern)
  }
  if (!ratio) return fallback
  const h = Math.round(fallback.w / ratio)
  return Number.isSafeInteger(h) && h > 0 ? { w: fallback.w, h } : fallback
}

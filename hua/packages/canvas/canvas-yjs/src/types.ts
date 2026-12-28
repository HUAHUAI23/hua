/** Client-safe request and result values for the Canvas Remote namespace. */
import type { CanvasIncomingEdge, CanvasMeta, CanvasOrigin } from '@hua/canvas/types'
import type { LocalUploadMedia } from '@hua/contracts'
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
  flow_group: { w: 560, h: 340 },
  node_group: { w: 520, h: 300 },
} as const

/** Input for creating a canvas from Home. */
export interface CanvasCreateRequest {
  readonly sessionId?: SessionId
  readonly title: string
}

/** Bounded preview for a visible Home card. */
export interface CanvasPreview {
  readonly count: number
  readonly images: readonly MediaObjectId[]
  readonly positions: readonly { readonly x: number; readonly y: number }[]
}

/** Canvas metadata returned from the Home canvas list. */
export interface CanvasListValue {
  readonly workspaces?: readonly { readonly projectId: ProjectId; readonly title: string; readonly registered: boolean }[]
  readonly currentProjectId?: ProjectId
  /** Desktop profile used to identify generated workspace files. */
  readonly desktopProfileDir?: string
  readonly views: readonly CanvasView[]
  readonly items: readonly CanvasMeta[]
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

/** A node or group created from the canvas add menu. A group always starts with one `member`, because ordinary groups cannot be empty. */
export type CanvasAddNode = CanvasAddLeaf | { readonly nodeType: 'node_group' | 'flow_group'; readonly member: CanvasAddLeaf }

/** M0 mutations omit caller identity and preserve stored node sizes. */
export type CanvasEdit =
  | { readonly op: 'add'; readonly title: string; readonly text: string; readonly sectionId?: string }
  | { readonly op: 'undo_add_image'; readonly seq: number }
  | { readonly op: 'add_image'; readonly title: string; readonly model?: string; readonly x: number; readonly y: number; readonly sectionId?: string }
  | { readonly op: 'copy_nodes'; readonly nodeIds: readonly string[] }
  | { readonly op: 'duplicate_nodes'; readonly nodeIds: readonly string[]; readonly sectionId?: string }
  | { readonly op: 'paste_nodes'; readonly sectionId?: string }
  | { readonly op: 'detach'; readonly nodeId: string }
  /** 找到或创建分集分区，返回分区节点 ID。标题只在新建时使用。 */
  | { readonly op: 'ensure_section'; readonly kind: 'episode_assets' | 'episode_shots'; readonly scriptId: string; readonly episode: number; readonly title: string }
  | { readonly op: 'remove_nodes'; readonly nodeIds: readonly string[] }
  | { readonly op: 'add_node'; readonly node: CanvasAddNode; readonly incoming?: CanvasIncomingEdge; readonly x: number; readonly y: number; readonly sectionId?: string }
  | { readonly op: 'move'; readonly positions: readonly { readonly id: string; readonly x: number; readonly y: number }[] }

/** A Host-confirmed delta for the renderer mirror. */
export interface CanvasDelta { readonly seq: number; readonly update: Uint8Array; readonly origin?: CanvasOrigin }
/** A persisted transaction encoded for the JSON stream. */
export interface CanvasFrame { readonly seq: number; readonly update: string; readonly origin?: CanvasOrigin }
/** Highest contiguous transaction applied by this receiver. */
export interface CanvasAck { readonly appliedSeq: number }

/** Canvas addressed by a renderer gesture or subscription. */
export interface CanvasTarget { readonly canvasId: CanvasId }

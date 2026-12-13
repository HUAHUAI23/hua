/**
 * Host Canvas Service Definition, operation contracts and stable errors.
 *
 * @module @hua/canvas
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { CanvasId, EdgeId, NodeId, ProjectId } from '@hua/ids'
import type {
  CanvasEdge,
  CanvasNode,
  EdgeInit,
  NodeFrame,
  NodeInit,
  NodePatch,
} from '@hua/contracts'

/** Stable failures returned by the Host Canvas Service. */
export const HUA_CANVAS_ERROR_CODES = [
  'HUA_CANVAS_NOT_FOUND',
  'HUA_CANVAS_OP_INVALID',
  'HUA_CANVAS_GRAPH_INVALID',
  'HUA_CANVAS_STORAGE_FAILED',
  'HUA_CANVAS_TEXT_CONFLICT',
  'HUA_CANVAS_SYNC_INVALID',
] as const

/** Stable Canvas Service failure code. */
export type CanvasErrorCode = typeof HUA_CANVAS_ERROR_CODES[number]

/** A Canvas Service failure safe to return over the Client Remote. */
export class CanvasError extends HarnessError {
  override readonly code: CanvasErrorCode

  constructor(message: string, code: CanvasErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CanvasError'
    this.code = code
  }
}

/** Origin assigned by the authenticated Host caller. */
export type CanvasOrigin =
  | { readonly author: 'person'; readonly clientId: string }
  | { readonly author: 'agent'; readonly sessionId: string; readonly callId: string }
  | { readonly author: 'plan'; readonly planRunId: string }

/** A UTF-16 half-open text replacement based on a confirmed canvas sequence. */
export interface ReplaceTextRange {
  readonly nodeId: NodeId
  readonly field: 'prompt' | 'text'
  readonly baseSeq: number
  readonly from: number
  readonly to: number
  readonly insert: string
}

/** One validated Canvas Service operation. */
export type CanvasOp =
  | { readonly op: 'add_node'; readonly node: NodeInit; readonly frame?: NodeFrame; readonly tempId?: string }
  | { readonly op: 'update_node'; readonly nodeId: NodeId; readonly patch: NodePatch }
  | { readonly op: 'remove_node'; readonly nodeId: NodeId }
  | { readonly op: 'connect'; readonly edge: EdgeInit }
  | { readonly op: 'disconnect'; readonly edgeId: EdgeId }
  | { readonly op: 'move'; readonly frames: Readonly<Record<string, NodeFrame>> }
  | { readonly op: 'replace_text_range'; readonly range: ReplaceTextRange }

/** Data returned from read and the Y.Doc snapshot codec. */
export interface CanvasSnapshot {
  readonly id: CanvasId
  readonly seq: number
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
}

/** Persisted canvas metadata. */
export interface CanvasMeta {
  readonly id: CanvasId
  readonly title: string
  readonly projectId?: ProjectId
  readonly sessionId?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Filters accepted by the canvas list operation. */
export interface CanvasFilter {
  readonly projectId?: ProjectId
}

/** Successful atomic application of a batch of Canvas Operations. */
export interface ApplyResult {
  readonly seq: number
  readonly nodeIds: Readonly<Record<string, NodeId>>
  readonly edgeIds: readonly EdgeId[]
}

/** A compact change record reconstructed from one persisted update. */
export interface CanvasChange {
  readonly seq: number
  readonly origin: CanvasOrigin
  readonly kind: 'node_added' | 'node_removed' | 'field_changed' | 'edge_changed' | 'output_selected'
  readonly nodeId?: NodeId
  readonly field?: string
}

/** Options for filtering a canvas change summary. */
export interface ChangeOptions {
  readonly excludeOrigin?: CanvasOrigin['author']
}

/** Host-owned Canvas Service used by Client remotes and in-process callers. */
export interface CanvasService {
  /**
   * Creates an empty persisted canvas.
   * @param input - canvas title and optional project identity.
   * @returns the persisted metadata for the new canvas.
   */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta
  /**
   * Lists non-deleted canvases.
   * @param filter - optional project filter.
   * @returns matching canvas metadata.
   */
  list(filter?: CanvasFilter): readonly CanvasMeta[]
  /**
   * Reads a validated snapshot of one canvas.
   * @param id - canvas identity.
   * @returns the current node and edge values with their persisted sequence.
   */
  read(id: CanvasId): CanvasSnapshot
  /**
   * Validates and applies an atomic operation batch.
   * @param id - canvas identity.
   * @param ops - operations applied together.
   * @param origin - source assigned by the trusted Host caller.
   * @returns the committed sequence and IDs assigned to new entities.
   */
  apply(id: CanvasId, ops: readonly CanvasOp[], origin: CanvasOrigin): ApplyResult
  /**
   * Undoes the last operation for the supplied Host-selected origin.
   * @param id - canvas identity.
   * @param origin - source selected by the Host.
   */
  undo(id: CanvasId, origin: CanvasOrigin): void
  /**
   * Reapplies the last operation for the supplied Host-selected origin.
   * @param id - canvas identity.
   * @param origin - source selected by the Host.
   */
  redo(id: CanvasId, origin: CanvasOrigin): void
  /**
   * Returns the state fingerprint for a canvas.
   * @param id - canvas identity.
   * @returns a stable digest of the persisted Y.Doc state.
   */
  fingerprint(id: CanvasId): string
  /**
   * Describes changes after a sequence number.
   * @param id - canvas identity.
   * @param sinceSeq - last sequence already observed by the caller.
   * @param options - optional origin filter.
   * @returns changes newer than the supplied sequence.
   */
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): readonly CanvasChange[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host-authoritative canvas data and operations. */
    canvas: CanvasService
  }
}

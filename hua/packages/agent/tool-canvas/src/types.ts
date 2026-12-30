import { CanvasIdSchema, MediaObjectIdSchema, NodeIdSchema, NodeTypeSchema } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { NodeType } from '@hua/contracts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** One node created by a recorded canvas tool call. */
export interface AddedCanvasNode {
  readonly id: NodeId
  readonly type: NodeType
  readonly title: string
  readonly summary: string
}

/** Persisted data used to reconstruct a canvas-add result card. */
export interface CanvasNodesAddedPresentation {
  readonly schema: 'hua.canvas.nodes-added.v1'
  readonly version: 1
  readonly canvasId: CanvasId
  readonly seq: number
  readonly nodes: readonly AddedCanvasNode[]
  /** Legacy placement recorded by earlier tool versions. */
  readonly sectionNodeId?: NodeId
}

/** A compact node row returned by a summary canvas read. */
export interface CanvasNodeSummary {
  readonly [key: string]: JsonValue
  readonly id: NodeId
  readonly type: NodeType
  readonly title: string
}

/** A JSON-compatible full node projection returned by a selected canvas read. */
export interface CanvasNodeDetail {
  readonly [key: string]: JsonValue
  readonly id: NodeId
  readonly type: NodeType
  readonly title: string
  readonly createdBy: string
  readonly data: JsonValue
  readonly frame: JsonValue
}

/** The model-facing node union returned by canvas_read. */
export type CanvasReadNode = CanvasNodeDetail | CanvasNodeSummary

/** A versioned display projection for a canvas_read result. */
export interface CanvasReadPresentation {
  readonly schema: 'hua.canvas.read.v1'
  readonly version: 1
  readonly canvasId: CanvasId
  readonly seq: number
  readonly depth: 'summary' | 'full'
  readonly offset: number
  readonly limit: number
  readonly totalNodes: number
  readonly returnedNodes: number
  readonly nodes: readonly CanvasNodeSummary[]
  readonly nextOffset?: number
}

/** The model-facing value returned by canvas_read. */
export interface CanvasReadResult {
  readonly generationDefaults?: JsonValue
  /** Omitted when the conversation has no selected or bound canvas. */
  readonly canvasId?: string
  readonly seq: number
  readonly depth: 'summary' | 'full'
  readonly totalNodes: number
  readonly returnedNodes: number
  readonly edgeCount: number
  readonly edges: JsonValue[]
  readonly typeCounts: Readonly<Record<'image_generation' | 'text' | 'local_upload', number> & Partial<Record<NodeType, number>>>
  readonly nodes: CanvasReadNode[]
  readonly nextOffset?: number
}

/** The model-facing value returned by canvas_update_node. */
export interface CanvasUpdateNodeResult {
  readonly canvasId: string
  readonly seq: number
  readonly nodeId: string
  readonly fields: string[]
  readonly mediaId?: string
  readonly width?: number
  readonly height?: number
  readonly versionNumber?: number
}

/** A versioned display projection for a canvas_update_node result. */
export interface CanvasUpdateNodePresentation {
  readonly schema: 'hua.canvas.node-updated.v1'
  readonly version: 1
  readonly canvasId: CanvasId
  readonly seq: number
  readonly nodeId: NodeId
  readonly fields: readonly string[]
  readonly mediaId?: MediaObjectId
  readonly width?: number
  readonly height?: number
  readonly versionNumber?: number
}

/** Read a versioned canvas_read result from direct metadata or a tool event envelope. */
export function readCanvasReadPresentation(value: unknown): CanvasReadPresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.canvas.read.v1' || raw.version !== 1
    || !CanvasIdSchema.safeParse(raw.canvasId).success || !isNonnegativeInteger(raw.seq)
    || (raw.depth !== 'summary' && raw.depth !== 'full') || !isNonnegativeInteger(raw.offset)
    || !isPositiveInteger(raw.limit) || !isNonnegativeInteger(raw.totalNodes)
    || !isNonnegativeInteger(raw.returnedNodes) || !Array.isArray(raw.nodes)) return null
  const nodes: CanvasNodeSummary[] = []
  for (const entry of raw.nodes) {
    if (!isRecord(entry) || !NodeIdSchema.safeParse(entry.id).success || !NodeTypeSchema.safeParse(entry.type).success
      || typeof entry.title !== 'string') return null
    nodes.push({ id: NodeIdSchema.parse(entry.id), type: NodeTypeSchema.parse(entry.type), title: entry.title })
  }
  if (raw.nextOffset !== undefined && !isNonnegativeInteger(raw.nextOffset)) return null
  return {
    schema: raw.schema,
    version: 1,
    canvasId: CanvasIdSchema.parse(raw.canvasId),
    seq: raw.seq,
    depth: raw.depth,
    offset: raw.offset,
    limit: raw.limit,
    totalNodes: raw.totalNodes,
    returnedNodes: raw.returnedNodes,
    nodes,
    ...(raw.nextOffset === undefined ? {} : { nextOffset: raw.nextOffset }),
  }
}

/** Read a versioned canvas_update_node result from direct metadata or an event envelope. */
export function readCanvasUpdateNodePresentation(value: unknown): CanvasUpdateNodePresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.canvas.node-updated.v1' || raw.version !== 1
    || !CanvasIdSchema.safeParse(raw.canvasId).success || !NodeIdSchema.safeParse(raw.nodeId).success
    || !isNonnegativeInteger(raw.seq) || !Array.isArray(raw.fields) || raw.fields.length === 0) return null
  const fields: string[] = []
  for (const field of raw.fields) {
    if (typeof field !== 'string' || field.trim().length === 0) return null
    fields.push(field)
  }
  const mediaId = raw.mediaId === undefined ? undefined : MediaObjectIdSchema.safeParse(raw.mediaId)
  if (mediaId !== undefined && !mediaId.success) return null
  if (raw.width !== undefined && !isPositiveInteger(raw.width)) return null
  if (raw.height !== undefined && !isPositiveInteger(raw.height)) return null
  if (raw.versionNumber !== undefined && !isPositiveInteger(raw.versionNumber)) return null
  return {
    schema: raw.schema,
    version: 1,
    canvasId: CanvasIdSchema.parse(raw.canvasId),
    seq: raw.seq,
    nodeId: NodeIdSchema.parse(raw.nodeId),
    fields,
    ...(mediaId === undefined ? {} : { mediaId: mediaId.data }),
    ...(raw.width === undefined ? {} : { width: raw.width }),
    ...(raw.height === undefined ? {} : { height: raw.height }),
    ...(raw.versionNumber === undefined ? {} : { versionNumber: raw.versionNumber }),
  }
}

/** Read a versioned Canvas result from either direct metadata or a tool event envelope. */
export function readCanvasNodesAddedPresentation(value: unknown): CanvasNodesAddedPresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.canvas.nodes-added.v1' || raw.version !== 1 || !CanvasIdSchema.safeParse(raw.canvasId).success
    || typeof raw.seq !== 'number' || !Number.isSafeInteger(raw.seq) || raw.seq < 0
    || !Array.isArray(raw.nodes) || raw.nodes.length === 0) return null
  const nodes: AddedCanvasNode[] = []
  for (const entry of raw.nodes) {
    const parsedType = isRecord(entry) ? NodeTypeSchema.safeParse(entry.type) : null
    if (!isRecord(entry) || !NodeIdSchema.safeParse(entry.id).success || !parsedType?.success
      || typeof entry.title !== 'string' || typeof entry.summary !== 'string') return null
    nodes.push({ id: NodeIdSchema.parse(entry.id), type: parsedType.data, title: entry.title, summary: entry.summary })
  }
  const section = NodeIdSchema.optional().safeParse(raw.sectionNodeId)
  if (!section.success) return null
  return {
    schema: raw.schema, version: 1, canvasId: CanvasIdSchema.parse(raw.canvasId), seq: raw.seq, nodes,
    ...(section.data === undefined ? {} : { sectionNodeId: section.data }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return isNonnegativeInteger(value) && value > 0
}

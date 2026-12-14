import { CanvasIdSchema, NodeIdSchema } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'

/** One text node created by a recorded canvas tool call. */
export interface AddedCanvasNode {
  readonly id: NodeId
  readonly type: 'text'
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
    if (!isRecord(entry) || !NodeIdSchema.safeParse(entry.id).success || entry.type !== 'text'
      || typeof entry.title !== 'string' || typeof entry.summary !== 'string') return null
    nodes.push({ id: NodeIdSchema.parse(entry.id), type: 'text', title: entry.title, summary: entry.summary })
  }
  return { schema: raw.schema, version: 1, canvasId: CanvasIdSchema.parse(raw.canvasId), seq: raw.seq, nodes }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

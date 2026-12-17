/** Validate a complete gesture or Agent call before consuming any Yjs stack items. */
import { isDeepStrictEqual } from 'node:util'
import type { CanvasChange, CanvasSnapshot } from '@hua/canvas'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { validateCanvas } from './validate.ts'

type Graph = Pick<CanvasSnapshot, 'nodes' | 'edges'>

interface Selection {
  nodes: Map<NodeId, CanvasNode>
  edges: Map<string, CanvasEdge>
}

/** Only the affected records are retained for the lifetime of a stack item. */
export interface HistoryStep {
  readonly changes: readonly CanvasChange[]
  readonly previousVersions: ReadonlyMap<string, number>
  readonly before: Selection
  readonly after: Selection
}

function writeKey({ nodeId, field }: CanvasChange): string {
  return JSON.stringify([nodeId, field])
}

/**
 * Equal values can refer to different Yjs insertions after an intervening write.
 * @param versions - Latest sequence for each node, node field or edge across origins.
 * @param changes - Committed changes.
 * @returns Sequences before this transaction, once per affected field.
 */
export function recordWrites(versions: Map<string, number>, changes: readonly CanvasChange[]): Map<string, number> {
  const previous = new Map<string, number>()
  for (const change of changes) {
    const key = writeKey(change)
    if (previous.has(key)) continue
    previous.set(key, versions.get(key) ?? 0)
    versions.set(key, change.seq)
  }
  return previous
}

/**
 * @param changes - Fields owned by this transaction.
 * @param previousVersions - Write sequences before this transaction.
 * @param before - Committed projection.
 * @param after - Validated write result.
 * @param merged - Previous input in the same text capture window.
 * @returns The first input's starting values and the latest ending values.
 */
export function captureStep(changes: readonly CanvasChange[], previousVersions: ReadonlyMap<string, number>, before: Graph, after: Graph, merged?: HistoryStep): HistoryStep {
  const nodes = new Set(changes.map(change => change.nodeId))
  const edges = new Set(changes.filter(change => change.kind === 'edge_changed').map(change => change.field))
  const select = (graph: Graph): Selection => ({
    nodes: new Map(graph.nodes.filter(node => nodes.has(node.id)).map(node => [node.id, node])),
    edges: new Map(graph.edges.filter(edge => edges.has(edge.id)).map(edge => [edge.id, edge])),
  })
  // A mediaView write can emit both output_selected and field_changed.
  const writes = new Map(changes.map(change => [writeKey(change), change]))
  return { changes: [...writes.values()], previousVersions: merged?.previousVersions ?? previousVersions, before: merged?.before ?? select(before), after: select(after) }
}

/**
 * @param graph - Current room contents.
 * @param versions - Current write sequences.
 * @param steps - Stack items in replay order.
 * @param action - Direction of replay.
 * @returns Projected write sequences, or null for an overwritten field or absent target. Invalid graphs raise the usual graph error.
 */
export function previewHistory(graph: Graph, versions: ReadonlyMap<string, number>, steps: readonly HistoryStep[], action: 'undo' | 'redo'): Map<string, number> | null {
  const projected = new Map(versions)
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const edges = new Map<string, CanvasEdge>(graph.edges.map(edge => [edge.id, edge]))
  for (const step of steps) {
    const from = action === 'undo' ? step.after : step.before
    const to = action === 'undo' ? step.before : step.after
    for (const change of step.changes) {
      const { kind, nodeId, field, seq } = change
      const key = writeKey(change)
      const previous = step.previousVersions.get(key)
      if (previous === undefined || (projected.get(key) ?? 0) !== (action === 'undo' ? seq : previous)) return null
      projected.set(key, action === 'undo' ? previous : seq)
      if (kind === 'edge_changed' && field !== undefined) {
        if (!isDeepStrictEqual(edges.get(field), from.edges.get(field))) return null
        const edge = to.edges.get(field)
        if (edge) edges.set(field, edge)
        else edges.delete(field)
        continue
      }
      if (!nodeId) return null
      const current = nodes.get(nodeId)
      const expected = from.nodes.get(nodeId)
      const next = to.nodes.get(nodeId)
      if (field === undefined) {
        if (!isDeepStrictEqual(current, expected)) return null
        if (next) nodes.set(nodeId, next)
        else nodes.delete(nodeId)
      } else if (!current || !expected || !next) {
        return null
      } else if (field === 'frame') {
        if (!isDeepStrictEqual(current.frame, expected.frame)) return null
        nodes.set(nodeId, { ...current, frame: next.frame })
      } else {
        const dataKey = field as keyof typeof current.data
        if (!isDeepStrictEqual(current.data[dataKey], expected.data[dataKey])) return null
        nodes.set(nodeId, { ...current, data: { ...current.data, [field]: next.data[dataKey] } })
      }
    }
  }
  validateCanvas([...nodes.values()], [...edges.values()])
  return projected
}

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
  readonly before: Selection
  readonly after: Selection
}

/**
 * @param changes - Fields owned by this transaction.
 * @param before - Committed projection.
 * @param after - Validated write result.
 * @param merged - Previous input in the same text capture window.
 * @returns The first input's starting values and the latest ending values.
 */
export function captureStep(changes: readonly CanvasChange[], before: Graph, after: Graph, merged?: HistoryStep): HistoryStep {
  const nodes = new Set(changes.map(change => change.nodeId))
  const edges = new Set(changes.filter(change => change.kind === 'edge_changed').map(change => change.field))
  const select = (graph: Graph): Selection => ({
    nodes: new Map(graph.nodes.filter(node => nodes.has(node.id)).map(node => [node.id, node])),
    edges: new Map(graph.edges.filter(edge => edges.has(edge.id)).map(edge => [edge.id, edge])),
  })
  return { changes, before: merged?.before ?? select(before), after: select(after) }
}

/**
 * @param graph - Current room contents.
 * @param steps - Stack items in replay order.
 * @param action - Direction of replay.
 * @returns False for an overwritten field or absent target. Invalid graphs raise the usual graph error.
 */
export function canReplay(graph: Graph, steps: readonly HistoryStep[], action: 'undo' | 'redo'): boolean {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const edges = new Map<string, CanvasEdge>(graph.edges.map(edge => [edge.id, edge]))
  for (const step of steps) {
    const from = action === 'undo' ? step.after : step.before
    const to = action === 'undo' ? step.before : step.after
    for (const { kind, nodeId, field } of step.changes) {
      if (kind === 'edge_changed' && field !== undefined) {
        if (!isDeepStrictEqual(edges.get(field), from.edges.get(field))) return false
        const edge = to.edges.get(field)
        if (edge) edges.set(field, edge)
        else edges.delete(field)
        continue
      }
      if (!nodeId) return false
      const current = nodes.get(nodeId)
      const expected = from.nodes.get(nodeId)
      const next = to.nodes.get(nodeId)
      if (field === undefined) {
        if (!isDeepStrictEqual(current, expected)) return false
        if (next) nodes.set(nodeId, next)
        else nodes.delete(nodeId)
      } else if (!current || !expected || !next) {
        return false
      } else if (field === 'frame') {
        if (!isDeepStrictEqual(current.frame, expected.frame)) return false
        nodes.set(nodeId, { ...current, frame: next.frame })
      } else {
        const key = field as keyof typeof current.data
        if (!isDeepStrictEqual(current.data[key], expected.data[key])) return false
        nodes.set(nodeId, { ...current, data: { ...current.data, [field]: next.data[key] } })
      }
    }
  }
  validateCanvas([...nodes.values()], [...edges.values()])
  return true
}

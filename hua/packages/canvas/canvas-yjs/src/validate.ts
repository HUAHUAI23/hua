/** Invariants shared by Host writes and persisted Yjs projections. */
import { CanvasError } from '@hua/canvas'
import type { CanvasEdge, CanvasNode, NodeData } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

function invalid(message: string): never {
  throw new CanvasError(message, 'HUA_CANVAS_GRAPH_INVALID')
}

function outputKind(data: NodeData) {
  switch (data.nodeType) {
    case 'image_generation': return 'image'
    case 'video_generation': return 'video'
    case 'local_upload': return data.media?.kind
    default: return invalid('Canvas media source cannot produce media')
  }
}

/**
 * Checks membership, edge endpoints, two-way slot bindings and execution dependencies.
 * @param nodes - decoded canvas nodes.
 * @param edges - decoded canvas edges.
 */
export function validateCanvas(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]): void {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const edgeBySlot = new Map<string, Extract<CanvasEdge, { kind: 'media' }>>()
  const continuations = new Set<NodeId>()
  const downstream = new Map<NodeId, NodeId[]>()
  for (const { id, data, frame } of nodes) {
    if (!frame.parentId) continue
    if (byId.get(frame.parentId)?.data.nodeType !== 'node_group') invalid('Canvas parent must be a group')
    if (data.nodeType !== 'node_group') continue
    if (data.config) invalid('Canvas sections cannot be nested')
    const seen = new Set([id])
    for (let parent: NodeId | undefined = frame.parentId; parent; parent = byId.get(parent)?.frame.parentId) {
      if (seen.has(parent)) invalid('Canvas groups cannot contain themselves')
      seen.add(parent)
    }
  }

  for (const edge of edges) {
    const source = byId.get(edge.source)?.data
    const target = byId.get(edge.target)?.data
    if (!source || !target) invalid('Canvas edge references a missing node')
    if (edge.kind === 'reference') continue
    if (edge.kind === 'continuation') {
      if (source.nodeType !== 'video_generation' || target.nodeType !== 'video_generation') {
        invalid('Continuation requires two video generation nodes')
      }
      if (continuations.has(edge.target) || target.mediaSlots.firstFrame?.length) {
        invalid('Continuation requires an unoccupied first frame')
      }
      continuations.add(edge.target)
    } else {
      if (edgeBySlot.has(edge.targetSlotItemId)) invalid('Canvas edges reuse a media-slot item')
      edgeBySlot.set(edge.targetSlotItemId, edge)
      const kind = outputKind(source)
      const slotKind = edge.targetSlot === 'referenceVideos' ? 'video' : edge.targetSlot === 'referenceAudios' ? 'audio' : 'image'
      if (kind && kind !== slotKind) invalid('Canvas media source does not match slot kind')
      const items = 'mediaSlots' in target ? target.mediaSlots[edge.targetSlot] : undefined
      const item = items?.find(candidate => candidate.id === edge.targetSlotItemId)
      if (item?.source.type !== 'node_output' || item.source.nodeId !== edge.source) {
        invalid('Canvas edge and target media-slot item differ')
      }
    }
    const neighbours = downstream.get(edge.source) ?? []
    neighbours.push(edge.target)
    downstream.set(edge.source, neighbours)
  }

  for (const { id, data } of nodes) {
    if (!('mediaSlots' in data)) continue
    for (const [slotName, items] of Object.entries(data.mediaSlots)) {
      for (const item of items) {
        if (item.source.type !== 'node_output') continue
        const edge = edgeBySlot.get(item.id)
        if (!edge || edge.target !== id || edge.targetSlot !== slotName || edge.source !== item.source.nodeId) {
          invalid('Node output slot has no matching canvas edge')
        }
      }
    }
  }

  const visiting = new Set<NodeId>()
  const visited = new Set<NodeId>()
  const visit = (nodeId: NodeId): void => {
    if (visiting.has(nodeId)) invalid('Canvas execution edges contain a cycle')
    if (visited.has(nodeId)) return
    visiting.add(nodeId)
    for (const next of downstream.get(nodeId) ?? []) visit(next)
    visiting.delete(nodeId)
    visited.add(nodeId)
  }
  for (const node of nodes) visit(node.id)
}

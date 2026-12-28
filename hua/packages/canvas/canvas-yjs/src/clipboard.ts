/** Per-connection canvas clipboard. Captures inputs without run history or graph dependencies. */
import type { CanvasOp } from '@hua/canvas'
import { NodeIdSchema, type CanvasNode, type NodeInit } from '@hua/contracts'
import { newSlotItemId, type NodeId } from '@hua/ids'
import { invalidOperation } from './operations.ts'

/**
 * @param nodes - Authoritative graph at copy time.
 * @param ids - Selected nodes, including any selected containers.
 * @returns Selected subtrees, with each node represented once.
 */
export function captureNodes(nodes: readonly CanvasNode[], ids: readonly string[]): CanvasNode[] {
  const selected = new Set(ids.map(id => NodeIdSchema.parse(id)))
  const byId = new Map(nodes.map(node => [node.id, node]))
  if (!selected.size || [...selected].some(id => !byId.has(id))) throw invalidOperation('Select existing canvas nodes')
  const captured = nodes.filter(node => {
    if (node.data.nodeType === 'node_group' && node.data.config?.section) return false
    for (let current: CanvasNode | undefined = node; current; current = current.frame.parentId && byId.get(current.frame.parentId)) {
      if (selected.has(current.id)) return true
    }
    return false
  })
  if (!captured.length) throw invalidOperation('Select copyable canvas nodes')
  return captured
}

function inputs(data: CanvasNode['data']): NodeInit {
  if (data.nodeType === 'flow_group' || data.nodeType === 'node_group') throw invalidOperation('Expected a leaf')
  if (data.nodeType === 'local_upload') {
    const { uploadHistory: _history, ...active } = data
    return active
  }
  if (!('mediaSlots' in data)) return data
  const { mediaView: _outputs, mediaSlots, ...init } = data
  const slots = Object.entries(mediaSlots).map(([slot, items]) => [
    slot, items.filter(item => item.source.type === 'media_object').map(item => ({ ...item, id: newSlotItemId() })),
  ] as const)
  return { ...init, mediaSlots: Object.fromEntries(slots.filter(([, items]) => items.length)) }
}

/**
 * @param copied - Snapshot retained by the connected person.
 * @param current - Live nodes whose positions should be avoided.
 * @returns One batch and the temporary ID of its first top-level node.
 */
export function pasteNodes(copied: readonly CanvasNode[], current: readonly CanvasNode[], sectionId?: NodeId) {
  const occupied = new Set(current.map(({ frame }) => `${frame.position.x},${frame.position.y}`))
  let offset = 32
  while (copied.some(({ frame }) => occupied.has(`${frame.position.x + offset},${frame.position.y + offset}`))) {
    offset += 32
    if (offset > (current.length * copied.length + 1) * 32) throw invalidOperation('Canvas position exceeds coordinate precision')
  }
  const children = new Map<NodeId, NodeId[]>()
  const included = new Set(copied.map(node => node.id))
  const topLevelTempIds: string[] = []
  const ops: CanvasOp[] = []
  let first: NodeId | undefined
  for (const { id, data, frame } of copied) {
    if (frame.parentId && included.has(frame.parentId)) {
      const members = children.get(frame.parentId) ?? []
      members.push(id)
      children.set(frame.parentId, members)
    } else {
      first ??= id
      topLevelTempIds.push(id)
    }
    if (data.nodeType === 'node_group' || data.nodeType === 'flow_group') continue
    const position = { x: frame.position.x + offset, y: frame.position.y + offset }
    ops.push({ op: 'add_node', tempId: id, node: inputs(data), frame: { position, ...(frame.size && { size: frame.size }) } })
  }
  for (const kind of ['flow_group', 'node_group'] as const) {
    for (const { id, data } of copied) {
      if (data.nodeType !== kind) continue
      ops.push({ op: 'group', tempId: id, title: data.title, kind, nodeIds: [], memberTempIds: children.get(id) ?? [] })
    }
  }
  if (!first) throw invalidOperation('Clipboard is empty')
  if (sectionId !== undefined) {
    ops.push({ op: 'insert_section_nodes', sectionId, nodeIds: [], memberTempIds: topLevelTempIds })
  }
  return { ops, first }
}

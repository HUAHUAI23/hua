/** Per-connection canvas clipboard. Captures inputs without run history or graph dependencies. */
import { canvasGroupPadding, type CanvasOp } from '@hua/canvas'
import { NodeIdSchema, type CanvasNode, type NodeInit } from '@hua/contracts'
import { newSlotItemId, type NodeId } from '@hua/ids'
import { nodeSize, placeNode, type CanvasViewport } from './types.ts'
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
    const { uploadHistory, ...active } = data
    const annotation = uploadHistory?.annotations?.find(item => item.index === uploadHistory.selected)
    if (!annotation) return active
    // Copies have no version history or explicit opt-in to use the annotated output.
    const media = uploadHistory?.versions.find(version => version.mediaObjectId === annotation.original)
    if (!media) throw invalidOperation('Missing original image for annotation')
    return { ...active, media }
  }
  if (!('mediaSlots' in data)) return data
  const { mediaView: _outputs, mediaSlots, ...init } = data
  const slots = Object.entries(mediaSlots).map(([slot, items]) => [
    slot, items.filter(item => item.source.type === 'media_object').map(item => ({ ...item, id: newSlotItemId() })),
  ] as const)
  return { ...init, mediaSlots: Object.fromEntries(slots.filter(([, items]) => items.length)) }
}

function rootBounds(nodes: readonly CanvasNode[]) {
  const children = new Map<NodeId, CanvasNode[]>()
  const included = new Set(nodes.map(node => node.id))
  for (const node of nodes) {
    const parent = node.frame.parentId
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }
  function measure(node: CanvasNode): CanvasViewport {
    const members = children.get(node.id)
    if (!members) {
      const { w, h } = nodeSize(node.data)
      return { ...node.frame.position, ...(node.frame.size ?? { width: w, height: h }) }
    }
    const bounds = union(members.map(measure))
    const { x, top } = canvasGroupPadding
    return {
      x: bounds.x - x, y: bounds.y - top,
      width: Math.max(320, bounds.width + 2 * x), height: Math.max(180, bounds.height + top + x),
    }
  }
  return nodes.filter(node => !node.frame.parentId || !included.has(node.frame.parentId)).map(measure)
}

function union(bounds: CanvasViewport[]): CanvasViewport {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const rect of bounds) {
    x = Math.min(x, rect.x)
    y = Math.min(y, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

/**
 * @param copied - Snapshot retained by the connected person.
 * @param current - Live nodes whose positions should be avoided.
 * @param viewport - Visible area for keyboard and toolbar copies.
 * @param groupBounds - Visible group frames in the caller’s local layout.
 * @returns One batch and the temporary ID of its first top-level node.
 */
export function pasteNodes(copied: readonly CanvasNode[], current: readonly CanvasNode[], viewport?: CanvasViewport,
  groupBounds: readonly CanvasViewport[] = []) {
  const source = union(rootBounds(copied))
  for (const rect of groupBounds) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
      throw invalidOperation('Invalid visible group bounds')
    }
  }
  const occupied = [...rootBounds(current), ...groupBounds]
  const point = placeNode(source, viewport, occupied.map(rect => ({ ...rect, position: rect })))
  const dx = point.x - source.x
  const dy = point.y - source.y
  const children = new Map<NodeId, NodeId[]>()
  const included = new Set(copied.map(node => node.id))
  const ops: CanvasOp[] = []
  let first: NodeId | undefined
  for (const { id, data, frame } of copied) {
    if (frame.parentId && included.has(frame.parentId)) {
      const members = children.get(frame.parentId) ?? []
      members.push(id)
      children.set(frame.parentId, members)
    } else {
      first ??= id
    }
    if (data.nodeType === 'node_group' || data.nodeType === 'flow_group') continue
    const position = { x: frame.position.x + dx, y: frame.position.y + dy }
    ops.push({ op: 'add_node', tempId: id, node: inputs(data), frame: { position, ...(frame.size && { size: frame.size }) } })
  }
  // Rebuild children first, including visual groups nested in old canvases.
  function addGroup(id: NodeId) {
    const group = byId.get(id)
    if (!group || (group.data.nodeType !== 'node_group' && group.data.nodeType !== 'flow_group')) return
    const members = children.get(id) ?? []
    for (const member of members) addGroup(member)
    const { x, y } = group.frame.position
    ops.push({ op: 'group', tempId: id, title: group.data.title, kind: group.data.nodeType, nodeIds: [], memberTempIds: members,
      ...(!members.length && { emptyPosition: { x: x + dx, y: y + dy }, emptySize: group.frame.size }) })
  }
  const byId = new Map(copied.map(node => [node.id, node]))
  for (const node of copied) {
    if (!node.frame.parentId || !included.has(node.frame.parentId)) addGroup(node.id)
  }
  if (!first) throw invalidOperation('Clipboard is empty')
  return { ops, first }
}

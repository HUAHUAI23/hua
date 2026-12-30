/** Host operation staging. Only the final projection reaches the Yjs writer. */
import { z } from 'zod'
import { CanvasError, collectGroupMemberIds, findSection, groupDisplayPositions, type CanvasOp, type CanvasOrigin, type CanvasSnapshot } from '@hua/canvas'
import {
  ModelKeySchema, CanvasSectionSchema, EdgeInitSchema, NodeFrameSchema, NodeIdSchema, NodeInitSchema, NodePatchSchema, NodeTitleSchema,
  type CanvasEdge, type CanvasNode, type NodeData, type NodeFrame, type NodeInit, type NodePatch,
} from '@hua/contracts'
import { newEdgeId, newNodeId, newSlotItemId, type NodeId } from '@hua/ids'
import { layoutSectionRows } from './section-layout.ts'
import { canvasNodeSizes } from './types.ts'
import type { CanvasWrite } from './index.ts'

const choiceSchema = z.strictObject({
  model: ModelKeySchema.refine(model => model.trim() === model && !!model),
  params: z.record(z.string().trim().min(1), z.union([z.number(), z.boolean(), z.string().min(1)])),
})

/** Validate the choice both on entry and when opening persisted documents. */
export function parseChoice(value: unknown) {
  const parsed = choiceSchema.safeParse(value)
  if (!parsed.success) throw invalidOperation('Invalid canvas generation defaults', parsed.error)
  return parsed.data
}

const DEFAULT_GROUP_TITLE = '组'

/**
 * @param message - Invalid operation detail.
 * @param cause - Optional parser diagnostic.
 * @returns A rejection safe for the Host service.
 */
export function invalidOperation(message: string, cause?: unknown): CanvasError {
  return new CanvasError(message, 'HUA_CANVAS_OP_INVALID', cause === undefined ? {} : { cause })
}

/**
 * @param nodes - Existing frames, including manually moved and resized nodes.
 * @returns A row that reserves space for each new node in insertion order.
 */
export function rowLayout(nodes: Iterable<CanvasNode>) {
  const gap = 240
  let right = -Infinity
  let top = Infinity
  for (const { frame, data } of nodes) {
    right = Math.max(right, frame.position.x + (frame.size?.width ?? canvasNodeSizes[data.nodeType].w))
    top = Math.min(top, frame.position.y)
  }
  return {
    nextFrame(type: NodeData['nodeType'], y = top === Infinity ? 0 : top): NodeFrame {
      const x = right === -Infinity ? 0 : right + gap
      if (!Number.isFinite(x) || x <= right) throw invalidOperation('Canvas layout exceeds the coordinate range')
      right = x + canvasNodeSizes[type].w
      return { position: { x, y } }
    },
  }
}

function initialize(node: NodeInit): NodeData {
  switch (node.nodeType) {
    case 'image_generation':
    case 'video_generation':
      return { ...node, prompt: node.prompt ?? '', params: node.params ?? {}, mediaSlots: node.mediaSlots ?? {}, mediaView: { versions: [] } }
    case 'text': return { ...node, text: node.text ?? '' }
    case 'local_upload':
    case 'document_ref': return node
  }
}

function update(data: NodeData, patch: NodePatch): void {
  if (data.nodeType !== patch.nodeType) throw invalidOperation('Canvas node type cannot change')
  if (patch.title !== undefined) data.title = patch.title
  if ('mediaView' in data && (patch.nodeType === 'image_generation' || patch.nodeType === 'video_generation')) {
    if (patch.prompt !== undefined) data.prompt = patch.prompt
    if (patch.params !== undefined) data.params = patch.params
    if (patch.mediaSlots !== undefined) data.mediaSlots = patch.mediaSlots
    if (patch.model === null) delete data.model
    else if (patch.model !== undefined) data.model = patch.model
    if (patch.selectedOutput === null) delete data.mediaView.selected
    else if (patch.selectedOutput !== undefined) data.mediaView.selected = patch.selectedOutput
  } else if (data.nodeType === 'local_upload' && patch.nodeType === 'local_upload') {
    if (patch.media === null) {
      delete data.media
      delete data.uploadHistory
    } else if (patch.media !== undefined) {
      if (data.media) {
        if (data.media.kind !== patch.media.kind) throw invalidOperation('Replacement must have the same media kind')
        const versions = [...(data.uploadHistory?.versions ?? [data.media]), patch.media]
        const annotations = data.uploadHistory?.annotations
        data.uploadHistory = { versions, selected: versions.length - 1, ...(annotations && { annotations }) }
      }
      data.media = patch.media
    } else if (patch.selectedUpload !== undefined) {
      const history = data.uploadHistory
      const selected = history?.versions[patch.selectedUpload]
      if (!history || !selected) throw invalidOperation('Upload version was not found')
      history.selected = patch.selectedUpload
      if (history.annotations?.some(item => item.index === history.selected)) history.useAnnotated = true
      else delete history.useAnnotated
      data.media = selected
    }
  } else if (data.nodeType === 'text' && patch.nodeType === 'text' && patch.text !== undefined) {
    data.text = patch.text
  } else if (data.nodeType === 'document_ref' && patch.nodeType === 'document_ref' && patch.documentId !== undefined) {
    data.documentId = patch.documentId
  }
}

/**
 * Builds a write set without mutating the room or its snapshot.
 * @param snapshot - validated state at batch start.
 * @param ops - caller operations in order.
 * @param origin - Host-assigned node creator.
 * @returns Final writes and explicitly named temporary IDs.
 */
export function stageOperations(snapshot: CanvasSnapshot, ops: readonly CanvasOp[], origin: CanvasOrigin) {
  if (!ops.length) throw invalidOperation('Canvas operation batch cannot be empty')
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node]))
  const edges = new Map(snapshot.edges.map(edge => [edge.id, edge]))
  const created = new Map<string, NodeId>()
  const changed = new Set<NodeId>()
  const writes: CanvasWrite[] = []

  function register(tempId: string | undefined, id: NodeId): void {
    if (tempId === undefined) return
    if (typeof tempId !== 'string' || !tempId.trim() || created.has(tempId)) {
      throw invalidOperation('Canvas temporary node id is empty or repeated')
    }
    created.set(tempId, id)
  }

  function edit(id: NodeId): CanvasNode {
    const current = nodes.get(id)
    if (!current) throw new CanvasError('Canvas node was not found', 'HUA_CANVAS_NODE_NOT_FOUND')
    if (changed.has(id)) return current
    const copy = structuredClone(current)
    nodes.set(id, copy)
    changed.add(id)
    return copy
  }

  function disconnect(edge: CanvasEdge): void {
    if (edge.kind === 'media') {
      const { data } = edit(edge.target)
      if (!('mediaSlots' in data)) throw invalidOperation('Invalid media target')
      const items = data.mediaSlots[edge.targetSlot]?.filter(item => item.id !== edge.targetSlotItemId)
      if (items?.length) data.mediaSlots[edge.targetSlot] = items
      else {
        const { [edge.targetSlot]: _removed, ...rest } = data.mediaSlots
        data.mediaSlots = rest
      }
    }
    edges.delete(edge.id)
    writes.push({ kind: 'remove_edge', edgeId: edge.id })
  }

  function remove(id: NodeId): void {
    for (const edge of edges.values()) {
      if (edge.source === id || edge.target === id) disconnect(edge)
    }
    nodes.delete(id)
    changed.delete(id)
    writes.push({ kind: 'remove_node', nodeId: id })
  }

  for (const op of ops) {
    switch (op.op) {
      case 'set_real_person_mode':
        if (typeof op.enabled !== 'boolean') throw invalidOperation('Invalid real person mode')
        writes.push({ kind: 'real_person_mode', enabled: op.enabled })
        break
      case 'set_generation_default': {
        if (!['image', 'video'].includes(op.kind)) throw invalidOperation('Invalid generation kind')
        writes.push({ kind: 'generation_default', media: op.kind, choice: op.choice === null ? null : parseChoice(op.choice) })
        break
      }
      case 'add_node': {
        const init = NodeInitSchema.safeParse(op.node)
        if (!init.success) throw invalidOperation('Canvas node initialization is invalid', init.error)
        const frame = NodeFrameSchema.safeParse(op.frame === undefined ? rowLayout(nodes.values()).nextFrame(init.data.nodeType) : op.frame)
        if (!frame.success) throw invalidOperation('Canvas node frame is invalid', frame.error)
        if (frame.data.parentId) throw invalidOperation('Use group to set a node parent')
        const id = newNodeId()
        nodes.set(id, { id, createdBy: origin.author, data: initialize(init.data), frame: frame.data })
        changed.add(id)
        register(op.tempId, id)
        break
      }
      case 'update_node': {
        const id = NodeIdSchema.safeParse(op.nodeId)
        const patch = NodePatchSchema.safeParse(op.patch)
        if (!id.success || !patch.success) throw invalidOperation('Canvas node patch is invalid')
        update(edit(id.data).data, patch.data)
        break
      }
      case 'move': {
        const entries = Object.entries(op.frames)
        if (!entries.length) throw invalidOperation('Canvas move batch cannot be empty')
        for (const [rawId, rawFrame] of entries) {
          const id = NodeIdSchema.safeParse(rawId)
          const frame = NodeFrameSchema.safeParse(rawFrame)
          if (!id.success || !frame.success) throw invalidOperation('Canvas move is invalid')
          const node = edit(id.data)
          const parentId = node.frame.parentId
          if (frame.data.parentId && frame.data.parentId !== parentId) throw invalidOperation('Move cannot change groups')
          if (op.detach) {
            if (!parentId || frame.data.parentId) throw invalidOperation('Detach requires a grouped node and an absolute frame')
            const outer = nodes.get(parentId)?.frame.parentId
            node.frame = outer ? { ...frame.data, parentId: outer } : frame.data
          } else node.frame = parentId ? { ...frame.data, parentId } : frame.data
        }
        break
      }
      case 'connect': {
        const parsed = EdgeInitSchema.safeParse('incoming' in op
          ? { ...op.incoming, target: created.get(op.targetTempId) }
          : op.edge)
        if (!parsed.success) throw invalidOperation('Canvas edge is invalid', parsed.error)
        const init = parsed.data
        if (!nodes.has(init.source) || !nodes.has(init.target)) throw invalidOperation('Canvas edge endpoint is missing')
        const id = newEdgeId()
        let edge: CanvasEdge
        if (init.kind === 'media') {
          const { data } = edit(init.target)
          if (!('mediaSlots' in data)) throw invalidOperation('Invalid media target')
          const items = data.mediaSlots[init.targetSlot] ?? []
          const requested = 'order' in op ? op.order : undefined
          if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 0)) {
            throw invalidOperation('Canvas edge order is invalid')
          }
          const order = requested ?? items.reduce((max, item) => Math.max(max, item.order + 1), 0)
          const targetSlotItemId = newSlotItemId()
          items.push({ id: targetSlotItemId, order, required: true, source: { type: 'node_output', nodeId: init.source } })
          data.mediaSlots[init.targetSlot] = items
          edge = { ...init, id, targetSlotItemId }
        } else {
          edge = { ...init, id }
        }
        edges.set(id, edge)
        writes.push({ kind: 'write_edge', edge })
        break
      }
      case 'disconnect': {
        const edge = edges.get(op.edgeId)
        if (!edge) throw invalidOperation('Canvas edge was not found')
        disconnect(edge)
        break
      }
      case 'remove_node': {
        const { data } = edit(op.nodeId)
        if (data.nodeType === 'node_group') throw invalidOperation('Use ungroup to remove a group')
        remove(op.nodeId)
        break
      }
      case 'ensure_section': {
        const parsed = CanvasSectionSchema.safeParse(op.section)
        if (!parsed.success) throw invalidOperation('Canvas section is invalid', parsed.error)
        const section = parsed.data
        const current = [...nodes.values()]
        const matches = findSection(current, section)
        if (matches.length === 1 && matches[0]) {
          register(op.tempId, matches[0].id)
          break
        }
        if (matches.length) {
          const linked = new Set([...edges.values()].flatMap(edge => [edge.source, edge.target]))
          const candidates = matches.map(({ id }) => ({ id, count: collectGroupMemberIds(current, id).length }))
          const keep = candidates.reduce((best, item) => item.count > best.count ? item : best)
          for (const { id, count } of candidates) {
            if (id !== keep.id && count === 1 && !linked.has(id)) remove(id)
          }
          register(op.tempId, keep.id)
          break
        }
        const title = NodeTitleSchema.safeParse(op.title)
        if (!title.success) throw invalidOperation('Canvas section title is invalid', title.error)
        const id = newNodeId()
        const frame = nodes.size ? rowLayout(nodes.values()).nextFrame('node_group') : { position: { x: 120, y: 240 } }
        nodes.set(id, { id, createdBy: origin.author, data: { nodeType: 'node_group', title: title.data, config: { section } }, frame })
        changed.add(id)
        register(op.tempId, id)
        break
      }
      case 'insert_section_nodes':
      case 'group': {
        const memberIds = [...op.nodeIds, ...(op.memberTempIds ?? []).map(tempId => {
          const id = created.get(tempId)
          if (!id) throw invalidOperation('Group member temporary id was not created in this batch')
          return id
        })]
        if (new Set(memberIds).size !== memberIds.length) {
          throw invalidOperation('Group requires distinct members')
        }
        const members = memberIds.map(edit)
        const first = members[0]
        if (!first && op.op === 'group' && op.emptyPosition) {
          const id = newNodeId()
          register(op.tempId, id)
          const frame = NodeFrameSchema.safeParse({ position: op.emptyPosition, size: op.emptySize })
          if (!frame.success) throw invalidOperation('Invalid empty group frame')
          const title = NodeTitleSchema.parse(op.title ?? DEFAULT_GROUP_TITLE)
          nodes.set(id, { id, createdBy: origin.author, data: { nodeType: 'node_group', title }, frame: frame.data })
          changed.add(id)
          break
        }
        if (!first) throw invalidOperation('Group requires members')
        if (op.op === 'insert_section_nodes') {
          const sectionId = 'sectionId' in op ? op.sectionId : created.get(op.sectionTempId)
          if (!sectionId) throw invalidOperation('Missing section temporary id')
          const section = edit(sectionId)
          if (section.frame.parentId || section.data.nodeType !== 'node_group' || !section.data.config) throw invalidOperation('Expected a managed section')
          const additions = members.filter(node => !node.frame.parentId)
          for (const { frame, data } of members) {
            if ((frame.parentId && frame.parentId !== sectionId) || (data.nodeType === 'node_group' && data.config)) {
              throw invalidOperation('Cannot insert a section or take members from another group')
            }
            frame.parentId = sectionId
          }
          layoutSectionRows(nodes, section, additions, edit)
          break
        }
        const parentId = first.frame.parentId
        const id = newNodeId()
        register(op.tempId, id)
        const position = { ...first.frame.position }
        for (const { frame } of members) {
          if (frame.parentId !== parentId) throw invalidOperation('Group members must share a parent')
          position.x = Math.min(position.x, frame.position.x)
          position.y = Math.min(position.y, frame.position.y)
          frame.parentId = id
        }
        nodes.set(id, {
          id, createdBy: origin.author, data: { nodeType: 'node_group', title: NodeTitleSchema.parse(op.title ?? DEFAULT_GROUP_TITLE) },
          frame: parentId ? { position, parentId } : { position },
        })
        changed.add(id)
        break
      }
      case 'attach_to_group': {
        const group = nodes.get(op.groupId)
        if (group?.data.nodeType !== 'node_group') {
          throw invalidOperation('Select a target group')
        }
        if (!op.nodeIds.length || new Set(op.nodeIds).size !== op.nodeIds.length) throw invalidOperation('Select distinct members')
        const current = [...nodes.values()]
        for (const id of op.nodeIds) {
          const node = edit(id)
          if (id === group.id || node.frame.parentId !== group.frame.parentId) throw invalidOperation('Select siblings of the group')
          if (op.position !== undefined) {
            const position = NodeFrameSchema.shape.position.safeParse(op.position)
            if (!position.success || op.nodeIds.length !== 1) throw invalidOperation('Invalid group drop position')
            const start = groupDisplayPositions(current).get(id) ?? node.frame.position
            for (const member of collectGroupMemberIds(current, id)) {
              const { frame } = edit(member)
              frame.position = { x: frame.position.x + position.data.x - start.x, y: frame.position.y + position.data.y - start.y }
            }
          }
          node.frame.parentId = group.id
        }
        break
      }
      case 'ungroup': {
        const group = edit(op.groupId)
        if (group.data.nodeType !== 'node_group') {
          throw invalidOperation('Ungroup requires a group node')
        }
        for (const node of nodes.values()) {
          if (node.frame.parentId !== group.id) continue
          const { frame } = edit(node.id)
          if (group.frame.parentId) frame.parentId = group.frame.parentId
          else delete frame.parentId
        }
        remove(group.id)
        break
      }
      default:
        throw invalidOperation('Unsupported canvas operation')
    }
  }

  for (const id of changed) writes.push({ kind: 'write_node', node: edit(id) })
  return { writes, created: Object.fromEntries(created) }
}

/**
 * @param before - Validated nodes before a transaction or history replay.
 * @param after - Validated nodes after the complete batch.
 * @returns Changed groups, their members and enclosing groups whose runs depend on them.
 */
export function membershipChanges(before: readonly CanvasNode[], after: readonly CanvasNode[]): Set<NodeId> {
  const previous = new Map(before.map(node => [node.id, node.frame.parentId]))
  const next = new Map(after.map(node => [node.id, node.frame.parentId]))
  const groups = new Set<NodeId>()
  for (const [id, parent] of previous) {
    if (parent && parent !== next.get(id)) groups.add(parent)
  }
  for (const [id, parent] of next) {
    if (parent && parent !== previous.get(id)) groups.add(parent)
  }
  const affected = new Set(groups)
  if (!groups.size) return affected
  for (const parents of [previous, next]) {
    for (const group of groups) {
      for (let id = parents.get(group); id; id = parents.get(id)) affected.add(id)
    }
    for (const [id, parent] of parents) {
      for (let ancestor = parent; ancestor; ancestor = parents.get(ancestor)) {
        if (groups.has(ancestor)) {
          affected.add(id)
          break
        }
      }
    }
  }
  return affected
}

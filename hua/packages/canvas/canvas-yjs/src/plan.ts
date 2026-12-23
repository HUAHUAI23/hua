import { isDeepStrictEqual } from 'node:util'
import {
  CanvasIdSchema, InsertablePlanGraphSchema, PlanGraphSchema, planItemIdentityKey,
  type CanvasEdge, type CanvasNode, type MediaSlotItem, type MediaSlotName, type NodeData, type NodeMediaSlots,
  type PlanGraph, type PlanItem, type PlanNode, type PlanNodeKey, type PlanNodeReceipt,
} from '@hua/contracts'
import { newEdgeId, newNodeId, newSlotItemId, type CanvasId, type NodeId } from '@hua/ids'
import { CanvasError, findSection, type CanvasChange, type CanvasSnapshot, type InsertPlanInput, type PlanOrigin } from '@hua/canvas'
import { rowLayout, stageOperations } from './operations.ts'

export interface PlanProjectionRecord {
  readonly key: string
  readonly nodeId: NodeId
  readonly documentId: PlanItem['identity']['documentId']
  readonly inputFingerprint: string
  readonly projectedPrompt?: string
  readonly output?: { readonly inputFingerprint: string; readonly prompt: string }
}

/** Only changed projection rows are persisted with a canvas update. */
export interface PlanChange {
  readonly key: string
  readonly before: PlanProjectionRecord | undefined
  readonly after: PlanProjectionRecord | undefined
}

/** A selection change alone leaves the output fingerprint and prompt intact. */
export function planChangesForWrites(records: ReadonlyMap<string, PlanProjectionRecord>, writes: readonly CanvasChange[], before: CanvasSnapshot, after: CanvasSnapshot): PlanChange[] {
  if (!records.size || !writes.some(change => change.kind === 'node_removed' || change.field === 'mediaView')) return []
  const previous = new Map(before.nodes.map(node => [node.id, node.data]))
  const current = new Map(after.nodes.map(node => [node.id, node.data]))
  const changes: PlanChange[] = []
  for (const record of records.values()) {
    const old = previous.get(record.nodeId)
    const data = current.get(record.nodeId)
    if (!data) {
      changes.push({ key: record.key, before: record, after: undefined })
      continue
    }
    if (!('mediaView' in data) || !old || !('mediaView' in old)) continue
    if (isDeepStrictEqual(old.mediaView.versions, data.mediaView.versions)) continue
    const { output: _output, ...base } = record
    const next = data.mediaView.versions.length
      ? { ...base, output: { inputFingerprint: record.inputFingerprint, prompt: data.prompt } }
      : base
    if (!isDeepStrictEqual(record, next)) changes.push({ key: record.key, before: record, after: next })
  }
  return changes
}

export interface PlanProjectionResult {
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly changes: readonly PlanChange[]
  readonly items: { identity: PlanItem['identity']; inputFingerprint: string; groupId?: NodeId; nodes: PlanNodeReceipt[] }[]
  readonly orphanNodeIds: NodeId[]
}

export function validatePlanInput(
  owner: { readonly id: string; readonly projectId?: string },
  id: string,
  input: InsertPlanInput,
  origin: PlanOrigin,
  fingerprint: string,
): PlanGraph {
  const matches = input.scope.kind === 'project'
    ? input.scope.id === owner.projectId
    : owner.projectId === undefined && input.scope.id === owner.id
  if (!matches || id !== owner.id || input.canvasId !== id) {
    throw new CanvasError('Plan target outside authorized scope', 'HUA_CANVAS_FORBIDDEN')
  }
  if (!origin.planRunId.trim()) throw new CanvasError('Missing plan origin', 'HUA_CANVAS_OP_INVALID')
  if (input.expectedFingerprint !== fingerprint) {
    throw new CanvasError('Review the changed canvas before inserting', 'HUA_CANVAS_FINGERPRINT_CONFLICT')
  }
  const result = InsertablePlanGraphSchema.safeParse(input.graph)
  if (result.success) return result.data
  if (PlanGraphSchema.safeParse(input.graph).success) {
    throw new CanvasError('Resolve blocked shots before inserting', 'HUA_CANVAS_PLAN_BLOCKED')
  }
  throw new CanvasError('Invalid plan graph', 'HUA_CANVAS_GRAPH_INVALID', { cause: result.error })
}

function projectionKey(item: PlanItem, key?: PlanNodeKey): string {
  return JSON.stringify([planItemIdentityKey(item.identity), key])
}

function mergeData(draft: PlanNode, previous: PlanProjectionRecord | undefined, old: CanvasNode | undefined, mediaSlots: NodeMediaSlots): { data: NodeData; projectedPrompt?: string } {
  const { nodeType, title } = draft
  if (old && old.data.nodeType !== nodeType) throw new CanvasError('Plan node key changed role', 'HUA_CANVAS_GRAPH_INVALID')
  if (nodeType === 'text') return { data: { nodeType, title, text: draft.text } }
  const current = old && 'prompt' in old.data ? old.data : undefined
  const edited = current && previous?.projectedPrompt !== undefined && current.prompt !== previous.projectedPrompt
  return {
    projectedPrompt: edited ? previous.projectedPrompt : draft.prompt,
    data: {
      nodeType, title, model: draft.model, params: draft.params, mediaSlots,
      prompt: edited ? current.prompt : draft.prompt,
      mediaView: current?.mediaView ?? { versions: [] },
    },
  }
}

function mapInputs(
  graph: PlanGraph,
  resolveId: (key: PlanNodeKey) => NodeId,
  previous: ReadonlyMap<NodeId, CanvasNode>,
  previousEdges: ReadonlyMap<string, CanvasEdge>,
) {
  const targets = new Set(graph.items.flatMap(item => item.nodes.map(node => resolveId(node.key))))
  const edges = new Map([...previousEdges].filter(([, edge]) => !targets.has(edge.target)))
  const slots = new Map<NodeId, NodeMediaSlots>()
  function bind(target: NodeId, slot: MediaSlotName, item: Omit<MediaSlotItem, 'id'>): MediaSlotItem['id'] {
    const oldData = previous.get(target)?.data
    const old = oldData && 'mediaSlots' in oldData ? oldData.mediaSlots[slot]?.find(entry => entry.order === item.order) : undefined
    const id = old?.id ?? newSlotItemId()
    const targetSlots = slots.get(target) ?? {}
    const items = targetSlots[slot] ??= []
    items.push({ ...item, id })
    slots.set(target, targetSlots)
    return id
  }
  for (const item of graph.items) {
    for (const node of item.nodes) {
      if (node.nodeType === 'text' || !('bindings' in node)) continue
      for (const binding of node.bindings) {
        bind(resolveId(node.key), binding.slot, { order: binding.order, required: binding.required, source: { type: 'media_object', mediaObjectId: binding.mediaObjectId } })
      }
    }
    for (const edge of item.edges) {
      const source = resolveId(edge.source)
      const target = resolveId(edge.target)
      if (edge.kind === 'media') {
        const targetSlotItemId = bind(target, edge.targetSlot, { order: edge.order, required: true, source: { type: 'node_output', nodeId: source } })
        const key = JSON.stringify([edge.kind, source, target, targetSlotItemId])
        edges.set(key, { id: previousEdges.get(key)?.id ?? newEdgeId(), kind: edge.kind, source, target, targetSlot: edge.targetSlot, targetSlotItemId })
      } else {
        const key = JSON.stringify([edge.kind, source, target])
        edges.set(key, { id: previousEdges.get(key)?.id ?? newEdgeId(), kind: edge.kind, source, target })
      }
    }
  }
  const changedTargets = new Set<NodeId>()
  for (const [key, edge] of previousEdges) if (!edges.has(key)) changedTargets.add(edge.target)
  for (const [key, edge] of edges) if (!previousEdges.has(key)) changedTargets.add(edge.target)
  return { edges, slots, changedTargets }
}

function edgeKey(edge: CanvasEdge): string {
  return edge.kind === 'media'
    ? JSON.stringify([edge.kind, edge.source, edge.target, edge.targetSlotItemId])
    : JSON.stringify([edge.kind, edge.source, edge.target])
}

function receipt(key: PlanNodeKey, row: CanvasNode, previous: PlanProjectionRecord | undefined, old: CanvasNode | undefined, projectedPrompt: string | undefined, inputFingerprint: string, edgesChanged: boolean): PlanNodeReceipt {
  const staleOutput = previous?.output !== undefined && 'prompt' in row.data &&
    (previous.output.inputFingerprint !== inputFingerprint || previous.output.prompt !== row.data.prompt)
  const edited = 'prompt' in row.data && projectedPrompt !== undefined && row.data.prompt !== projectedPrompt
  if (old && !edgesChanged && isDeepStrictEqual(old, row)) {
    return { action: 'skipped', key, nodeId: row.id, staleOutput, skipReason: edited ? 'prompt_edited' : 'unchanged' }
  }
  if (!old) return { action: 'created', key, nodeId: row.id }
  return { action: 'updated', key, nodeId: row.id, staleOutput, ...(edited ? { skipReason: 'prompt_edited' } : {}) }
}

export function projectPlan(graph: PlanGraph, previousNodes: readonly CanvasNode[], previousEdges: readonly CanvasEdge[], previousRecords: readonly PlanProjectionRecord[]): PlanProjectionResult {
  const recordsByKey = new Map(previousRecords.map(record => [record.key, record]))
  const nodesById = new Map(previousNodes.map(node => [node.id, node]))
  const rows = new Map<string, CanvasNode>()
  const nextRecords = new Map(previousRecords.map(record => [record.key, record]))
  const documents = new Set(graph.items.map(item => item.identity.documentId))
  const orphans = new Set<NodeId>()
  for (const record of previousRecords) {
    const node = nodesById.get(record.nodeId)
    if (!node) continue
    rows.set(record.key, node)
    if (documents.has(record.documentId)) orphans.add(record.nodeId)
  }
  const ids = new Map<PlanNodeKey, NodeId>()
  for (const item of graph.items) for (const node of item.nodes) ids.set(node.key, recordsByKey.get(projectionKey(item, node.key))?.nodeId ?? newNodeId())
  const resolveId = (key: PlanNodeKey): NodeId => {
    const id = ids.get(key)
    if (!id) throw new CanvasError('Missing plan node mapping', 'HUA_CANVAS_GRAPH_INVALID')
    return id
  }
  const { edges, slots, changedTargets } = mapInputs(graph, resolveId, nodesById, new Map(previousEdges.map(edge => [edgeKey(edge), edge])))
  const layout = rowLayout(previousNodes)
  const items = graph.items.map(item => {
    const groupKey = projectionKey(item)
    const oldGroup = recordsByKey.get(groupKey)
    const groupId = item.group ? oldGroup?.nodeId ?? newNodeId() : undefined
    if (item.group && groupId) {
      const old = nodesById.get(groupId)
      const group: CanvasNode = { id: groupId, createdBy: 'plan', data: { nodeType: item.group.containerType, title: item.group.title }, frame: old?.frame ?? layout.nextFrame(item.group.containerType, 0) }
      rows.set(groupKey, group)
      nextRecords.set(groupKey, { key: groupKey, nodeId: groupId, documentId: item.identity.documentId, inputFingerprint: item.inputFingerprint })
      orphans.delete(groupId)
    }
    const receipts = item.nodes.map(draft => {
      const key = projectionKey(item, draft.key)
      const oldRecord = recordsByKey.get(key)
      const old = oldRecord ? nodesById.get(oldRecord.nodeId) : undefined
      const id = oldRecord?.nodeId ?? resolveId(draft.key)
      const merged = mergeData(draft, oldRecord, old, slots.get(id) ?? {})
      const frame = old?.frame ?? layout.nextFrame(draft.nodeType, groupId ? 80 : 0)
      const nextFrame = groupId ? { ...frame, parentId: groupId } : frame
      const node: CanvasNode = { id, createdBy: 'plan', data: merged.data, frame: nextFrame }
      rows.set(key, node)
      const output = oldRecord?.output
      nextRecords.set(key, { key, nodeId: id, documentId: item.identity.documentId, inputFingerprint: item.inputFingerprint, ...(merged.projectedPrompt !== undefined ? { projectedPrompt: merged.projectedPrompt } : {}), ...(output ? { output } : {}) })
      orphans.delete(id)
      return receipt(draft.key, node, oldRecord, old, merged.projectedPrompt, item.inputFingerprint, changedTargets.has(id))
    })
    return { identity: item.identity, inputFingerprint: item.inputFingerprint, ...(groupId ? { groupId } : {}), nodes: receipts }
  })
  const changes: PlanChange[] = []
  for (const [key, after] of nextRecords) {
    const before = recordsByKey.get(key)
    if (!isDeepStrictEqual(before, after)) changes.push({ key, before, after })
  }
  return { nodes: [...rows.values()], edges: [...edges.values()], changes, items, orphanNodeIds: [...orphans] }
}

/** Canvas nodes after a plan and its episode section are staged together. */
export interface PlanPlacement {
  readonly nodes: ReadonlyMap<NodeId, CanvasNode>
  readonly removed: readonly NodeId[]
  readonly sectionNodeId?: NodeId
}

/**
 * Places only the roots created by this plan. Nodes projected earlier keep the parent and position chosen on the canvas.
 * @param before - Confirmed snapshot.
 * @param projected - Plan projection against that snapshot.
 * @param section - Episode attribution, when the plan has one.
 * @param origin - Plan transaction origin.
 * @returns Final nodes, removed empty duplicates, and the section that holds the plan.
 */
export function placePlan(before: CanvasSnapshot, projected: PlanProjectionResult, section: InsertPlanInput['section'], origin: PlanOrigin): PlanPlacement {
  const nodes = new Map(before.nodes.map(node => [node.id, node]))
  const roots = projected.nodes.filter(node => !nodes.has(node.id) && !node.frame.parentId).map(node => node.id)
  const removed: NodeId[] = []
  function stage(ops: Parameters<typeof stageOperations>[1]): NodeId | undefined {
    const { writes, created } = stageOperations({ ...before, nodes: [...nodes.values()] }, ops, origin)
    for (const write of writes) {
      if (write.kind === 'write_node') nodes.set(write.node.id, write.node)
      else if (write.kind === 'remove_node') {
        nodes.delete(write.nodeId)
        removed.push(write.nodeId)
      }
    }
    return created.section
  }
  // Resolve the section first so that a new one sits beside existing content, not beyond the unplaced plan nodes.
  const sectionNodeId = section && (roots.length
    ? stage([{ op: 'ensure_section', section: section.target, title: section.title, tempId: 'section' }])
    : findSection(before.nodes, section.target)[0]?.id)
  for (const node of projected.nodes) nodes.set(node.id, node)
  if (sectionNodeId && roots.length) stage([{ op: 'insert_section_nodes', sectionId: sectionNodeId, nodeIds: roots }])
  return { nodes, removed, ...(sectionNodeId ? { sectionNodeId } : {}) }
}

export function planResult(canvasId: CanvasId, seq: number, projected: PlanProjectionResult, sectionNodeId?: NodeId): import('@hua/contracts').InsertPlanResult {
  return {
    canvasId: CanvasIdSchema.parse(canvasId), seq, items: [...projected.items], orphanNodeIds: [...projected.orphanNodeIds],
    ...(sectionNodeId ? { sectionNodeId } : {}),
  }
}

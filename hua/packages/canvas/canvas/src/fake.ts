/** 单画布的计划插入夹具，不接入 Y.Doc、流程或生成服务。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  InsertablePlanGraphSchema, PlanGraphSchema, planItemIdentityKey,
  type CanvasEdge, type CanvasNode, type NodeData, type NodeFrame, type NodeMediaSlots,
  type NodeMediaView, type PlanGraph, type PlanItem, type PlanNode, type PlanNodeKey, type PlanNodeReceipt,
} from '@hua/contracts'
import { newNodeId, type CanvasId, type NodeId } from '@hua/ids'
import { CanvasError } from './error.ts'
import type { CanvasMeta, CanvasOrigin, InsertPlanInput, PlanCanvasService, PlanOrigin } from './index.ts'
import { mapPlanInputs } from './plan-inputs.ts'
import { findSection } from './sections.ts'

/** 在计划调用之间模拟用户操作和已经成功的输出。 */
export interface FakePlanCanvas extends PlanCanvasService {
  /** 只记录实际写入的计划事务来源。 */
  readonly origins: readonly PlanOrigin[]
  /**
   * @param id - 回执中的画布节点 id。
   * @param edit - 用户移动、修改提示词或已有的输出版本与选择。
   */
  editNode(id: NodeId, edit: { frame?: NodeFrame; prompt?: string; mediaView?: NodeMediaView }): void
}

type Owner = Pick<CanvasMeta, 'id' | 'projectId'>

interface Projection {
  node: CanvasNode
  documentId: PlanItem['identity']['documentId']
  inputFingerprint: string
  projectedPrompt?: string
  output?: { inputFingerprint: string; prompt: string }
}

function checkPlan(owner: Owner, id: CanvasId, input: InsertPlanInput, origin: CanvasOrigin, fingerprint: () => string) {
  const { scope } = input
  const matches = scope.kind === 'project'
    ? scope.id === owner.projectId
    : owner.projectId === undefined && scope.id === owner.id
  if (!matches || id !== owner.id || input.canvasId !== id) {
    throw new CanvasError('Plan target outside authorized scope', 'HUA_CANVAS_FORBIDDEN')
  }
  if (origin.author !== 'plan' || !origin.planRunId.trim()) {
    throw new CanvasError('Missing plan origin', 'HUA_CANVAS_OP_INVALID')
  }
  if (input.expectedFingerprint !== fingerprint()) {
    throw new CanvasError('Review the changed canvas before inserting', 'HUA_CANVAS_FINGERPRINT_CONFLICT')
  }
  const result = InsertablePlanGraphSchema.safeParse(input.graph)
  if (!result.success) {
    if (PlanGraphSchema.safeParse(input.graph).success) {
      throw new CanvasError('Resolve blocked shots before inserting', 'HUA_CANVAS_PLAN_BLOCKED')
    }
    throw new CanvasError('Invalid plan graph', 'HUA_CANVAS_GRAPH_INVALID', { cause: result.error })
  }
  return result.data
}

function projectionKey(item: PlanItem, key?: PlanNodeKey): string {
  return JSON.stringify([planItemIdentityKey(item.identity), key])
}

function mergeData(draft: PlanNode, previous: Projection | undefined, mediaSlots: NodeMediaSlots): {
  data: NodeData
  projectedPrompt?: string
} {
  const { nodeType, title } = draft
  const old = previous?.node.data
  if (old && old.nodeType !== nodeType) {
    throw new CanvasError('Plan node key changed role', 'HUA_CANVAS_GRAPH_INVALID')
  }
  if (nodeType === 'text') return { data: { nodeType, title, text: draft.text } }
  const current = old && 'prompt' in old ? old : undefined
  const prior = previous?.projectedPrompt
  const edited = current && prior !== undefined && current.prompt !== prior
  return {
    projectedPrompt: edited ? prior : draft.prompt,
    data: {
      nodeType, title, model: draft.model, params: draft.params, mediaSlots,
      prompt: edited ? current.prompt : draft.prompt,
      mediaView: current?.mediaView ?? { versions: [] },
    },
  }
}

function receipt(key: PlanNodeKey, row: Projection, previous: Projection | undefined, edgesChanged: boolean): PlanNodeReceipt {
  const { id: nodeId, data } = row.node
  if (!previous) return { action: 'created', key, nodeId }
  const edited = 'prompt' in data && data.prompt !== row.projectedPrompt
  const staleOutput = row.output !== undefined && 'prompt' in data
    && (row.output.inputFingerprint !== row.inputFingerprint || row.output.prompt !== data.prompt)
  if (!edgesChanged && isDeepStrictEqual(previous.node, row.node)) {
    return { action: 'skipped', key, nodeId, staleOutput, skipReason: edited ? 'prompt_edited' : 'unchanged' }
  }
  return { action: 'updated', key, nodeId, staleOutput, ...(edited ? { skipReason: 'prompt_edited' } : {}) }
}

function project(graph: PlanGraph, previous: Map<string, Projection>, previousEdges: Map<string, CanvasEdge>) {
  const ids = new Map<PlanNodeKey, NodeId>()
  const documents = new Set(graph.items.map(item => item.identity.documentId))
  const orphans = new Set<NodeId>()
  const nodes = new Map<NodeId, CanvasNode>()
  for (const { node, documentId } of previous.values()) {
    nodes.set(node.id, node)
    if (documents.has(documentId)) orphans.add(node.id)
  }
  for (const item of graph.items) {
    for (const { key } of item.nodes) ids.set(key, previous.get(projectionKey(item, key))?.node.id ?? newNodeId())
  }
  function resolveId(key: PlanNodeKey): NodeId {
    const id = ids.get(key)
    if (!id) throw new CanvasError('Missing plan node mapping', 'HUA_CANVAS_GRAPH_INVALID')
    return id
  }
  const { slots, edges, changedTargets } = mapPlanInputs(graph, resolveId, nodes, previousEdges)
  const rows = new Map(previous)
  const items = graph.items.map(item => {
    const { identity, inputFingerprint, group } = item
    const groupKey = projectionKey(item)
    const groupId = group ? previous.get(groupKey)?.node.id ?? newNodeId() : undefined

    function put(key: string, id: NodeId, data: NodeData, parentId?: NodeId): Projection {
      const { position = { x: rows.size * 320, y: 0 }, size, parentId: kept } = previous.get(key)?.node.frame ?? {}
      const parent = parentId ?? kept
      const frame = { position, ...(size && { size }), ...(parent && { parentId: parent }) }
      const row: Projection = {
        node: { id, frame, data, createdBy: 'plan' }, documentId: identity.documentId, inputFingerprint,
      }
      rows.set(key, row)
      orphans.delete(id)
      return row
    }

    if (group && groupId) put(groupKey, groupId, { nodeType: group.containerType, title: group.title })
    const receipts = item.nodes.map(draft => {
      const key = projectionKey(item, draft.key)
      const id = resolveId(draft.key)
      const old = previous.get(key)
      const { data, projectedPrompt } = mergeData(draft, old, slots.get(id) ?? {})
      const row = put(key, id, data, groupId)
      if (projectedPrompt !== undefined) row.projectedPrompt = projectedPrompt
      if (old?.output) row.output = old.output
      return receipt(draft.key, row, old, changedTargets.has(id))
    })
    return { identity, inputFingerprint, ...(groupId && { groupId }), nodes: receipts }
  })
  return { rows, edges, items, orphanNodeIds: [...orphans] }
}

function nodesChanged(previous: ReadonlyMap<string, Projection>, next: ReadonlyMap<string, Projection>): boolean {
  if (previous.size !== next.size) return true
  for (const [key, { node }] of next) {
    if (!isDeepStrictEqual(previous.get(key)?.node, node)) return true
  }
  return false
}

/**
 * @param owner - 现有画布 id 和项目归属，未指定项目时视为独立画布。
 * @returns 隔离的计划插入服务及测试控制方法。
 */
export function createFakePlanCanvas(owner: Owner): FakePlanCanvas {
  let rows = new Map<string, Projection>()
  let edges = new Map<string, CanvasEdge>()
  const sections: CanvasNode[] = []
  let seq = 0
  const origins: PlanOrigin[] = []

  function read(id: CanvasId) {
    if (id !== owner.id) throw new CanvasError('Canvas not found', 'HUA_CANVAS_NOT_FOUND')
    return structuredClone({ id, seq, nodes: [...[...rows.values()].map(row => row.node), ...sections], edges: [...edges.values()] })
  }

  function fingerprint(id: CanvasId): string {
    const { nodes, edges } = read(id)
    nodes.sort((a, b) => a.id.localeCompare(b.id))
    edges.sort((a, b) => a.id.localeCompare(b.id))
    return createHash('sha256').update(JSON.stringify({ nodes, edges })).digest('hex')
  }

  return {
    read, fingerprint, origins,
    insertPlan(id, input, origin) {
      const graph = checkPlan(owner, id, input, origin, () => fingerprint(id))
      const next = project(graph, rows, edges)
      let holder = input.section && findSection(sections, input.section.target)[0]
      const roots = [...next.rows].filter(([key, { node }]) => !rows.has(key) && !node.frame.parentId)
      if (input.section && roots.length) {
        const { target: section, title } = input.section
        if (!holder) {
          holder = {
            id: newNodeId(), createdBy: 'plan', frame: { position: { x: 0, y: 0 } },
            data: { nodeType: 'node_group', title, config: { section } },
          }
          sections.push(holder)
        }
        for (const [, { node }] of roots) node.frame.parentId = holder.id
      }
      if (nodesChanged(rows, next.rows) || !isDeepStrictEqual(edges, next.edges)) {
        rows = next.rows
        edges = next.edges
        seq++
        origins.push({ ...origin })
      }
      return {
        canvasId: id, seq, items: next.items, orphanNodeIds: next.orphanNodeIds,
        ...(holder && { sectionNodeId: holder.id }),
      }
    },
    editNode(id, edit) {
      const row = [...rows.values()].find(entry => entry.node.id === id)
      if (!row) throw new CanvasError('Canvas node not found', 'HUA_CANVAS_NODE_NOT_FOUND')
      const { data } = row.node
      if ('prompt' in data) {
        if (edit.prompt !== undefined) data.prompt = edit.prompt
        if (edit.mediaView) {
          data.mediaView = structuredClone(edit.mediaView)
          if (data.mediaView.versions.length) row.output = { inputFingerprint: row.inputFingerprint, prompt: data.prompt }
          else delete row.output
        }
      } else if (edit.prompt !== undefined || edit.mediaView) {
        throw new CanvasError('Expected a generation node', 'HUA_CANVAS_OP_INVALID')
      }
      if (edit.frame) row.node.frame = structuredClone(edit.frame)
      seq++
    },
  }
}

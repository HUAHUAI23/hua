/** 先登记全图节点映射，再将计划绑定和跨镜依赖转换成画布槽位与边。 */
import type {
  CanvasEdge, CanvasNode, MediaSlotItem, MediaSlotName, NodeMediaSlots, PlanGraph, PlanNodeKey,
} from '@hua/contracts'
import { newEdgeId, newSlotItemId, type NodeId } from '@hua/ids'

/**
 * @param graph - 已通过整图插入校验的计划。
 * @param resolveId - 通过全图映射查找节点。
 * @param previous - 重投前的节点，按槽名和顺序复用槽位条目。
 * @param previousEdges - 仅替换本次投影节点的入边。
 * @returns 每个目标的媒体槽位、合并后的画布边和入边发生变化的节点。
 */
export function mapPlanInputs(
  graph: PlanGraph,
  resolveId: (key: PlanNodeKey) => NodeId,
  previous: ReadonlyMap<NodeId, CanvasNode>,
  previousEdges: ReadonlyMap<string, CanvasEdge>,
) {
  const targets = new Set(graph.items.flatMap(item => item.nodes.map(node => resolveId(node.key))))
  const edges = new Map([...previousEdges].filter(([, edge]) => !targets.has(edge.target)))
  const slots = new Map<NodeId, NodeMediaSlots>()

  function bind(target: NodeId, slot: MediaSlotName, item: Omit<MediaSlotItem, 'id'>) {
    const data = previous.get(target)?.data
    const old = data && 'mediaSlots' in data ? data.mediaSlots[slot]?.find(entry => entry.order === item.order) : undefined
    const id = old?.id ?? newSlotItemId()
    const inputs: NodeMediaSlots = slots.get(target) ?? {}
    const items = inputs[slot] ??= []
    items.push({ ...item, id })
    slots.set(target, inputs)
    return id
  }

  for (const item of graph.items) {
    for (const node of item.nodes) {
      if (node.nodeType === 'text') continue
      for (const { slot, order, required, mediaObjectId } of node.bindings) {
        bind(resolveId(node.key), slot, { order, required, source: { type: 'media_object', mediaObjectId } })
      }
    }
    for (const edge of item.edges) {
      const source = resolveId(edge.source)
      const target = resolveId(edge.target)
      const { kind } = edge
      if (kind === 'media') {
        const targetSlotItemId = bind(target, edge.targetSlot, {
          order: edge.order, required: true, source: { type: 'node_output', nodeId: source },
        })
        const key = JSON.stringify([kind, source, target, targetSlotItemId])
        edges.set(key, { id: previousEdges.get(key)?.id ?? newEdgeId(), kind, source, target, targetSlot: edge.targetSlot, targetSlotItemId })
      } else {
        const key = JSON.stringify([kind, source, target])
        edges.set(key, { id: previousEdges.get(key)?.id ?? newEdgeId(), kind, source, target })
      }
    }
  }
  // 接续和引用不写媒体槽位，不能仅靠节点字段判断其入边是否变化。
  const changedTargets = new Set<NodeId>()
  for (const [key, edge] of previousEdges) if (!edges.has(key)) changedTargets.add(edge.target)
  for (const [key, edge] of edges) if (!previousEdges.has(key)) changedTargets.add(edge.target)
  return { edges, slots, changedTargets }
}

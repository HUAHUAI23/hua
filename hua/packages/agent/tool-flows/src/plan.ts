/** 在审批前固定生成节点集合。引用边不触发下游运行。 */
import { collectGroupRunIds, type CanvasSnapshot } from '@hua/canvas'
import { NodeIdSchema, type CanvasNode } from '@hua/contracts'
import { FlowError, type FlowRunRequest } from '@hua/flows'
import type { NodeId } from '@hua/ids'

/** 单次运行的模型参数，由工具定义约束可用字段。 */
export interface RunArgs {
  downstream?: boolean
  userOverride?: boolean
  nodeId?: string
  groupId?: string
  memberIds?: readonly string[]
  until?: string
}

function invalid(): never {
  throw new FlowError('HUA_FLOW_TARGET_INVALID')
}

function parse(value: string | undefined) {
  const id = NodeIdSchema.safeParse(value)
  return id.success ? id.data : invalid()
}

function closure(root: NodeId, adjacency: ReadonlyMap<NodeId, Set<NodeId>>) {
  const ids = new Set([root])
  for (const id of ids) {
    for (const next of adjacency.get(id) ?? []) ids.add(next)
  }
  return ids
}

/**
 * @param snapshot - 当前画布快照。
 * @param args - 运行目标。
 * @param downstream - 是否从指定起点沿依赖运行。
 * @returns 交给 Flows 的目标及按依赖排序的审批成员。
 */
export function planRun(snapshot: CanvasSnapshot, args: RunArgs, downstream: boolean): {
  target: FlowRunRequest
  plan: { node: CanvasNode; inputs: NodeId[] }[]
} {
  const nodes = new Map(snapshot.nodes.filter(node => 'mediaView' in node.data).map(node => [node.id, node]))
  let target: FlowRunRequest
  let members: Set<NodeId>
  if (args.groupId !== undefined) {
    if (downstream || args.nodeId !== undefined || args.until !== undefined) invalid()
    const groupId = parse(args.groupId)
    const group = snapshot.nodes.find(node => node.id === groupId)
    const available = group?.data.nodeType === 'flow_group'
      ? [...nodes.values()].filter(node => node.frame.parentId === groupId).map(node => node.id)
      : collectGroupRunIds(snapshot.nodes, groupId)
    const requested = args.memberIds?.map(parse)
    const selected = new Set(requested ?? available)
    members = new Set(available.filter(id => selected.has(id)))
    if (!members.size || members.size !== (requested ?? available).length) invalid()
    target = { groupId, ...(requested && { memberIds: requested }) }
  } else {
    if (args.memberIds !== undefined || (!downstream && args.until !== undefined)) invalid()
    const nodeId = parse(args.nodeId)
    if (!nodes.has(nodeId)) invalid()
    target = { nodeId }
    members = new Set([nodeId])
  }

  const incoming = new Map<NodeId, Set<NodeId>>()
  const outgoing = new Map<NodeId, Set<NodeId>>()
  for (const id of nodes.keys()) {
    incoming.set(id, new Set())
    outgoing.set(id, new Set())
  }
  for (const { source, target, kind } of snapshot.edges) {
    if (kind === 'reference' || !nodes.has(source) || !nodes.has(target)) continue
    incoming.get(target)?.add(source)
    outgoing.get(source)?.add(target)
  }
  if (downstream && 'nodeId' in target) members = closure(target.nodeId, outgoing)
  const predecessors = new Map([...members].map(id => [id, [...incoming.get(id) ?? invalid()].filter(pred => members.has(pred))]))
  const degrees = new Map([...predecessors].map(([id, inputs]) => [id, inputs.length]))
  const order = [...members].filter(id => !degrees.get(id))
  for (const id of order) {
    for (const next of outgoing.get(id) ?? invalid()) {
      if (!members.has(next)) continue
      const pending = (degrees.get(next) ?? invalid()) - 1
      degrees.set(next, pending)
      if (!pending) order.push(next)
    }
  }
  if (order.length !== members.size) throw new FlowError('HUA_FLOW_CYCLE_DETECTED')
  if (args.until !== undefined) {
    const until = parse(args.until)
    if (!members.has(until)) invalid()
    const needed = closure(until, incoming)
    members = new Set(order.filter(id => needed.has(id)))
  }
  const plan = order.filter(id => members.has(id)).map(id => ({ node: nodes.get(id) ?? invalid(), inputs: predecessors.get(id) ?? invalid() }))
  return { target, plan }
}

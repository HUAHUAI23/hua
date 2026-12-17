/** Execution dependencies are fixed when the group is accepted. */
import type { CanvasSnapshot } from '@hua/canvas'
import type { NodeId } from '@hua/ids'
import { FlowError } from './contract.ts'

/** A billable member and the other members whose results it awaits. */
export interface FlowMember {
  readonly nodeId: NodeId
  readonly predecessors: readonly NodeId[]
}

interface Vertex {
  nodeId: NodeId
  predecessors: Set<NodeId>
  successors: Vertex[]
  pending: number
}

/**
 * @param snapshot - Canvas at the time of invocation.
 * @param groupId - Flow group containing image or video generators.
 * @returns Members in topological order, with canvas order breaking ties among roots.
 * @throws FlowError before submission if the target is invalid or any component contains a cycle.
 */
export function planGroup(snapshot: CanvasSnapshot, groupId: NodeId): FlowMember[] {
  if (!snapshot.nodes.some(node => node.id === groupId && node.data.nodeType === 'flow_group')) {
    throw new FlowError('HUA_FLOW_TARGET_INVALID')
  }
  const members = new Map<NodeId, Vertex>()
  for (const { id, frame, data } of snapshot.nodes) {
    if (frame.parentId === groupId && 'mediaView' in data) {
      members.set(id, { nodeId: id, predecessors: new Set(), successors: [], pending: 0 })
    }
  }
  if (!members.size) throw new FlowError('HUA_FLOW_TARGET_INVALID')

  for (const { kind, source, target } of snapshot.edges) {
    if (kind === 'reference') continue
    const from = members.get(source)
    const to = members.get(target)
    // Multiple input slots can read the same generator.
    if (!from || !to || to.predecessors.has(source)) continue
    from.successors.push(to)
    to.predecessors.add(source)
    to.pending++
  }

  const ready = [...members.values()].filter(member => !member.pending)
  const plan: FlowMember[] = []
  for (const member of ready) {
    plan.push({ nodeId: member.nodeId, predecessors: [...member.predecessors] })
    for (const successor of member.successors) {
      if (--successor.pending === 0) ready.push(successor)
    }
  }
  if (plan.length !== members.size) throw new FlowError('HUA_FLOW_CYCLE_DETECTED')
  return plan
}

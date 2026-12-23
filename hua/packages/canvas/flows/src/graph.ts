/** Execution dependencies are fixed when the group is accepted. */
import { collectSectionRunIds, type CanvasSnapshot } from '@hua/canvas'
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

/** A stale or malformed selection must never expand to a whole-group run. */
export function selectGroupMembers(available: readonly NodeId[], requested?: readonly NodeId[]): readonly NodeId[] {
  const selected = new Set(requested ?? available)
  const members = available.filter(id => selected.has(id))
  if (!members.length || members.length !== selected.size || (requested && requested.length !== selected.size)) {
    throw new FlowError('HUA_FLOW_TARGET_INVALID')
  }
  return members
}

/**
 * @param snapshot - Canvas at the time of invocation.
 * @param groupId - Flow group containing generators, or a managed section whose nested groups share one plan.
 * @param memberIds - Explicit subset, or all generators when omitted.
 * @returns Members in topological order, with canvas order breaking ties among roots.
 * @throws FlowError before submission if the target is invalid or any component contains a cycle.
 */
export function planGroup(snapshot: CanvasSnapshot, groupId: NodeId, memberIds?: readonly NodeId[]): FlowMember[] {
  const isFlow = snapshot.nodes.some(node => node.id === groupId && node.data.nodeType === 'flow_group')
  // Ordinary node groups yield no section members and are rejected by selectGroupMembers.
  const available = isFlow
    ? snapshot.nodes.filter(node => node.frame.parentId === groupId && 'mediaView' in node.data).map(node => node.id)
    : collectSectionRunIds(snapshot.nodes, groupId)
  const members = new Map<NodeId, Vertex>()
  for (const id of selectGroupMembers(available, memberIds)) {
    members.set(id, { nodeId: id, predecessors: new Set(), successors: [], pending: 0 })
  }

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

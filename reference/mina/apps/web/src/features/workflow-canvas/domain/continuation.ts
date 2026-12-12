import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

/**
 * Continuations (docs/design/agent-plaza/36–38): a video node whose slot reads the current last frame of
 * another video node. The platform holds a continuation until that node has finished any render under way.
 */
export const continuationSourceOf = (node: WorkflowCanvasNode | undefined): string | undefined => {
  if (node?.data.nodeType !== 'video_generation') return undefined
  for (const items of Object.values(node.data.mediaSlots ?? {})) {
    const item = items?.find(entry => entry.source.type === 'node_output' && entry.source.resolve === 'current_media' && entry.source.selector?.role === 'last_frame')
    if (item?.source.type === 'node_output') return item.source.nodeId
  }
  return undefined
}

/** The video nodes that continue `nodeId`, then those that continue them, in chain order. */
export const continuationsOf = (nodes: readonly WorkflowCanvasNode[], nodeId: string): WorkflowCanvasNode[] => {
  const chain: WorkflowCanvasNode[] = []
  const seen = new Set([nodeId])
  for (let frontier = [nodeId]; frontier.length;) {
    const next = nodes.filter(node => !seen.has(node.id) && frontier.includes(continuationSourceOf(node) ?? ''))
    next.forEach(node => { seen.add(node.id); chain.push(node) })
    frontier = next.map(node => node.id)
  }
  return chain
}

const within = (nodeId: string, ancestorId: string, nodeMap: ReadonlyMap<string, WorkflowCanvasNode>): boolean => {
  const seen = new Set<string>()
  for (let current = nodeMap.get(nodeId); current && !seen.has(current.id); current = current.parentId ? nodeMap.get(current.parentId) : undefined) {
    if (current.id === ancestorId) return true
    seen.add(current.id)
  }
  return false
}

/**
 * Run targets created together: each target that holds a continuation is created after the target holding the
 * node it continues, so that node's render is under way (and waited for) when the continuation's run starts.
 */
export const continuationRunOrder = (nodes: readonly WorkflowCanvasNode[], targets: readonly string[]): Map<string, string> => {
  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  const targetOf = (nodeId: string) => targets.find(target => within(nodeId, target, nodeMap))
  const after = new Map<string, string>()
  for (const node of nodes) {
    const source = continuationSourceOf(node)
    const target = targetOf(node.id)
    const sourceTarget = source ? targetOf(source) : undefined
    if (target && sourceTarget && sourceTarget !== target && !after.has(target)) after.set(target, sourceTarget)
  }
  // A cycle has no first target: its links are dropped and its targets start together.
  const inCycle = new Set<string>()
  for (const start of after.keys()) {
    const path: string[] = []
    for (let current: string | undefined = start; current; current = after.get(current)) {
      const at = path.indexOf(current)
      if (at >= 0) { path.slice(at).forEach(target => inCycle.add(target)); break }
      path.push(current)
    }
  }
  inCycle.forEach(target => after.delete(target))
  return after
}

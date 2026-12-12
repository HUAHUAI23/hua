import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'

/**
 * Mark dependent images that have no runnable source. Check the whole plan so
 * fan-out completion order and source-item order do not affect the result.
 */
export const blockMissingPlanDependencies = <T extends { item: PlanItem }>(candidates: readonly T[]): T[] => {
  const owners = new Map(candidates.flatMap(({ item }) => item.nodes.map(node => [node.key, item] as const)))
  type Problem = { sourceNodeKey: string; cycle?: boolean }
  const problems = new Map<string, Problem>(), visited = new Set<string>(), visiting = new Set<string>()
  const nodes = new Map(candidates.flatMap(({ item }) => item.nodes.map(node => [node.key, node] as const)))
  const nodePath = new Set<string>(), checkedNodes = new Set<string>()
  const hasCycle = (key: string): boolean => {
    if (nodePath.has(key)) return true
    if (checkedNodes.has(key)) return false
    nodePath.add(key)
    const cyclic = nodes.get(key)?.mediaSlots.some(slot => slot.source.type === 'plan_node_output' && hasCycle(slot.source.nodeKey)) ?? false
    nodePath.delete(key); checkedNodes.add(key)
    return cyclic
  }
  // Resolve items rather than only node existence: an item's source can itself
  // be blocked. Preserve all paid prompts, including those awaiting a source.
  const resolve = (item: PlanItem): boolean => {
    if (item.status === 'failed' || problems.has(item.key)) return false
    if (visited.has(item.key)) return true
    if (visiting.has(item.key)) return false
    visiting.add(item.key)
    for (const node of item.nodes) {
      if (hasCycle(node.key)) { problems.set(item.key, { sourceNodeKey: node.key, cycle: true }); break }
      for (const slot of node.mediaSlots) {
        if (slot.source.type !== 'plan_node_output') continue
        const owner = owners.get(slot.source.nodeKey)
        if (!owner || (owner !== item && !resolve(owner))) {
          problems.set(item.key, { sourceNodeKey: slot.source.nodeKey }); break
        }
      }
      if (problems.has(item.key)) break
    }
    visiting.delete(item.key); visited.add(item.key)
    return !problems.has(item.key)
  }
  candidates.forEach(({ item }) => resolve(item))
  return candidates.map(entry => {
    const missing = problems.get(entry.item.key)
    if (!missing) return entry
    return {
      ...entry,
      // Preserve the generated prompt for repair, but do not put a broken edge
      // on the canvas where the run would fail later with no useful target.
      item: {
        ...entry.item,
        status: 'failed',
        report: { ...entry.item.report, issues: [...entry.item.report.issues, {
          code: missing.cycle ? 'plan_dependency_cycle' : 'variant_source_plan_missing',
          message: missing.cycle ? 'The image plan contains a circular source dependency.' : 'The inherited image node could not be planned, so this dependent variant is waiting for its source.',
          params: { sourceNodeKey: missing.sourceNodeKey },
          severity: 'error',
        }] },
      },
    }
  })
}

/** Compile a mixed canvas selection into non-overlapping workflow-run targets. */
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

type ExecutableNode = WorkflowCanvasNode & {
  data: Extract<WorkflowCanvasNode['data'], { nodeType: 'image_generation' | 'video_generation' }>
}

const isExecutable = (node: WorkflowCanvasNode): node is ExecutableNode =>
  node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation'

const dependencyIds = (node: WorkflowCanvasNode): string[] => {
  if (!isExecutable(node)) {
    return []
  }
  return Object.values(node.data.mediaSlots ?? {})
    .flat()
    .flatMap((item) => item.source.type === 'node_output' ? [item.source.nodeId] : [])
}

const parentChain = (
  nodeId: string,
  nodeMap: ReadonlyMap<string, WorkflowCanvasNode>,
): WorkflowCanvasNode[] => {
  const ancestors: WorkflowCanvasNode[] = []
  let current = nodeMap.get(nodeId)
  while (current?.parentId) {
    const parent = nodeMap.get(current.parentId)
    if (!parent) {
      break
    }
    ancestors.push(parent)
    current = parent
  }
  return ancestors
}

const nearestFlowGroupId = (
  nodeId: string,
  nodeMap: ReadonlyMap<string, WorkflowCanvasNode>,
): string | undefined => parentChain(nodeId, nodeMap)
  .find((ancestor) => ancestor.data.nodeType === 'flow_group')?.id

const hasSelectedFlowGroupAncestor = (
  nodeId: string,
  selectedFlowGroupIds: ReadonlySet<string>,
  nodeMap: ReadonlyMap<string, WorkflowCanvasNode>,
): boolean => parentChain(nodeId, nodeMap).some((ancestor) => selectedFlowGroupIds.has(ancestor.id))

const hasSelectedAncestorOfType = (
  nodeId: string,
  selectedIds: ReadonlySet<string>,
  nodeMap: ReadonlyMap<string, WorkflowCanvasNode>,
  nodeType: 'node_group' | 'flow_group',
): boolean => parentChain(nodeId, nodeMap)
  .some((ancestor) => ancestor.data.nodeType === nodeType && selectedIds.has(ancestor.id))

const upstreamClosure = (
  nodeId: string,
  nodeMap: ReadonlyMap<string, WorkflowCanvasNode>,
): ReadonlySet<string> => {
  const closure = new Set<string>()
  const visit = (currentId: string) => {
    const current = nodeMap.get(currentId)
    if (!current || closure.has(currentId)) {
      return
    }
    closure.add(currentId)
    for (const dependencyId of dependencyIds(current)) {
      visit(dependencyId)
    }
  }
  visit(nodeId)
  closure.delete(nodeId)
  return closure
}

export const compileSelectionRunTargets = (
  nodes: readonly WorkflowCanvasNode[],
  selectedNodeIds: readonly string[],
): string[] => {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  const selectedIds = new Set(selectedNodeIds.filter((id) => nodeMap.has(id)))
  // A whole asset section is one DAG, so shared upstream identities are scheduled
  // once even when several independently displayed scene groups reference them.
  const assetSections = new Set(nodes.filter(node => selectedIds.has(node.id) && node.data.nodeType === 'node_group'
    && node.data.config.section?.kind === 'episode_assets').map(node => node.id))
  const selectedFlowGroupIds = new Set(
    nodes
      .filter((node) => selectedIds.has(node.id) && node.data.nodeType === 'flow_group')
      .map((node) => node.id),
  )
  const selectedNodeGroupIds = new Set(
    nodes
      .filter((node) => selectedIds.has(node.id) && node.data.nodeType === 'node_group')
      .map((node) => node.id),
  )

  const expandedIds = new Set(selectedIds)
  for (const node of nodes) {
    if (!isExecutable(node) || !hasSelectedAncestorOfType(node.id, selectedNodeGroupIds, nodeMap, 'node_group')) {
      continue
    }
    expandedIds.add(node.id)
  }

  const candidates = nodes.filter((node) => {
    if (!expandedIds.has(node.id)) {
      return false
    }
    if (parentChain(node.id, nodeMap).some(parent => assetSections.has(parent.id))) return false
    if (assetSections.has(node.id)) return true
    if (node.data.nodeType === 'flow_group') {
      // Nested selected flow groups are covered by their selected ancestor.
      return !parentChain(node.id, nodeMap).some((ancestor) => selectedFlowGroupIds.has(ancestor.id))
    }
    if (!isExecutable(node)) {
      return false
    }
    return !hasSelectedFlowGroupAncestor(node.id, selectedFlowGroupIds, nodeMap)
  })

  const candidateIds = new Set(candidates.map((node) => node.id))
  const redundantUpstreamIds = new Set<string>()
  for (const node of candidates) {
    if (!isExecutable(node)) {
      continue
    }
    const executionScope = nearestFlowGroupId(node.id, nodeMap)
    if (!executionScope) {
      // Isolated nodes outside a flow group cannot be scheduled as one DAG;
      // preserve each explicit target rather than changing their run semantics.
      continue
    }
    for (const upstreamId of upstreamClosure(node.id, nodeMap)) {
      if (
        candidateIds.has(upstreamId) &&
        nearestFlowGroupId(upstreamId, nodeMap) === executionScope
      ) {
        redundantUpstreamIds.add(upstreamId)
      }
    }
  }

  return candidates
    .filter((node) => !redundantUpstreamIds.has(node.id))
    .map((node) => node.id)
}

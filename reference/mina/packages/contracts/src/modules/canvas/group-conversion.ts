import type { MediaSlotName, NodeOutputSelector } from '../media/media.schemas'
import type { WorkflowCanvasNode } from './canvas.schemas'

export type WorkflowGroupNodeType = Extract<WorkflowCanvasNode['data']['nodeType'], 'flow_group' | 'node_group'>

export const defaultSelectorForMediaSlot = (
  slot: MediaSlotName,
): NodeOutputSelector => {
  if (slot === 'referenceVideos') {
    return { resourceKind: 'video', role: 'generated_video', index: 0 }
  }
  if (slot === 'lastFrame') {
    return { resourceKind: 'image', role: 'last_frame', index: 0 }
  }
  if (slot === 'firstFrame') {
    return { resourceKind: 'image', role: 'first_frame', index: 0 }
  }
  return { resourceKind: 'image', role: 'generated_image', index: 0 }
}

export const workflowGroupNodeTypes = ['flow_group', 'node_group'] as const

export const isWorkflowGroupNode = (
  node: WorkflowCanvasNode | undefined,
): node is WorkflowCanvasNode & { data: Extract<WorkflowCanvasNode['data'], { nodeType: WorkflowGroupNodeType }> } =>
  node?.data.nodeType === 'flow_group' || node?.data.nodeType === 'node_group'

export const isWorkflowGroupNodeType = (
  nodeType: WorkflowCanvasNode['data']['nodeType'],
): nodeType is WorkflowGroupNodeType =>
  nodeType === 'flow_group' || nodeType === 'node_group'

export const isWorkflowSectionNode = (node: WorkflowCanvasNode | undefined): boolean =>
  node?.data.nodeType === 'node_group' && Boolean(node.data.config.section)

export const canParentWorkflowGroup = (
  childType: WorkflowCanvasNode['data']['nodeType'],
  parentType: WorkflowCanvasNode['data']['nodeType'] | undefined,
  parentIsSection = false,
): boolean => {
  if (!isWorkflowGroupNodeType(childType) || parentType === undefined) {
    return true
  }
  // Production sections organize the canvas independently of their children's
  // execution modes. Ordinary node groups retain the existing nesting rules.
  return parentType === 'node_group' && (childType === 'flow_group' || parentIsSection)
}

export const canConvertWorkflowGroupNodeType = (
  nodes: readonly WorkflowCanvasNode[],
  groupNodeId: string,
  targetType: WorkflowGroupNodeType,
): boolean => {
  const group = nodes.find((node) => node.id === groupNodeId)
  if (!isWorkflowGroupNode(group) || isWorkflowSectionNode(group) || group.data.nodeType === targetType) {
    return false
  }
  const parent = group.parentId ? nodes.find((node) => node.id === group.parentId) : undefined
  if (group.parentId && !parent) {
    return false
  }
  return canParentWorkflowGroup(targetType, parent?.data.nodeType, isWorkflowSectionNode(parent)) &&
    !nodes.some((node) => node.parentId === groupNodeId && !canParentWorkflowGroup(node.data.nodeType, targetType))
}

export const isDescendantOfWorkflowNode = (
  nodeId: string,
  ancestorId: string,
  nodeMap: Map<string, WorkflowCanvasNode>,
): boolean => {
  let current = nodeMap.get(nodeId)
  while (current?.parentId) {
    if (current.parentId === ancestorId) {
      return true
    }
    current = nodeMap.get(current.parentId)
  }
  return false
}

/** Asset groups are visual identities. Their dependency closure may span sibling identities,
 * but never another episode section, an ordinary flow or a shot flow. */
export function isAssetFlowConnection(sourceId: string, targetId: string, nodeMap: ReadonlyMap<string, WorkflowCanvasNode>): boolean {
  const scope = (id: string): { group: string; container: string | undefined } | undefined => {
    const node = nodeMap.get(id)
    if (node?.data.nodeType !== 'image_generation') return
    const assetId = node.data.config.assetBinding?.storyAssetId ?? node.data.config.planItemRef?.storyAssetId
    if (!assetId) return
    let parent = node.parentId ? nodeMap.get(node.parentId) : undefined
    const visited = new Set<string>([id])
    let group: string | undefined
    let container: string | undefined
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id)
      if (parent.data.nodeType === 'flow_group') {
        if (group || parent.data.config.origin || !parent.data.config.assetIds?.includes(assetId)) return
        group = parent.id
      }
      if (parent.data.nodeType === 'node_group') {
        if (parent.data.config.section?.kind === 'episode_shots') return
        container ??= parent.id
      }
      if (parent.parentId && !nodeMap.has(parent.parentId)) return
      parent = parent.parentId ? nodeMap.get(parent.parentId) : undefined
    }
    if (parent || !group) return
    return { group, container }
  }
  const source = scope(sourceId)
  const target = scope(targetId)
  return Boolean(source && target && source.container === target.container)
}

/** Ordinary flows stay isolated; asset references share a validated dependency closure. */
export const normalizeWorkflowMediaSourceScopes = (
  nodes: readonly WorkflowCanvasNode[],
): WorkflowCanvasNode[] => {
  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  const scopes = new Map<string, string | undefined>()
  const flowScope = (nodeId: string): string | undefined => {
    if (scopes.has(nodeId)) return scopes.get(nodeId)
    const visited = new Set<string>([nodeId])
    let current = nodeMap.get(nodeId)
    while (current?.parentId && !visited.has(current.parentId)) {
      visited.add(current.parentId)
      current = nodeMap.get(current.parentId)
      if (current?.data.nodeType === 'flow_group') {
        scopes.set(nodeId, current.id)
        return current.id
      }
    }
    scopes.set(nodeId, undefined)
    return undefined
  }
  return nodes.map(node => {
    if ((node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') || !node.data.mediaSlots) return node
    const targetScope = flowScope(node.id)
    let changed = false
    const mediaSlots = Object.fromEntries(Object.entries(node.data.mediaSlots).map(([slot, items]) => [slot, items.map(item => {
      if (item.source.type !== 'node_output' || item.source.resolve !== 'run_output'
        || (targetScope && targetScope === flowScope(item.source.nodeId))
        || isAssetFlowConnection(item.source.nodeId, node.id, nodeMap)) return item
      changed = true
      return { ...item, source: { type: 'node_output' as const, nodeId: item.source.nodeId, resolve: 'current_media' as const } }
    })]))
    return changed ? { ...node, data: { ...node.data, mediaSlots } } : node
  })
}

const convertNodeMediaSlotSources = (
  node: WorkflowCanvasNode,
  groupNodeId: string,
  nodeMap: Map<string, WorkflowCanvasNode>,
  targetType: WorkflowGroupNodeType,
): WorkflowCanvasNode => {
  if (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') {
    return node
  }
  if (!node.data.mediaSlots) {
    return node
  }

  return {
    ...node,
    data: {
      ...node.data,
      mediaSlots: Object.fromEntries(
        Object.entries(node.data.mediaSlots).map(([slot, items]) => [
          slot,
          items.map((item) => {
            if (item.source.type !== 'node_output') {
              return item
            }
            const sourceInGroup = isDescendantOfWorkflowNode(item.source.nodeId, groupNodeId, nodeMap)
            if (targetType === 'node_group' && item.source.resolve === 'run_output') {
              return {
                ...item,
                source: {
                  type: 'node_output' as const,
                  nodeId: item.source.nodeId,
                  resolve: 'current_media' as const,
                },
              }
            }
            if (targetType === 'flow_group' && item.source.resolve === 'current_media' && sourceInGroup) {
              return {
                ...item,
                source: {
                  type: 'node_output' as const,
                  nodeId: item.source.nodeId,
                  resolve: 'run_output' as const,
                  selector: defaultSelectorForMediaSlot(slot as MediaSlotName),
                },
              }
            }
            return item
          }),
        ]),
      ),
    },
  }
}

export const convertWorkflowGroupNodeType = (
  nodes: readonly WorkflowCanvasNode[],
  groupNodeId: string,
  targetType: WorkflowGroupNodeType,
): WorkflowCanvasNode[] => {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  return nodes.map((node) => {
    if (node.id === groupNodeId && isWorkflowGroupNode(node)) {
      return {
        ...node,
        type: targetType,
        data: {
          nodeType: targetType,
          title: node.data.title,
          config: node.data.config,
        },
      }
    }

    if (isDescendantOfWorkflowNode(node.id, groupNodeId, nodeMap)) {
      return convertNodeMediaSlotSources(node, groupNodeId, nodeMap, targetType)
    }

    return node
  })
}

export const downgradeFlowGroupToNodeGroup = (
  nodes: readonly WorkflowCanvasNode[],
  flowGroupNodeId: string,
): WorkflowCanvasNode[] =>
  convertWorkflowGroupNodeType(nodes, flowGroupNodeId, 'node_group')

export const upgradeNodeGroupToFlowGroup = (
  nodes: readonly WorkflowCanvasNode[],
  nodeGroupNodeId: string,
): WorkflowCanvasNode[] =>
  convertWorkflowGroupNodeType(nodes, nodeGroupNodeId, 'flow_group')

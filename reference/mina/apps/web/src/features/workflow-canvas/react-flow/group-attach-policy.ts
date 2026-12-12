import { getWorkflowNodeBounds } from '../domain/canvas-node-geometry'
import type { WorkflowFlowNode } from '../domain/flow-types'
import { canParentWorkflowGroup } from '@mina/contracts/modules/canvas/group-conversion'

const GROUP_ATTACH_LEADING_TOLERANCE = 24

const isGroupFlowNode = (node: WorkflowFlowNode | undefined): boolean =>
  node?.type === 'flow_group' || node?.type === 'node_group'

const boundsOverlapRatio = (
  left: ReturnType<typeof getWorkflowNodeBounds>,
  right: ReturnType<typeof getWorkflowNodeBounds>,
): number => {
  const overlapWidth = Math.max(0, Math.min(left.right, right.right) - Math.max(left.left, right.left))
  const overlapHeight = Math.max(0, Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top))
  const overlapArea = overlapWidth * overlapHeight
  const leftArea = left.width * left.height
  return leftArea > 0 ? overlapArea / leftArea : 0
}

export const absoluteFlowNodePosition = (
  node: WorkflowFlowNode,
  nodeMap: ReadonlyMap<string, WorkflowFlowNode>,
): { x: number; y: number } => {
  let current: WorkflowFlowNode | undefined = node
  let x = current.position.x
  let y = current.position.y
  while (current.parentId) {
    const parent = nodeMap.get(current.parentId)
    if (!parent) {
      break
    }
    x += parent.position.x
    y += parent.position.y
    current = parent
  }
  return { x, y }
}

export const resolveGroupAttachTargetForNode = (
  node: WorkflowFlowNode,
  nodes: readonly WorkflowFlowNode[],
): WorkflowFlowNode | undefined => {
  const nodeMap = new Map(nodes.map((candidate) => [candidate.id, candidate]))
  if (node.data.nodeType === 'node_group' && node.data.section) {
    return undefined
  }
  const smallestGroupFirst = (left: WorkflowFlowNode, right: WorkflowFlowNode): number => {
    const leftSize = getWorkflowNodeBounds(left, absoluteFlowNodePosition(left, nodeMap))
    const rightSize = getWorkflowNodeBounds(right, absoluteFlowNodePosition(right, nodeMap))
    return leftSize.width * leftSize.height - rightSize.width * rightSize.height
  }
  if (isGroupFlowNode(node)) {
    const target = nodes
      .filter((candidate) => !candidate.hidden && candidate.type === 'node_group' && candidate.id !== node.id)
      .sort(smallestGroupFirst)
      .find((candidate) => {
        const groupBounds = getWorkflowNodeBounds(candidate, absoluteFlowNodePosition(candidate, nodeMap))
        const nodeBounds = getWorkflowNodeBounds(node, absoluteFlowNodePosition(node, nodeMap))
        return canParentWorkflowGroup(node.data.nodeType, candidate.data.nodeType,
          candidate.data.nodeType === 'node_group' && Boolean(candidate.data.section)) &&
          !(node.data.nodeType === 'flow_group' && node.data.shotGroup &&
            candidate.data.nodeType === 'node_group' && candidate.data.section?.kind === 'episode_assets') &&
          ((nodeBounds.left + nodeBounds.right) / 2 >= groupBounds.left) &&
          ((nodeBounds.left + nodeBounds.right) / 2 <= groupBounds.right) &&
          ((nodeBounds.top + nodeBounds.bottom) / 2 >= groupBounds.top) &&
          ((nodeBounds.top + nodeBounds.bottom) / 2 <= groupBounds.bottom)
      })
    // Consider the current parent before its ancestors. Staying inside it is
    // a frame edit, not an attachment (which would be rejected as a no-op).
    return target?.id === node.parentId ? undefined : target
  }
  const nodeBounds = getWorkflowNodeBounds(node, absoluteFlowNodePosition(node, nodeMap))
  const target = nodes
    .filter((candidate) => !candidate.hidden && isGroupFlowNode(candidate) && candidate.id !== node.id)
    .filter((candidate) => node.data.nodeType !== 'image_generation' || !node.data.assetVariant ||
      candidate.data.nodeType === 'node_group' && candidate.data.section?.kind === 'episode_assets')
    .filter((candidate) => node.data.nodeType !== 'video_generation' || !node.data.shotVideo ||
      candidate.data.nodeType !== 'node_group' || candidate.data.section?.kind !== 'episode_assets')
    .sort(smallestGroupFirst)
    .find((candidate) => {
      const groupBounds = getWorkflowNodeBounds(candidate, absoluteFlowNodePosition(candidate, nodeMap))
      const centerX = (nodeBounds.left + nodeBounds.right) / 2
      const centerY = (nodeBounds.top + nodeBounds.bottom) / 2
      const centerInsideGroup = (
        centerX >= groupBounds.left &&
        centerX <= groupBounds.right &&
        centerY >= groupBounds.top &&
        centerY <= groupBounds.bottom
      )
      return (
        centerInsideGroup ||
        (
          boundsOverlapRatio(nodeBounds, groupBounds) >= 0.32 &&
          nodeBounds.left >= groupBounds.left - GROUP_ATTACH_LEADING_TOLERANCE &&
          nodeBounds.top >= groupBounds.top - GROUP_ATTACH_LEADING_TOLERANCE
        )
      )
    })
  return target?.id === node.parentId ? undefined : target
}

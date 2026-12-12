// 为手工和批量插入寻找同级空位，保留已有节点的手工布局。
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { canParentWorkflowGroup, isWorkflowGroupNode, isWorkflowSectionNode } from '@mina/contracts/modules/canvas/group-conversion'

import { getAbsoluteWorkflowNodePosition, getWorkflowNodeSize, type CanvasNodeSize } from './canvas-node-geometry'
import { SECTION_GAP_X, SECTION_GAP_Y, SECTION_HEADER_Y, SECTION_PADDING_X, SECTION_ROW_MAX_WIDTH } from './section-layout'

type Position = WorkflowCanvasNode['position']
type PlacementObstacle = CanvasNodeSize & { position: Position }

export const findFreeNodePosition = (
  size: CanvasNodeSize,
  obstacles: readonly PlacementObstacle[],
  origin: Position,
): Position => {
  let x = origin.x
  let y = origin.y
  const right = origin.x + Math.max(SECTION_ROW_MAX_WIDTH, size.width)
  // 每次冲突越过一个障碍的右边或下边；有限障碍不会使搜索停滞。
  while (true) {
    const collisions = obstacles.filter((obstacle) =>
      x < obstacle.position.x + obstacle.width + SECTION_GAP_X &&
      x + size.width + SECTION_GAP_X > obstacle.position.x &&
      y < obstacle.position.y + obstacle.height + SECTION_GAP_Y &&
      y + size.height + SECTION_GAP_Y > obstacle.position.y)
    if (collisions.length === 0) return { x, y }
    x = Math.max(...collisions.map((obstacle) => obstacle.position.x + obstacle.width + SECTION_GAP_X))
    if (x + size.width > right) {
      x = origin.x
      y = Math.min(...obstacles
        .map((obstacle) => obstacle.position.y + obstacle.height + SECTION_GAP_Y)
        .filter((bottom) => bottom > y))
    }
  }
}

export const placementObstacles = (nodes: readonly WorkflowCanvasNode[]): PlacementObstacle[] =>
  nodes.map((node) => ({ ...getWorkflowNodeSize(node), position: node.position }))

export const resolveInsertionParent = (
  nodes: readonly WorkflowCanvasNode[],
  requestedParentId?: string,
  focusedSectionNodeId?: string,
): WorkflowCanvasNode | undefined => {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  const requested = requestedParentId ? nodeMap.get(requestedParentId) : undefined
  const focused = focusedSectionNodeId ? nodeMap.get(focusedSectionNodeId) : undefined
  if (!isWorkflowGroupNode(focused)) return isWorkflowGroupNode(requested) ? requested : undefined
  let ancestor = requested
  while (ancestor) {
    if (ancestor.id === focused.id) return isWorkflowGroupNode(requested) ? requested : focused
    ancestor = ancestor.parentId ? nodeMap.get(ancestor.parentId) : undefined
  }
  return focused
}

export const placeInsertedNode = (
  node: WorkflowCanvasNode,
  nodes: readonly WorkflowCanvasNode[],
  options: { parentId?: string | undefined; position?: Position | undefined; focusedSectionNodeId?: string | undefined } = {},
): WorkflowCanvasNode => {
  const parent = resolveInsertionParent(nodes, options.parentId, options.focusedSectionNodeId)
  if (parent && !canParentWorkflowGroup(node.data.nodeType, parent.data.nodeType, isWorkflowSectionNode(parent))) {
    throw new Error(`Cannot insert ${node.data.nodeType} into ${parent.data.nodeType}`)
  }
  const size = getWorkflowNodeSize(node)
  let origin = options.position ?? { x: 120, y: 120 }
  if (parent) {
    const parentPosition = getAbsoluteWorkflowNodePosition(parent, new Map(nodes.map((item) => [item.id, item])))
    const parentSize = getWorkflowNodeSize(parent)
    origin = options.position ? {
      x: Math.max(SECTION_PADDING_X, Math.min(origin.x - parentPosition.x, parentSize.width - size.width - SECTION_PADDING_X)),
      y: Math.max(SECTION_HEADER_Y, Math.min(origin.y - parentPosition.y, parentSize.height - size.height - SECTION_PADDING_X)),
    } : { x: SECTION_PADDING_X, y: SECTION_HEADER_Y }
  }
  const { parentId: _parentId, extent: _extent, ...base } = node
  return {
    ...base,
    ...(parent ? { parentId: parent.id, extent: 'parent' as const } : {}),
    position: findFreeNodePosition(size, placementObstacles(nodes.filter((item) => item.parentId === parent?.id && item.id !== node.id)), origin),
  }
}

// 扩容后的制片区块按现有顺序向下避让，避免资产与分镜重新相交。
export const separateSectionGroups = (nodes: readonly WorkflowCanvasNode[]): WorkflowCanvasNode[] => {
  const placed: WorkflowCanvasNode[] = []
  return nodes.map((node) => {
    if (node.parentId || node.data.nodeType !== 'node_group' || !node.data.config.section) return node
    const position = findFreeNodePosition(getWorkflowNodeSize(node), placementObstacles(placed), node.position)
    const next = position.x === node.position.x && position.y === node.position.y ? node : { ...node, position }
    placed.push(next)
    return next
  })
}

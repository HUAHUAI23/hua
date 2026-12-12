// 拖动时同步扩展所有祖先分组，补偿子节点坐标以保持画布绝对位置。
import type { WorkflowFlowNode } from '../domain/flow-types'
import { getWorkflowNodeSize, WORKFLOW_GROUP_PADDING_BOTTOM, WORKFLOW_GROUP_PADDING_TOP, WORKFLOW_GROUP_PADDING_X } from '../domain/canvas-node-geometry'

export const expandDraggedGroups = (
  nodes: WorkflowFlowNode[],
  draggedNodeIds: readonly string[],
): WorkflowFlowNode[] => {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  const groups = new Set<string>()
  const depth = (nodeId: string): number => {
    let result = 0
    let parentId = nodeMap.get(nodeId)?.parentId
    while (parentId) {
      result += 1
      parentId = nodeMap.get(parentId)?.parentId
    }
    return result
  }
  for (const nodeId of draggedNodeIds) {
    let parentId = nodeMap.get(nodeId)?.parentId
    while (parentId) {
      groups.add(parentId)
      parentId = nodeMap.get(parentId)?.parentId
    }
  }
  let changed = false
  for (const groupId of [...groups].sort((left, right) => depth(right) - depth(left))) {
    const group = nodeMap.get(groupId)
    if (!group || (group.type !== 'flow_group' && group.type !== 'node_group')) continue
    const children = [...nodeMap.values()].filter((node) => node.parentId === groupId)
    if (children.length === 0) continue
    const measuredSize = getWorkflowNodeSize(group)
    const size = {
      width: Math.max(group.width ?? 0, measuredSize.width),
      height: Math.max(group.height ?? 0, measuredSize.height),
    }
    const left = Math.min(0, ...children.map((child) => child.position.x - WORKFLOW_GROUP_PADDING_X))
    const top = Math.min(0, ...children.map((child) => child.position.y - WORKFLOW_GROUP_PADDING_TOP))
    const right = Math.max(size.width, ...children.map((child) => child.position.x + getWorkflowNodeSize(child).width + WORKFLOW_GROUP_PADDING_X))
    const bottom = Math.max(size.height, ...children.map((child) => child.position.y + getWorkflowNodeSize(child).height + WORKFLOW_GROUP_PADDING_BOTTOM))
    if (left === 0 && top === 0 && right === size.width && bottom === size.height) continue
    changed = true
    nodeMap.set(groupId, {
      ...group,
      position: { x: group.position.x + left, y: group.position.y + top },
      width: right - left,
      height: bottom - top,
      measured: { width: right - left, height: bottom - top },
    })
    if (left !== 0 || top !== 0) {
      for (const child of children) {
        nodeMap.set(child.id, { ...child, position: { x: child.position.x - left, y: child.position.y - top } })
      }
    }
  }
  return changed ? nodes.map((node) => nodeMap.get(node.id)!) : nodes
}

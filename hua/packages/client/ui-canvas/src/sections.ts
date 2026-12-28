/** Group execution-mode conversion rules. */

import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasGroupKind } from './types.ts'

/**
 * Check whether a group or leaf of `childType` may live inside `parent`.
 * Only a top-level visual group can contain another visual group.
 * @param childType - Node type of the child being placed or converted.
 * @param parentType - Node type of the enclosing parent, when grouped.
 * @param parentIsRoot - Whether the enclosing parent is at the root of the canvas.
 * @returns True when Host canvas nesting invariants allow the parent-child pair.
 */
export function canParentCanvasGroup(
  childType: CanvasNode['data']['nodeType'],
  parentType: CanvasNode['data']['nodeType'] | undefined,
  parentIsRoot = false,
): boolean {
  if ((childType !== 'flow_group' && childType !== 'node_group') || parentType === undefined) {
    return true
  }
  return parentType === 'node_group' && (childType === 'flow_group' || parentIsRoot)
}

/**
 * Check whether an existing group node can switch its execution mode to `targetType`.
 * @param nodes - Current canvas nodes.
 * @param groupId - Group node being converted.
 * @param targetType - Target group kind (`flow_group` or `node_group`).
 * @returns True when conversion preserves Host canvas nesting invariants.
 */
export function canConvertCanvasGroupMode(
  nodes: readonly CanvasNode[],
  groupId: NodeId,
  targetType: CanvasGroupKind,
): boolean {
  const group = nodes.find(node => node.id === groupId)
  if (!group || (group.data.nodeType !== 'flow_group' && group.data.nodeType !== 'node_group')) {
    return false
  }
  if (group.data.nodeType === targetType) {
    return false
  }
  const parent = group.frame.parentId ? nodes.find(node => node.id === group.frame.parentId) : undefined
  if (group.frame.parentId && !parent) {
    return false
  }
  const members = nodes.filter(node => node.frame.parentId === groupId)
  if (members.length === 0) {
    return false
  }
  return canParentCanvasGroup(targetType, parent?.data.nodeType, !parent?.frame.parentId)
    && !members.some(member => !canParentCanvasGroup(member.data.nodeType, targetType, false))
}

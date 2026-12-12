import type { XYPosition } from '@xyflow/react'

import {
  getWorkflowNodeBounds,
  getWorkflowNodesBoundsUnion,
  getWorkflowNodeSize,
  type CanvasNodeBounds,
} from '../domain/canvas-node-geometry'
import type { WorkflowFlowNode } from '../domain/flow-types'
import type { CanvasDomScope } from './canvas-dom-scope'

export const visibleFlowNodeIds = (nodes: readonly WorkflowFlowNode[]): string[] =>
  nodes.filter((node) => !node.hidden).map((node) => node.id)

/**
 * React Flow expands a selected parent into its descendants before calling
 * onBeforeDelete. In focus mode those descendants may include hidden nodes
 * from outside the projected section, so keep the deletion set inside the
 * visible projection and drop edges that cross its boundary.
 */
export const filterFlowElementsForDeletion = <
  TNode extends WorkflowFlowNode,
  TEdge extends { hidden?: boolean; source: string; target: string },
>(
  nodes: readonly TNode[],
  edges: readonly TEdge[],
  focusActive = true,
): { nodes: TNode[]; edges: TEdge[] } => {
  const visibleNodes = focusActive ? nodes.filter((node) => !node.hidden) : [...nodes]
  const deletableNodes = visibleNodes.filter((node) =>
    node.data.nodeType !== 'document_ref' &&
    !(node.data.nodeType === 'node_group' && Boolean(node.data.section)))
  const deletableIds = new Set(deletableNodes.map((node) => node.id))
  const visibleIds = new Set(visibleNodes.map((node) => node.id))
  const visibleEdges = focusActive
    ? edges.filter((edge) => !edge.hidden || visibleIds.has(edge.source) || visibleIds.has(edge.target))
    : [...edges]
  return {
    // A hidden cross-boundary edge still has to be removed when its visible
    // endpoint is deleted, otherwise the Yjs graph would retain a dangling
    // edge. Hidden-to-hidden edges belong to the out-of-focus projection and
    // must stay untouched.
    edges: visibleNodes.length === 0
      ? visibleEdges
      : visibleEdges.filter((edge) => deletableIds.has(edge.source) || deletableIds.has(edge.target)),
    nodes: deletableNodes,
  }
}

interface FlowSelectionRect {
  bottom: number
  left: number
  right: number
  top: number
}

export interface ScreenSelectionRect {
  height: number
  left: number
  top: number
  width: number
}

const absoluteFlowNodePosition = (
  node: WorkflowFlowNode,
  nodeMap: ReadonlyMap<string, WorkflowFlowNode>,
): XYPosition => {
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

const hasSelectedAncestor = (
  node: WorkflowFlowNode,
  selectedIds: ReadonlySet<string>,
  nodeMap: ReadonlyMap<string, WorkflowFlowNode>,
): boolean => {
  let parentId = node.parentId
  while (parentId) {
    if (selectedIds.has(parentId)) {
      return true
    }
    parentId = nodeMap.get(parentId)?.parentId
  }
  return false
}

export const normalizeSelectedFlowNodesForBounds = (
  nodes: readonly WorkflowFlowNode[],
  selectedNodeIds: readonly string[],
): WorkflowFlowNode[] => {
  if (selectedNodeIds.length === 0) {
    return []
  }
  const selectedIds = new Set(selectedNodeIds)
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  return nodes
    .filter((node) => selectedIds.has(node.id))
    .filter((node) => !node.hidden)
    .filter((node) => !hasSelectedAncestor(node, selectedIds, nodeMap))
}

export const getSelectedFlowNodesBounds = (
  nodes: readonly WorkflowFlowNode[],
  selectedNodeIds: readonly string[],
): CanvasNodeBounds | undefined => {
  const selectedNodes = normalizeSelectedFlowNodesForBounds(nodes, selectedNodeIds)
  if (selectedNodes.length < 2) {
    return undefined
  }
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  return getWorkflowNodesBoundsUnion(selectedNodes, nodeMap)
}

export const createFlowSelectionRect = (
  start: XYPosition,
  end: XYPosition,
): FlowSelectionRect => ({
  bottom: Math.max(start.y, end.y),
  left: Math.min(start.x, end.x),
  right: Math.max(start.x, end.x),
  top: Math.min(start.y, end.y),
})

export const createScreenSelectionRect = (
  start: XYPosition,
  end: XYPosition,
): ScreenSelectionRect => ({
  height: Math.abs(end.y - start.y),
  left: Math.min(start.x, end.x),
  top: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
})

const intersectsSelectionRect = (
  selectionRect: FlowSelectionRect,
  nodePosition: XYPosition,
  nodeSize: { height: number; width: number },
): boolean => {
  const bounds = getWorkflowNodeBounds(
    {
      position: nodePosition,
      type: 'text',
      ...nodeSize,
    },
    nodePosition,
  )
  return (
    selectionRect.left <= bounds.right &&
    selectionRect.right >= bounds.left &&
    selectionRect.top <= bounds.bottom &&
    selectionRect.bottom >= bounds.top
  )
}

const belongsToScope = (node: WorkflowFlowNode, scope: CanvasDomScope): boolean => {
  if (scope.scope === 'root') {
    return !node.parentId
  }
  return node.parentId === scope.scopeNodeId
}

const selectionScopeForRect = (
  scope: CanvasDomScope,
  selectionRect: FlowSelectionRect,
  nodeMap: ReadonlyMap<string, WorkflowFlowNode>,
): CanvasDomScope => {
  if (scope.scope === 'root') {
    return scope
  }
  const scopeNode = nodeMap.get(scope.scopeNodeId)
  if (!scopeNode) {
    return { scope: 'root' }
  }
  const bounds = getWorkflowNodeBounds(
    scopeNode,
    absoluteFlowNodePosition(scopeNode, nodeMap),
  )
  const contained =
    selectionRect.left >= bounds.left &&
    selectionRect.right <= bounds.right &&
    selectionRect.top >= bounds.top &&
    selectionRect.bottom <= bounds.bottom
  return contained ? scope : { scope: 'root' }
}

export const resolveNodeIdsInFlowSelectionRect = (
  nodes: readonly WorkflowFlowNode[],
  scope: CanvasDomScope,
  selectionRect: FlowSelectionRect,
): string[] => {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))
  const effectiveScope = selectionScopeForRect(scope, selectionRect, nodeMap)
  return nodes
    .filter((node) => belongsToScope(node, effectiveScope))
    .filter((node) => !node.hidden)
    .filter((node) =>
      intersectsSelectionRect(
        selectionRect,
        absoluteFlowNodePosition(node, nodeMap),
        getWorkflowNodeSize(node),
      ))
    .map((node) => node.id)
}

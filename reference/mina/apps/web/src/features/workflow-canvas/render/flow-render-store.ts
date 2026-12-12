import { applyEdgeChanges, applyNodeChanges } from '@xyflow/react'
import { expandDraggedGroups } from './expand-dragged-groups'
import { create } from 'zustand'
import type { EdgeChange, NodeChange, Viewport } from '@xyflow/react'

import {
  incrementCanvasPerfCounter,
  markCanvasPerformance,
} from '../diagnostics/canvas-performance-marks'
import { FlowProjectionCache } from './flow-projection-cache'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { WorkflowFlowEdge, WorkflowFlowNode } from '../domain/flow-types'
import { getSelectedFlowNodesBounds } from '../utils/canvas-selection-policy'
import type { CanvasNodeBounds } from '../domain/canvas-node-geometry'

interface FlowRenderInteraction {
  draggingNodeIds: string[]
  localFrameNodeIds: string[]
  selectionDragActive: boolean
  viewportMoving: boolean
}

interface FlowRenderState {
  flowEdges: WorkflowFlowEdge[]
  flowEdgesById: Record<string, WorkflowFlowEdge>
  flowNodes: WorkflowFlowNode[]
  flowNodesById: Record<string, WorkflowFlowNode>
  interaction: FlowRenderInteraction
  lastViewport: Viewport | undefined
  projectionCache: FlowProjectionCache
  selectedNodeBounds: CanvasNodeBounds | undefined
  selectedNodeIdSet: ReadonlySet<string>
}

interface FlowRenderActions {
  applyEdgeChanges(changes: EdgeChange<WorkflowFlowEdge>[]): void
  applyNodeChanges(changes: NodeChange<WorkflowFlowNode>[]): void
  hydrateFromDocument(input: {
    edges: readonly WorkflowCanvasEdge[]
    nodes: readonly WorkflowCanvasNode[]
    selectedNodeIds?: readonly string[] | undefined
    focusedSectionNodeId?: string | undefined
  }): void
  releaseLocalFrameNodeIds(nodeIds: readonly string[]): void
  resetFlowRender(): void
  setDraggingNodeIds(nodeIds: readonly string[]): void
  setSelectionDragActive(active: boolean): void
  setLocalFrameNodeIds(nodeIds: readonly string[]): void
  setLastViewport(viewport: Viewport): void
  setViewportMoving(moving: boolean): void
}

type FlowRenderStore = FlowRenderState & FlowRenderActions

const indexFlowNodes = (nodes: readonly WorkflowFlowNode[]): Record<string, WorkflowFlowNode> =>
  Object.fromEntries(nodes.map((node) => [node.id, node]))

const indexFlowEdges = (edges: readonly WorkflowFlowEdge[]): Record<string, WorkflowFlowEdge> =>
  Object.fromEntries(edges.map((edge) => [edge.id, edge]))

const preserveNodeInteraction = (
  nodes: readonly WorkflowFlowNode[],
  previousNodes: Readonly<Record<string, WorkflowFlowNode>>,
  localFrameNodeIds: ReadonlySet<string>,
  selectedNodeIds?: ReadonlySet<string> | undefined,
): WorkflowFlowNode[] => {
  let changed = false
  const nextNodes = nodes.map((node) => {
    const previous = previousNodes[node.id]
    const selected = selectedNodeIds ? selectedNodeIds.has(node.id) : previous?.selected === true ? true : undefined
    const measured = previous?.measured ?? node.measured
    if (previous && localFrameNodeIds.has(node.id)) {
      const nextSelected = selected ?? (previous.selected === true ? true : undefined)
      changed = true
      return {
        ...node,
        dragging: previous.dragging,
        height: previous.height,
        measured,
        parentId: previous.parentId,
        position: previous.position,
        resizing: previous.resizing,
        ...(nextSelected === true ? { selected: true } : {}),
        width: previous.width,
      } as WorkflowFlowNode
    }
    if (
      (selected === undefined || selected === (node.selected === true)) &&
      measured === node.measured
    ) {
      return node
    }
    changed = true
    return {
      ...node,
      measured,
      ...(selected === true ? { selected: true } : {}),
    } as WorkflowFlowNode
  })
  return changed ? nextNodes : (nodes as WorkflowFlowNode[])
}

const preserveEdgeInteraction = (
  edges: readonly WorkflowFlowEdge[],
  previousEdges: Readonly<Record<string, WorkflowFlowEdge>>,
): WorkflowFlowEdge[] => {
  let changed = false
  const nextEdges = edges.map((edge) => {
    const previous = previousEdges[edge.id]
    if (previous?.selected !== true || edge.selected === true) {
      return edge
    }
    changed = true
    return { ...edge, selected: true } as WorkflowFlowEdge
  })
  return changed ? nextEdges : (edges as WorkflowFlowEdge[])
}

const emptyInteraction = (): FlowRenderInteraction => ({
  draggingNodeIds: [],
  localFrameNodeIds: [],
  selectionDragActive: false,
  viewportMoving: false,
})

const hasRenderableNodeChange = (changes: readonly NodeChange<WorkflowFlowNode>[]): boolean =>
  changes.some((change) => change.type !== 'select')

const samePosition = (
  left: { x: number; y: number } | undefined,
  right: { x: number; y: number } | undefined,
): boolean => left?.x === right?.x && left?.y === right?.y

const sameDimensions = (
  left: { height?: number; width?: number } | undefined,
  right: { height?: number; width?: number } | undefined,
): boolean => left?.height === right?.height && left?.width === right?.width

const isEffectiveNodeChange = (
  change: NodeChange<WorkflowFlowNode>,
  nodesById: Readonly<Record<string, WorkflowFlowNode>>,
): boolean => {
  if (change.type === 'add') {
    return true
  }
  const node = nodesById[change.id]
  if (!node) {
    return false
  }
  if (change.type === 'remove' || change.type === 'replace') {
    return true
  }
  if (change.type === 'select') {
    return (node.selected === true) !== change.selected
  }
  if (change.type === 'position') {
    const positionChanged = change.position ? !samePosition(node.position, change.position) : false
    const draggingChanged =
      typeof change.dragging === 'boolean' ? (node.dragging === true) !== change.dragging : false
    return positionChanged || draggingChanged
  }
  if (change.type === 'dimensions') {
    const measuredChanged = change.dimensions ? !sameDimensions(node.measured, change.dimensions) : false
    const widthChanged = Boolean(
      change.dimensions &&
      (change.setAttributes === true || change.setAttributes === 'width') &&
      node.width !== change.dimensions.width,
    )
    const heightChanged = Boolean(
      change.dimensions &&
      (change.setAttributes === true || change.setAttributes === 'height') &&
      node.height !== change.dimensions.height,
    )
    const resizingChanged =
      typeof change.resizing === 'boolean' ? (node.resizing === true) !== change.resizing : false
    return measuredChanged || widthChanged || heightChanged || resizingChanged
  }
  return true
}

const isEffectiveEdgeChange = (
  change: EdgeChange<WorkflowFlowEdge>,
  edgesById: Readonly<Record<string, WorkflowFlowEdge>>,
): boolean => {
  if (change.type === 'add') {
    return true
  }
  const edge = edgesById[change.id]
  if (!edge) {
    return false
  }
  if (change.type === 'remove' || change.type === 'replace') {
    return true
  }
  if (change.type === 'select') {
    return (edge.selected === true) !== change.selected
  }
  return true
}

const sameFlowNode = (left: WorkflowFlowNode, right: WorkflowFlowNode): boolean =>
  left === right ||
  (
    left.id === right.id &&
    left.type === right.type &&
    left.data === right.data &&
    left.parentId === right.parentId &&
    left.extent === right.extent &&
    left.expandParent === right.expandParent &&
    left.width === right.width &&
    left.height === right.height &&
    (left.hidden === true) === (right.hidden === true) &&
    left.dragging === right.dragging &&
    left.resizing === right.resizing &&
    (left.selected === true) === (right.selected === true) &&
    samePosition(left.position, right.position) &&
    sameDimensions(left.measured, right.measured)
  )

const sameFlowEdge = (left: WorkflowFlowEdge, right: WorkflowFlowEdge): boolean =>
  left === right ||
  (
    left.id === right.id &&
    left.type === right.type &&
    left.data === right.data &&
    left.source === right.source &&
    left.target === right.target &&
    left.sourceHandle === right.sourceHandle &&
    left.targetHandle === right.targetHandle &&
    (left.hidden === true) === (right.hidden === true) &&
    (left.selected === true) === (right.selected === true)
  )

const reuseFlowNodesWhenEqual = (
  previous: readonly WorkflowFlowNode[],
  next: WorkflowFlowNode[],
): WorkflowFlowNode[] =>
  previous.length === next.length && previous.every((node, index) => sameFlowNode(node, next[index]!))
    ? (previous as WorkflowFlowNode[])
    : next

const reuseFlowEdgesWhenEqual = (
  previous: readonly WorkflowFlowEdge[],
  next: WorkflowFlowEdge[],
): WorkflowFlowEdge[] =>
  previous.length === next.length && previous.every((edge, index) => sameFlowEdge(edge, next[index]!))
    ? (previous as WorkflowFlowEdge[])
    : next

const selectedNodeIdsFromFlowNodes = (nodes: readonly WorkflowFlowNode[]): string[] =>
  nodes.filter((node) => node.selected).map((node) => node.id)

const deriveSelectionState = (
  nodes: readonly WorkflowFlowNode[],
  selectedNodeIds?: readonly string[] | undefined,
): Pick<FlowRenderState, 'selectedNodeBounds' | 'selectedNodeIdSet'> => {
  const ids = selectedNodeIds ?? selectedNodeIdsFromFlowNodes(nodes)
  const selectedNodeIdSet = new Set(ids)
  return {
    selectedNodeBounds: getSelectedFlowNodesBounds(nodes, ids),
    selectedNodeIdSet,
  }
}

const createInitialFlowRenderState = (): FlowRenderState => ({
  flowEdges: [],
  flowEdgesById: {},
  flowNodes: [],
  flowNodesById: {},
  interaction: emptyInteraction(),
  lastViewport: undefined,
  projectionCache: new FlowProjectionCache(),
  selectedNodeBounds: undefined,
  selectedNodeIdSet: new Set(),
})

export const useFlowRenderStore = create<FlowRenderStore>((set, get) => ({
  ...createInitialFlowRenderState(),
  applyEdgeChanges: (changes) => {
    if (changes.length === 0) {
      return
    }
    const state = get()
    if (!changes.some((change) => isEffectiveEdgeChange(change, state.flowEdgesById))) {
      return
    }
    incrementCanvasPerfCounter('edgesChangeEvents')
    incrementCanvasPerfCounter('renderStateWrites')
    set((state) => {
      const flowEdges = applyEdgeChanges(changes, state.flowEdges)
      return { flowEdges, flowEdgesById: indexFlowEdges(flowEdges) }
    })
  },
  applyNodeChanges: (changes) => {
    if (changes.length === 0) {
      return
    }
    const current = get()
    if (!changes.some((change) => isEffectiveNodeChange(change, current.flowNodesById))) {
      return
    }
    if (hasRenderableNodeChange(changes)) {
      incrementCanvasPerfCounter('nodesChangeEvents')
    }
    incrementCanvasPerfCounter('renderStateWrites')
    set((state) => {
      const draggingNodeIds = changes.flatMap((change) =>
        change.type === 'position' && change.position && change.dragging !== undefined ? [change.id] : [])
      const flowNodes = expandDraggedGroups(applyNodeChanges(changes, state.flowNodes), draggingNodeIds)
      return {
        flowNodes,
        flowNodesById: indexFlowNodes(flowNodes),
        ...deriveSelectionState(flowNodes),
      }
    })
  },
  hydrateFromDocument: (input) => {
    const projected = get().projectionCache.projectGraph(input)
    // An isolation whose section is gone (deleted, or a document that has
    // not caught up yet) would hide every node and read as an empty canvas.
    // Showing the whole graph is the safe failure.
    const focusedSectionNodeId = input.focusedSectionNodeId &&
      input.nodes.some((node) => node.id === input.focusedSectionNodeId)
      ? input.focusedSectionNodeId
      : undefined
    const memberIds = focusedSectionNodeId
      ? collectDescendantIds(input.nodes, focusedSectionNodeId)
      : undefined
    const projectedNodes = projected.nodes.map((node) => memberIds
      ? { ...node, hidden: !memberIds.has(node.id) }
      : node)
    const projectedEdges = projected.edges.map((edge) => memberIds
      ? { ...edge, hidden: !(memberIds.has(edge.source) && memberIds.has(edge.target)) }
      : edge)
    const state = get()
    const localFrameNodeIds = new Set([
      ...state.interaction.draggingNodeIds,
      ...state.interaction.localFrameNodeIds,
    ])
    const selectedNodeIds = input.selectedNodeIds ? new Set(input.selectedNodeIds) : undefined
    const flowNodes = reuseFlowNodesWhenEqual(
      state.flowNodes,
      preserveNodeInteraction(projectedNodes, state.flowNodesById, localFrameNodeIds, selectedNodeIds),
    )
    const flowEdges = reuseFlowEdgesWhenEqual(
      state.flowEdges,
      preserveEdgeInteraction(projectedEdges, state.flowEdgesById),
    )
    if (state.flowNodes === flowNodes && state.flowEdges === flowEdges) {
      return
    }
    incrementCanvasPerfCounter('renderStateWrites')
    set({
      flowEdges,
      flowEdgesById: indexFlowEdges(flowEdges),
      flowNodes,
      flowNodesById: indexFlowNodes(flowNodes),
      ...deriveSelectionState(flowNodes, input.selectedNodeIds),
    })
  },
  resetFlowRender: () => set(createInitialFlowRenderState()),
  releaseLocalFrameNodeIds: (nodeIds) =>
    set((state) => {
      const releasedIds = new Set(nodeIds)
      if (releasedIds.size === 0 || state.interaction.localFrameNodeIds.length === 0) {
        return state
      }
      const localFrameNodeIds = state.interaction.localFrameNodeIds.filter((nodeId) => !releasedIds.has(nodeId))
      if (localFrameNodeIds.length === state.interaction.localFrameNodeIds.length) {
        return state
      }
      return {
        interaction: {
          ...state.interaction,
          localFrameNodeIds,
        },
      }
    }),
  setDraggingNodeIds: (nodeIds) =>
    set((state) => ({
      interaction: {
        ...state.interaction,
        draggingNodeIds: Array.from(new Set(nodeIds)),
      },
    })),
  setSelectionDragActive: (active) =>
    set((state) => {
      if (state.interaction.selectionDragActive === active) {
        return state
      }
      return {
        interaction: {
          ...state.interaction,
          selectionDragActive: active,
        },
      }
    }),
  setLocalFrameNodeIds: (nodeIds) =>
    set((state) => {
      const localFrameNodeIds = Array.from(new Set(nodeIds))
      if (
        state.interaction.localFrameNodeIds.length === localFrameNodeIds.length &&
        state.interaction.localFrameNodeIds.every((nodeId, index) => nodeId === localFrameNodeIds[index])
      ) {
        return state
      }
      return {
        interaction: {
          ...state.interaction,
          localFrameNodeIds,
        },
      }
    }),
  setLastViewport: (viewport) => set({ lastViewport: viewport }),
  setViewportMoving: (moving) =>
    set((state) => {
      if (state.interaction.viewportMoving === moving) {
        return state
      }
      if (moving) {
        markCanvasPerformance('viewport:start')
      } else {
        markCanvasPerformance('viewport:stop')
      }
      return { interaction: { ...state.interaction, viewportMoving: moving } }
    }),
}))

const collectDescendantIds = (
  nodes: readonly WorkflowCanvasNode[],
  rootId: string,
): Set<string> => {
  const ids = new Set([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const node of nodes) {
      if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id)
        changed = true
      }
    }
  }
  return ids
}

export const getFlowRenderSnapshot = () => useFlowRenderStore.getState()

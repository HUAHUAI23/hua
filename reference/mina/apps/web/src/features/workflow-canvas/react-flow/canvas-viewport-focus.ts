import type { ReactFlowInstance } from '@xyflow/react'
import type { Viewport } from '@xyflow/react'

import type { WorkflowFlowEdge, WorkflowFlowNode } from '../domain/flow-types'
import { selectWorkflowCanvasNodes } from '../store/canvas-selection-actions'
import { useCanvasUiStore } from '../store/canvas-ui-store'

type CanvasReactFlowInstance = ReactFlowInstance<WorkflowFlowNode, WorkflowFlowEdge>

/**
 * The mounted canvas's React Flow instance, kept at module scope so
 * surfaces outside the flow tree — the series studio shot table, plan
 * insert reports — can select and center a node without threading a
 * ref through the component tree. Mirrors how
 * `selectWorkflowCanvasNodes` reaches the UI store.
 */
let instance: CanvasReactFlowInstance | undefined
let sectionFocusViewport: Viewport | undefined

export const registerCanvasViewportInstance = (next: CanvasReactFlowInstance | undefined): void => {
  instance = next
  if (!next) sectionFocusViewport = undefined
}

export interface EnterCanvasSectionFocusOptions {
  /**
   * The host owns the isolation (a studio stage that *is* this section),
   * so the canvas offers no way back out of it.
   */
  pinned?: boolean
}

/**
 * Zoom bounds for entering a section. A tall section fitted exactly puts
 * the canvas at a zoom where no node is readable; clamping keeps the
 * nodes legible and lets the user scroll for the rest.
 */
const SECTION_FOCUS_MIN_ZOOM = 0.3
const SECTION_FOCUS_MAX_ZOOM = 0.9

export const enterCanvasSectionFocus = (
  sectionNodeId: string,
  options: EnterCanvasSectionFocusOptions = {},
): void => {
  const flow = instance
  if (flow) {
    sectionFocusViewport = flow.getViewport()
    void flow.fitView({
      duration: 0,
      maxZoom: SECTION_FOCUS_MAX_ZOOM,
      minZoom: SECTION_FOCUS_MIN_ZOOM,
      nodes: [{ id: sectionNodeId }],
      padding: 0.12,
    })
  }
  selectWorkflowCanvasNodes([])
  useCanvasUiStore.getState().enterSectionFocus(sectionNodeId, { pinned: options.pinned === true })
}

export const exitCanvasSectionFocus = (): void => {
  const flow = instance
  const viewport = sectionFocusViewport
  useCanvasUiStore.getState().exitSectionFocus()
  selectWorkflowCanvasNodes([])
  sectionFocusViewport = undefined
  if (flow && viewport) {
    requestAnimationFrame(() => void flow.setViewport(viewport, { duration: 220 }))
  }
}

export interface FocusTargetGeometry {
  height?: number | undefined
  measured?: { height?: number | undefined; width?: number | undefined } | undefined
  position: { x: number; y: number }
  width?: number | undefined
}

/**
 * Center point of a node in flow coordinates. Measured dimensions win
 * (React Flow fills them after layout); persisted width/height are the
 * fallback for a node that has not rendered yet.
 */
export const nodeFocusCenter = (node: FocusTargetGeometry): { x: number; y: number } => ({
  x: node.position.x + (node.measured?.width ?? node.width ?? 0) / 2,
  y: node.position.y + (node.measured?.height ?? node.height ?? 0) / 2,
})

export interface FocusCanvasNodeOptions {
  /** Keep the current zoom instead of settling on the readable default. */
  preserveZoom?: boolean
  select?: boolean
}

/**
 * Select a node and bring it into view. Returns false when the canvas
 * is not mounted or the node is gone, so callers can fall back (the
 * shot table shows an unbound row rather than silently doing nothing).
 */
export const focusCanvasNode = (
  nodeId: string,
  options: FocusCanvasNodeOptions = {},
): boolean => {
  if (options.select !== false) {
    selectWorkflowCanvasNodes([nodeId])
  }
  const flow = instance
  if (!flow) {
    return false
  }
  // `getNode` reports a child's position relative to its parent, and every shot
  // and asset node lives inside its flow group inside the episode's section —
  // centring on that would land two containers away from the node. The internal
  // node carries the absolute position React Flow actually laid it out at.
  const node = flow.getInternalNode(nodeId)
  if (!node) {
    return false
  }
  const center = nodeFocusCenter({ ...node, position: node.internals.positionAbsolute })
  const zoom = options.preserveZoom ? flow.getZoom() : Math.max(flow.getZoom(), 0.6)
  void flow.setCenter(center.x, center.y, { duration: 260, zoom })
  return true
}

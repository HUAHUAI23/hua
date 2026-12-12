import { useEffect, type RefObject } from 'react'

import type { WorkflowFlowEdge } from '../domain/flow-types'
import { useFlowRenderStore } from '../render/flow-render-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'

/** Whether a selected edge, or an edge of a selected node, is on the canvas. */
export const selectionTouchesEdges = (edges: readonly WorkflowFlowEdge[], selectedNodeIds: readonly string[]): boolean => {
  const selected = new Set(selectedNodeIds)
  return edges.some((edge) => !edge.hidden && (edge.selected || selected.has(edge.source) || selected.has(edge.target)))
}

/**
 * While the selection has edges, the shell carries `data-edge-focus` and CSS mutes every other
 * edge, so a node's links stand out in a dense graph. Written straight to the DOM: changing the
 * selection re-renders no React component beyond the edges that already watch it.
 */
export function useEdgeFocus(stageRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let focused = false
    const update = () => {
      const next = selectionTouchesEdges(useFlowRenderStore.getState().flowEdges, useCanvasUiStore.getState().selectedNodeIds)
      const stage = stageRef.current
      if (next === focused || !stage) return
      focused = next
      if (next) stage.dataset.edgeFocus = 'true'
      else delete stage.dataset.edgeFocus
    }
    update()
    const unsubscribeEdges = useFlowRenderStore.subscribe((state, previous) => {
      if (state.flowEdges !== previous.flowEdges) update()
    })
    const unsubscribeSelection = useCanvasUiStore.subscribe((state) => state.selectedNodeIds, update)
    return () => {
      unsubscribeEdges()
      unsubscribeSelection()
      delete stageRef.current?.dataset.edgeFocus
    }
  }, [stageRef])
}

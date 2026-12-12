import type { NodeSelectionChange } from '@xyflow/react'

import { useCanvasUiStore } from './canvas-ui-store'

export const applyWorkflowCanvasNodeSelectionChanges = (
  currentIds: readonly string[],
  changes: readonly NodeSelectionChange[],
  nodeOrder: readonly string[],
): string[] => {
  const selectedIds = new Set(currentIds)
  for (const change of changes) {
    if (change.selected) {
      selectedIds.add(change.id)
    } else {
      selectedIds.delete(change.id)
    }
  }
  return nodeOrder.filter((nodeId) => selectedIds.has(nodeId))
}

export const selectWorkflowCanvasNodes = (ids: readonly string[]): void => {
  const ui = useCanvasUiStore.getState()
  ui.selectNodeIds(ids)
  if (ids.length === 0) {
    ui.setDraftExpanded(false)
  }
}

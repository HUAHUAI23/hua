import { create } from 'zustand'

interface WorkflowRuntimeActions {
  onRunNode(nodeId: string): void
  onRunSelection(nodeIds: string[]): void | Promise<void>
  onSelectOutput(nodeId: string, taskId: string, outputResourceId: string, outputIndex: number): void
}

interface WorkflowRuntimeState {
  actions: WorkflowRuntimeActions
  pendingNodeIds: readonly string[]
  runError: string | undefined
  runningNodeIds: readonly string[]
  setRuntime(input: {
    actions: WorkflowRuntimeActions
    pendingNodeIds?: readonly string[] | undefined
    runError?: string | undefined
    runningNodeIds?: readonly string[] | undefined
  }): void
}

const noopActions: WorkflowRuntimeActions = {
  onRunNode: () => undefined,
  onRunSelection: () => undefined,
  onSelectOutput: () => undefined,
}

export const useWorkflowRuntimeStore = create<WorkflowRuntimeState>((set) => ({
  actions: noopActions,
  pendingNodeIds: [],
  runError: undefined,
  runningNodeIds: [],
  setRuntime: ({ actions, pendingNodeIds, runError, runningNodeIds }) =>
    set({
      actions,
      pendingNodeIds: pendingNodeIds ?? [],
      runError,
      runningNodeIds: runningNodeIds ?? [],
    }),
}))

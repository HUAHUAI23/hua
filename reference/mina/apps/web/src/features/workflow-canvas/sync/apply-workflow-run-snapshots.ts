import type { WorkflowRunSummary } from '@mina/contracts/modules/workflows'

import { taskKeys, workflowKeys } from '../api/workflow-keys'
import type { WorkflowEventEffects } from './apply-workflow-event'

/**
 * A downstream task may be created long after the run POST returns. Polling the run must
 * discover it even if its websocket event was lost, including for nodes outside the viewport.
 * Only changed node states invalidate task/history queries; a scheduler heartbeat does not.
 */
export const applyWorkflowRunSnapshots = (
  runs: readonly WorkflowRunSummary[],
  previousRuns: readonly WorkflowRunSummary[],
  { effects, workflowId }: { effects: WorkflowEventEffects; workflowId: string },
): void => {
  const previousById = new Map(previousRuns.map(run => [run.id, run]))
  const changedNodes = new Set<string>()
  const changedTasks = new Set<string>()
  for (const run of runs) {
    if (run.workflowId !== workflowId) continue
    for (const [nodeId, state] of Object.entries(run.nodeStates)) {
      if (!state.taskId || state.status === 'pending' || state.status === 'skipped') continue
      const previous = previousById.get(run.id)?.nodeStates[nodeId]
      if (previous?.taskId === state.taskId && previous.status === state.status &&
        previous.startedAt === state.startedAt && previous.completedAt === state.completedAt) continue

      effects.applyNodeTaskStatus({
        nodeId,
        taskId: state.taskId,
        status: state.status,
        taskCreatedAt: state.startedAt ?? run.createdAt,
        taskUpdatedAt: state.completedAt ?? state.startedAt ?? run.updatedAt,
        inputDigest: state.inputDigest,
      })
      changedNodes.add(nodeId)
      changedTasks.add(state.taskId)
    }
  }
  for (const taskId of changedTasks) effects.invalidate(taskKeys.detail(taskId))
  for (const nodeId of changedNodes) effects.invalidate(workflowKeys.nodeTasks(workflowId, nodeId))
}

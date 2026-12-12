import type { TaskStatus } from '@mina/contracts/modules/tasks'

import { isTerminalTaskStatus } from '../domain/task-status'
import type { NodeRuntimeFacts } from '../store/node-runtime-store'

/**
 * Resolves the status a media node should display from its two sources of truth.
 *
 * The ephemeral facts layer is a push projection: it is instant, but it is only as complete as
 * the event stream that fed it, and a dropped or out-of-order event leaves it claiming a task is
 * still running long after the task settled. The fetched task is authoritative but lags a live
 * transition by one request.
 *
 * Neither can be trusted alone, so the rule is monotonic instead: a task never leaves a terminal
 * status, therefore whichever source reports one is reporting the truth, and a node only shows
 * "running" while both sources still believe it. This is what keeps a node from spinning forever
 * on a task the server already finished -- and from briefly un-finishing one it already showed.
 */
export const resolveNodeTaskStatus = (input: {
  factsStatus: TaskStatus | undefined
  serverStatus: TaskStatus | undefined
}): TaskStatus | undefined => {
  if (isTerminalTaskStatus(input.serverStatus)) {
    return input.serverStatus
  }
  if (isTerminalTaskStatus(input.factsStatus)) {
    return input.factsStatus
  }
  return input.serverStatus ?? input.factsStatus
}

/** The facts-layer status for one task: its own entry first, then the node's latest-task status. */
export const nodeFactsStatus = (
  runtime: NodeRuntimeFacts | undefined,
  taskId: string | undefined,
): TaskStatus | undefined => (taskId ? runtime?.taskStatuses[taskId] ?? runtime?.status : undefined)

/** A scheduled node can be waiting on dependencies before a new task exists. */
export const resolveNodeRunStatus = (input: {
  displayedTaskStatus: TaskStatus | undefined
  latestTaskStatus: TaskStatus | undefined
  pending: boolean
  scheduled: boolean
}): TaskStatus | undefined => {
  if (input.pending) return 'queued'
  if (!input.scheduled) return input.displayedTaskStatus
  // Task completion can arrive before the run snapshot; keep that terminal status.
  return input.latestTaskStatus ?? input.displayedTaskStatus ?? 'queued'
}

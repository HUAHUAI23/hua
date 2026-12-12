import type { QueryKey } from '@tanstack/react-query'
import type { TaskStatus } from '@mina/contracts/modules/tasks'
import type { WorkflowEvent } from '@mina/contracts/modules/workflows/events'

import { workflowEventInvalidationKeys } from './workflow-event-query-invalidation'

/**
 * Side effects the projection needs. Kept as an interface so the reducer stays pure and unit
 * testable — the live hook binds these to the node-runtime store and the react-query client.
 */
export interface WorkflowEventEffects {
  applyNodeTaskStatus(input: {
    nodeId: string
    status: TaskStatus
    taskCreatedAt?: string | undefined
    taskId: string
    taskUpdatedAt?: string | undefined
    inputDigest?: string | undefined
  }): void
  invalidate(queryKey: QueryKey): void
}

/**
 * Projects a single workflow event onto the client facts layer + query caches. This is the one
 * place that translates the live event stream into local state, so the rules for "what a given
 * event means" live together and are easy to reason about.
 */
export const applyWorkflowEvent = (
  event: WorkflowEvent,
  ctx: { effects: WorkflowEventEffects; workflowId: string },
): void => {
  const { effects, workflowId } = ctx
  switch (event.type) {
    case 'workflow.node.task.updated': {
      effects.applyNodeTaskStatus({
        nodeId: event.payload.nodeId,
        status: event.payload.status,
        taskCreatedAt: event.payload.taskCreatedAt,
        taskId: event.payload.taskId,
        taskUpdatedAt: event.payload.taskUpdatedAt,
        inputDigest: event.payload.inputDigest,
      })
      break
    }
    case 'workflow.run.updated':
    case 'workflow.story-assets.changed':
    case 'workflow.style-profile.changed':
    case 'workflow.collaboration.access.changed':
      break
  }

  for (const queryKey of workflowEventInvalidationKeys(event, workflowId)) {
    effects.invalidate(queryKey)
  }
}

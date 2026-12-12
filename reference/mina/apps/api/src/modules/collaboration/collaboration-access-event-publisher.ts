import { createWorkflowEventId, type WorkflowEventBus } from '../workflows/workflow-event-bus'
import type { CollaborationAccessChangePublisher } from './collaboration.service'

/**
 * Publishes collaboration access changes onto the workflow event stream (one
 * event per affected canvas), so connected clients can react live. Mirrors the
 * `Bus*EventPublisher` adapters used elsewhere instead of inlining the event
 * construction at each wiring site.
 */
export class BusCollaborationAccessChangePublisher implements CollaborationAccessChangePublisher {
  constructor(private readonly eventBus: WorkflowEventBus) {}

  publishWorkflowAccessChanged(input: {
    accountId: string
    role: 'viewer' | 'editor' | 'owner' | null
    userId: string
    workflowIds: string[]
  }): void {
    for (const workflowId of input.workflowIds) {
      this.eventBus.publish({
        accountId: input.accountId,
        createdAt: new Date().toISOString(),
        id: createWorkflowEventId(),
        payload: { role: input.role, userId: input.userId },
        type: 'workflow.collaboration.access.changed',
        workflowId,
      })
    }
  }
}

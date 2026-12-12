import type { QueryKey } from '@tanstack/react-query'
import type { WorkflowEvent } from '@mina/contracts/modules/workflows/events'

import { styleProfileKeys } from '../../agent-settings/api/style-profile-keys'
import { studioKeys } from '../../series-studio/api/studio-keys'
import { storyAssetInvalidationKeys } from '../../story-assets/api/story-assets-keys'
import { taskKeys, workflowKeys } from '../api/workflow-keys'

export interface WorkflowEventReconnectInvalidationPlan {
  invalidate: QueryKey[]
  refetchActive: QueryKey[]
}

export const workflowEventInvalidationKeys = (
  event: WorkflowEvent,
  workflowId: string,
): QueryKey[] => {
  switch (event.type) {
    case 'workflow.node.task.updated':
      return [
        taskKeys.detail(event.payload.taskId),
        workflowKeys.nodeTasks(workflowId, event.payload.nodeId),
      ]
    case 'workflow.run.updated':
      return [workflowKeys.runs(workflowId)]
    case 'workflow.story-assets.changed':
      return [
        ...storyAssetInvalidationKeys(event.payload.scope),
        // The studio's episode rail reads each asset through its episode membership row, which
        // carries its own copy of the asset -- images included. Invalidating only the scope query
        // refreshed the "all assets" tab while the episode tab kept showing the pre-generation
        // image, and kept offering to fill a state that had just been filled.
        studioKeys.episodesRoot(),
      ]
    case 'workflow.style-profile.changed':
      return [styleProfileKeys.scope(event.payload.scope)]
    case 'workflow.collaboration.access.changed':
      // Handled directly by the event stream (role refetch + collab reconnect).
      return []
  }
}

export const workflowEventReconnectInvalidationPlan = (
  workflowId: string,
): WorkflowEventReconnectInvalidationPlan => ({
  invalidate: [
    workflowKeys.nodeTasksRoot(workflowId),
    workflowKeys.runs(workflowId),
    ...storyAssetInvalidationKeys(),
    studioKeys.episodesRoot(),
    styleProfileKeys.all,
  ],
  refetchActive: [
    workflowKeys.detail(workflowId),
  ],
})

import type { AssetScope } from '@mina/contracts/modules/story-assets'

import type { ProjectRepository } from '../projects/projects.repository'
import { workflowIdsForAssetScope } from '../workflows/asset-scope-fanout'
import { createWorkflowEventId, type WorkflowEventBus } from '../workflows/workflow-event-bus'

export interface StoryAssetWorkflowEventPublisher {
  publishChanged(input: {
    accountId: string
    assetId?: string | undefined
    mediaObjectId?: string | undefined
    scope: AssetScope
  }): Promise<void>
}

export class NoopStoryAssetWorkflowEventPublisher implements StoryAssetWorkflowEventPublisher {
  async publishChanged(): Promise<void> {}
}

export class BusStoryAssetWorkflowEventPublisher implements StoryAssetWorkflowEventPublisher {
  constructor(
    private readonly bus: WorkflowEventBus,
    private readonly projects: ProjectRepository,
  ) {}

  async publishChanged(input: {
    accountId: string
    assetId?: string | undefined
    mediaObjectId?: string | undefined
    scope: AssetScope
  }): Promise<void> {
    const workflowIds = await workflowIdsForAssetScope(this.projects, input.accountId, input.scope)
    const createdAt = new Date().toISOString()
    for (const workflowId of workflowIds) {
      this.bus.publish({
        accountId: input.accountId,
        createdAt,
        id: createWorkflowEventId(),
        payload: {
          ...(input.assetId ? { assetId: input.assetId } : {}),
          ...(input.mediaObjectId ? { mediaObjectId: input.mediaObjectId } : {}),
          scope: input.scope,
        },
        type: 'workflow.story-assets.changed',
        workflowId,
      })
    }
  }
}

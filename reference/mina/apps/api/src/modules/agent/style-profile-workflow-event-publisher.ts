import type { AssetScope } from '@mina/contracts/modules/story-assets'

import type { ProjectRepository } from '../projects/projects.repository'
import { workflowIdsForAssetScope } from '../workflows/asset-scope-fanout'
import { createWorkflowEventId, type WorkflowEventBus } from '../workflows/workflow-event-bus'

/**
 * Announces style profile writes to the canvases in scope. The profile is a shared project
 * document that feeds every generation, and both the canvas resource drawer and the studio's
 * style stage keep it on screen for as long as they are open -- without this they show whatever
 * the profile was when the panel mounted, including after a `style.bind` run rewrote it.
 */
export interface StyleProfileWorkflowEventPublisher {
  publishChanged(input: {
    accountId: string
    scope: AssetScope
    styleProfileId?: string | undefined
  }): Promise<void>
}

export class NoopStyleProfileWorkflowEventPublisher implements StyleProfileWorkflowEventPublisher {
  async publishChanged(): Promise<void> {}
}

export class BusStyleProfileWorkflowEventPublisher implements StyleProfileWorkflowEventPublisher {
  constructor(
    private readonly bus: WorkflowEventBus,
    private readonly projects: ProjectRepository,
  ) {}

  async publishChanged(input: {
    accountId: string
    scope: AssetScope
    styleProfileId?: string | undefined
  }): Promise<void> {
    const workflowIds = await workflowIdsForAssetScope(this.projects, input.accountId, input.scope)
    const createdAt = new Date().toISOString()
    for (const workflowId of workflowIds) {
      this.bus.publish({
        accountId: input.accountId,
        createdAt,
        id: createWorkflowEventId(),
        payload: {
          scope: input.scope,
          ...(input.styleProfileId ? { styleProfileId: input.styleProfileId } : {}),
        },
        type: 'workflow.style-profile.changed',
        workflowId,
      })
    }
  }
}

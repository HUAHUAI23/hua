/** Coordinates the in-memory repositories with the same deletion semantics as the Drizzle lifecycle repository. */
import type { ProductionLifecycleRepository } from '../../../modules/projects/production-lifecycle.repository'
import type { FakeSeriesRepository } from '../series/fake-series.repository'
import type { FakeStoryAssetsRepository } from '../story-assets/fake-story-assets.repository'
import type { FakeWorkflowDefinitionRepository } from '../workflows/fake-workflow-definition.repository'
import type { FakeProjectRepository } from './fake-project.repository'

export class FakeProductionLifecycleRepository implements ProductionLifecycleRepository {
  constructor(
    private readonly projects: FakeProjectRepository,
    private readonly workflows: FakeWorkflowDefinitionRepository,
    private readonly series: FakeSeriesRepository,
    private readonly storyAssets: FakeStoryAssetsRepository,
  ) {}

  async deleteEpisode(input: {
    accountId: string
    episodeId: string
    timestamp: string
  }): Promise<boolean> {
    const episode = await this.series.findEpisode(input.accountId, input.episodeId)
    if (!episode) return false
    await this.series.softDeleteDocumentsByEpisode(input.accountId, input.episodeId, input.timestamp)
    await this.series.deleteLinksByEpisode(input.accountId, input.episodeId)
    const deleted = await this.series.softDeleteEpisode(input.accountId, input.episodeId, input.timestamp)
    if (!deleted) return false
    await this.projects.removeWorkflow({
      accountId: input.accountId,
      projectId: episode.projectId,
      workflowId: episode.workflowId,
    })
    await this.workflows.delete(episode.workflowId)
    return true
  }

  async deleteProject(input: {
    accountId: string
    projectId: string
    timestamp: string
  }): Promise<boolean> {
    const project = await this.projects.findById(input.accountId, input.projectId)
    if (!project) return false
    await this.series.softDeleteProjectDataForTest(input.accountId, input.projectId, input.timestamp)
    await this.storyAssets.softDeleteScopeForTest(input.accountId, { id: input.projectId, type: 'project' })
    return this.projects.delete(input)
  }
}

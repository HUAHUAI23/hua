import { describe, expect, test } from 'bun:test'
import type { MovedStoryAsset } from '@mina/contracts/modules/story-assets'

import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { WorkflowPreviewHydrator } from '../workflows/workflow-preview-hydrator'
import type { CollaborationGrantsReader, StoryAssetScopeMigrator } from './projects.service'
import { ProjectsService } from './projects.service'

const noSharedGrants: CollaborationGrantsReader = {
  listProjectGrantIdsForUser: async () => [],
  listWorkflowGrantIdsForUser: async () => [],
  listResourcesWithCollaborators: async () => ({ projectIds: [], workflowIds: [] }),
}

const lifecycleFor = (projects: FakeProjectRepository) => ({
  deleteEpisode: async () => false,
  deleteProject: (input: Parameters<FakeProjectRepository['delete']>[0]) => projects.delete(input),
})

class EmptyWorkflowPreviewRepository {
  async listLatestImagePreviews() {
    return new Map()
  }
}

class FailingSecondWorkflowMigrator implements StoryAssetScopeMigrator {
  readonly moved: Array<{ projectId: string; workflowId: string }> = []
  readonly restored: Array<{ moved: MovedStoryAsset[]; projectId: string; workflowId: string }> = []

  async moveWorkflowAssetsToProject(
    _accountId: string,
    workflowId: string,
    projectId: string,
  ): Promise<{ moved: MovedStoryAsset[] }> {
    if (workflowId === 'workflow_second') {
      throw new Error('story asset migration failed')
    }
    this.moved.push({ projectId, workflowId })
    return {
      moved: [{
        assetId: 'story_asset_first',
        fromRefKey: 'char_first',
        toRefKey: 'char_first',
      }],
    }
  }

  async restoreWorkflowAssetsFromProject(input: {
    accountId: string
    moved: MovedStoryAsset[]
    projectId: string
    workflowId: string
  }): Promise<void> {
    this.restored.push({
      moved: input.moved,
      projectId: input.projectId,
      workflowId: input.workflowId,
    })
  }
}

class FailingRestoreMigrator extends FailingSecondWorkflowMigrator {
  override async restoreWorkflowAssetsFromProject(): Promise<void> {
    throw new Error('story asset restore failed')
  }
}

describe('ProjectsService', () => {
  test('rolls back created project and completed story asset moves when project creation migration fails', async () => {
    const workflowDefinitions = new FakeWorkflowDefinitionRepository()
    const projects = new FakeProjectRepository(workflowDefinitions)
    const migrator = new FailingSecondWorkflowMigrator()
    const service = new ProjectsService(
      projects,
      workflowDefinitions,
      new WorkflowPreviewHydrator(new EmptyWorkflowPreviewRepository()),
      noSharedGrants,
      lifecycleFor(projects),
      migrator,
    )
    const timestamp = new Date().toISOString()
    await workflowDefinitions.create({
      accountId: 'account_1',
      id: 'workflow_first',
      name: 'First',
      timestamp,
      version: 1,
    })
    await workflowDefinitions.create({
      accountId: 'account_1',
      id: 'workflow_second',
      name: 'Second',
      timestamp,
      version: 1,
    })

    await expect(service.createProject('account_1', {
      name: 'Broken project',
      workflowIds: ['workflow_first', 'workflow_second'],
    })).rejects.toThrow('story asset migration failed')

    expect(migrator.moved.map((item) => item.workflowId)).toEqual(['workflow_first'])
    expect(migrator.restored).toHaveLength(1)
    expect(migrator.restored[0]).toMatchObject({
      moved: [{
        assetId: 'story_asset_first',
        fromRefKey: 'char_first',
        toRefKey: 'char_first',
      }],
      workflowId: 'workflow_first',
    })
    const overview = await projects.listOverview('account_1')
    expect(overview.projects).toEqual([])
    expect(overview.ungroupedWorkflows.map((workflow) => workflow.id).sort()).toEqual([
      'workflow_first',
      'workflow_second',
    ])
  })

  test('keeps the created project visible when migration rollback fails', async () => {
    const workflowDefinitions = new FakeWorkflowDefinitionRepository()
    const projects = new FakeProjectRepository(workflowDefinitions)
    const migrator = new FailingRestoreMigrator()
    const service = new ProjectsService(
      projects,
      workflowDefinitions,
      new WorkflowPreviewHydrator(new EmptyWorkflowPreviewRepository()),
      noSharedGrants,
      lifecycleFor(projects),
      migrator,
    )
    const timestamp = new Date().toISOString()
    await workflowDefinitions.create({
      accountId: 'account_1',
      id: 'workflow_first',
      name: 'First',
      timestamp,
      version: 1,
    })
    await workflowDefinitions.create({
      accountId: 'account_1',
      id: 'workflow_second',
      name: 'Second',
      timestamp,
      version: 1,
    })

    await expect(service.createProject('account_1', {
      name: 'Broken project',
      workflowIds: ['workflow_first', 'workflow_second'],
    })).rejects.toThrow('story asset restore failed')

    const overview = await projects.listOverview('account_1')
    expect(overview.projects).toHaveLength(1)
    expect(overview.projects[0]?.workflows.map((workflow) => workflow.id)).toEqual([
      'workflow_first',
      'workflow_second',
    ])
    expect(overview.ungroupedWorkflows).toEqual([])
  })
})


test('canvas overview hides episode canvases in owned, ungrouped and shared resources before loading previews', async () => {
  const definitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(definitions)
  const series = new FakeSeriesRepository()
  const timestamp = new Date().toISOString()
  const previews: string[] = []
  const service = new ProjectsService(projects, definitions, new WorkflowPreviewHydrator({
    listLatestImagePreviews: async ids => { previews.push(...ids); return new Map() },
  }), {
    ...noSharedGrants,
    listProjectGrantIdsForUser: async () => ['shared_project'],
    listWorkflowGrantIdsForUser: async () => ['shared_episode_direct', 'shared_canvas_direct'],
  }, lifecycleFor(projects), undefined, series)
  for (const [accountId, ids] of [
    ['owner', ['owned_episode', 'owned_canvas', 'legacy_ungrouped_episode', 'loose_canvas', 'workflow_episode_provisioning']],
    ['collaborator', ['shared_episode', 'shared_canvas', 'shared_episode_direct', 'shared_canvas_direct']],
  ] as const) {
    for (const id of ids) await definitions.create({ accountId, id, name: id, version: 1, timestamp })
  }
  await projects.create({ accountId: 'owner', id: 'owned_project', name: 'Owned', workflowIds: ['owned_episode', 'owned_canvas'], timestamp })
  await projects.create({ accountId: 'collaborator', id: 'shared_project', name: 'Shared', workflowIds: ['shared_episode', 'shared_canvas'], timestamp })
  await projects.create({ accountId: 'collaborator', id: 'private_project', name: 'Private', workflowIds: ['shared_episode_direct', 'shared_canvas_direct'], timestamp })
  for (const [accountId, projectId, workflowId, episodeNumber] of [
    ['owner', 'owned_project', 'owned_episode', 1],
    ['owner', 'owned_project', 'legacy_ungrouped_episode', 2],
    ['collaborator', 'shared_project', 'shared_episode', 1],
    ['collaborator', 'private_project', 'shared_episode_direct', 1],
  ] as const) await series.createEpisode({ accountId, projectId, workflowId, episodeNumber, id: `episode_${workflowId}`, title: 'Episode', timestamp })

  const overview = await service.listOverview('viewer', 'owner')
  expect(overview.projects.map(project => [project.id, project.isSeries, project.workflows.map(workflow => workflow.id)])).toEqual([
    ['owned_project', true, ['owned_canvas']], ['shared_project', true, ['shared_canvas']],
  ])
  expect(overview.ungroupedWorkflows.map(workflow => workflow.id).sort()).toEqual(['loose_canvas', 'shared_canvas_direct'])
  expect(overview.ungroupedWorkflows.find(workflow => workflow.id === 'shared_canvas_direct')?.shared).toBe(true)
  expect(previews.sort()).toEqual(['loose_canvas', 'owned_canvas', 'shared_canvas', 'shared_canvas_direct'])
  // Listing is a presentation filter; the underlying episode and its canvas still exist.
  expect(await definitions.findById('owned_episode')).toBeDefined()
  expect(await series.findEpisodeByWorkflow('owner', 'owned_episode')).toBeDefined()
  expect((await service.getProject('collaborator', 'shared_project')).workflows.map(workflow => workflow.id)).toEqual(['shared_canvas'])
})

test('legacy episode canvases remain hidden without any visible project memberships', async () => {
  const definitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(definitions)
  const series = new FakeSeriesRepository()
  const timestamp = new Date().toISOString()
  for (const id of ['legacy_episode', 'standalone']) await definitions.create({ accountId: 'owner', id, name: id, version: 1, timestamp })
  await series.createEpisode({ accountId: 'owner', projectId: 'legacy_project', workflowId: 'legacy_episode', episodeNumber: 1, id: 'episode', title: 'Episode', timestamp })
  const service = new ProjectsService(projects, definitions, new WorkflowPreviewHydrator(new EmptyWorkflowPreviewRepository()), noSharedGrants, lifecycleFor(projects), undefined, series)
  const overview = await service.listOverview('viewer', 'owner')
  expect(overview.projects).toEqual([])
  expect(overview.ungroupedWorkflows.map(workflow => workflow.id)).toEqual(['standalone'])
})

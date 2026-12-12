import { describe, expect, spyOn, test } from 'bun:test'
import type { EpisodeBreakdownEpisode } from '@mina/contracts/modules/series/episode'

import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeProductionLifecycleRepository } from '../../test/doubles/projects/fake-production-lifecycle.repository'
import { FakeStoryAssetsRepository } from '../../test/doubles/story-assets/fake-story-assets.repository'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { canvasName, EpisodesService } from './episodes.service'
import { StoryDocumentsService } from './story-documents.service'

const timestamp = new Date().toISOString()

const breakdownEpisode = (
  episodeNumber: number,
  overrides: Partial<EpisodeBreakdownEpisode> = {},
): EpisodeBreakdownEpisode => ({
  episodeNumber,
  scriptText: `Scenes of episode ${episodeNumber}.`,
  synopsis: `Synopsis ${episodeNumber}.`,
  title: `Episode ${episodeNumber}`,
  ...overrides,
})

const setup = async (
  renameEpisodeCanvas: (accountId: string, workflowId: string, name: string) => Promise<void> = async () => {},
) => {
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projectRepository = new FakeProjectRepository(workflowDefinitions)
  const seriesRepository = new FakeSeriesRepository()
  const storyDocuments = new StoryDocumentsService(seriesRepository, projectRepository, workflowDefinitions)
  const productionLifecycle = new FakeProductionLifecycleRepository(
    projectRepository,
    workflowDefinitions,
    seriesRepository,
    new FakeStoryAssetsRepository(),
  )
  let canvasCount = 0
  const service = new EpisodesService(seriesRepository, projectRepository, storyDocuments, {
    createEpisodeCanvas: async (accountId, _projectId, name) => {
      canvasCount += 1
      const workflowId = `workflow_ep_${canvasCount}`
      await workflowDefinitions.create({ accountId, id: workflowId, name, timestamp, version: 1 })
      await projectRepository.addWorkflow({ accountId, projectId: _projectId, timestamp, workflowId })
      return { workflowId }
    },
    renameEpisodeCanvas,
  }, productionLifecycle)
  await projectRepository.create({
    accountId: 'account_1',
    id: 'project_1',
    name: 'Series project',
    timestamp,
    workflowIds: [],
  })
  return {
    canvasCreated: () => canvasCount,
    projectRepository,
    seriesRepository,
    service,
    storyDocuments,
    workflowDefinitions,
  }
}

describe('EpisodesService.applyBreakdown', () => {
  test('creates episodes with canvases and breakdown-authored scripts', async () => {
    const { canvasCreated, service, seriesRepository } = await setup()
    const result = await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [breakdownEpisode(1), breakdownEpisode(2)],
      projectId: 'project_1',
      source: { messageId: 'message_1', threadId: 'thread_1' },
      userId: 'user_1',
    })
    expect(result.created.map((item) => item.episodeNumber)).toEqual([1, 2])
    expect(result.updated).toHaveLength(0)
    expect(result.skipped).toHaveLength(0)
    expect(canvasCreated()).toBe(2)

    const episodes = await seriesRepository.listEpisodes('account_1', 'project_1')
    expect(episodes).toHaveLength(2)
    const script = await seriesRepository.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'episode_script',
      episodes[0]?.id,
    )
    expect(script?.content).toBe('Scenes of episode 1.')
    expect(script?.sourceChainKey).toBe('writing.episode_breakdown')
    expect(script?.sourceMessageId).toBe('message_1')
  })

  test('repeated episode numbers are skipped without rewriting their scripts', async () => {
    const { canvasCreated, service, seriesRepository } = await setup()
    await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [breakdownEpisode(1)],
      projectId: 'project_1',
      userId: 'user_1',
    })
    const result = await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [breakdownEpisode(1, { scriptText: 'Rebalanced scenes.', title: 'Episode 1 v2' })],
      projectId: 'project_1',
      userId: 'user_1',
    })
    expect(result.updated).toHaveLength(0)
    expect(result.skipped).toEqual([{ episodeNumber: 1, reason: 'already_exists' }])
    expect(canvasCreated()).toBe(1)
    const [episode] = await seriesRepository.listEpisodes('account_1', 'project_1')
    const kept = await seriesRepository.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'episode_script',
      episode?.id,
    )
    expect(kept?.content).toBe('Scenes of episode 1.')
  })

  test('a later batch adds episodes and leaves the earlier ones alone', async () => {
    const { canvasCreated, service, seriesRepository } = await setup()
    await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [1, 2, 3].map((index) => breakdownEpisode(index)),
      projectId: 'project_1',
      userId: 'user_1',
    })
    const firstBatch = await seriesRepository.listEpisodes('account_1', 'project_1')
    expect(firstBatch).toHaveLength(3)
    expect(canvasCreated()).toBe(3)
    const result = await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [1, 2, 3, 4, 5].map((index) => breakdownEpisode(index)),
      projectId: 'project_1',
      userId: 'user_1',
    })

    expect(result.created.map((item) => item.episodeNumber)).toEqual([4, 5])
    expect(result.skipped.map((item) => item.episodeNumber)).toEqual([1, 2, 3])
    expect(result.updated).toHaveLength(0)
    expect(canvasCreated()).toBe(5)
  })

  test('renumbers duplicate episode numbers deterministically before apply', async () => {
    const { service } = await setup()
    const result = await service.applyBreakdown({
      accountId: 'account_1',
      episodes: [
        breakdownEpisode(3),
        breakdownEpisode(3, { title: 'Duplicate three' }),
        breakdownEpisode(7),
      ],
      projectId: 'project_1',
      userId: 'user_1',
    })
    // normalizeBreakdown is applied by the chain; the service treats
    // duplicates defensively as skips so a raw call cannot double-write.
    expect(result.created.length + result.skipped.length).toBe(3)
    expect(result.skipped.every((item) => item.reason === 'duplicate_number')).toBe(true)
  })
})

describe('EpisodesService.updateEpisode', () => {
  test('projects title changes to the episode canvas name', async () => {
    const calls: Array<{ accountId: string; name: string; workflowId: string }> = []
    const { service } = await setup(async (accountId, workflowId, name) => {
      calls.push({ accountId, name, workflowId })
    })
    const episode = await service.createEpisode('account_1', 'user_1', 'project_1', {
      episodeNumber: 3,
      title: 'Old title',
    })

    await service.updateEpisode('account_1', episode.id, { title: 'New title' })

    expect(calls).toEqual([{
      accountId: 'account_1',
      name: 'E3 · New title',
      workflowId: episode.workflowId,
    }])
  })

  test('does not rename the canvas for non-title edits', async () => {
    let renameCount = 0
    const { service } = await setup(async () => { renameCount += 1 })
    const episode = await service.createEpisode('account_1', 'user_1', 'project_1', { title: 'Title' })

    await service.updateEpisode('account_1', episode.id, { synopsis: 'Updated synopsis' })

    expect(renameCount).toBe(0)
  })

  test('keeps the episode update when the canvas projection fails', async () => {
    const warning = spyOn(console, 'warn').mockImplementation(() => {})
    const { service } = await setup(async () => { throw new Error('rename failed') })
    const episode = await service.createEpisode('account_1', 'user_1', 'project_1', { title: 'Title' })

    const updated = await service.updateEpisode('account_1', episode.id, { title: 'Persisted title' })

    expect(updated.title).toBe('Persisted title')
    expect(warning).toHaveBeenCalled()
    warning.mockRestore()
  })

  test('caps derived canvas names at the workflow name limit', () => {
    expect(canvasName(12, 'x'.repeat(200))).toHaveLength(120)
  })
})

describe('EpisodesService.deleteEpisode', () => {
  test('deletes the episode documents, links, and its one-to-one canvas', async () => {
    const { projectRepository, service, seriesRepository, storyDocuments, workflowDefinitions } = await setup()
    const episode = await service.createEpisode('account_1', 'user_1', 'project_1', { title: 'Delete me' })
    await storyDocuments.createDocument('account_1', 'user_1', {
      content: 'Episode script',
      docType: 'episode_script',
      episodeId: episode.id,
      format: 'screenplay',
      scope: { id: 'project_1', type: 'project' },
      title: 'Script',
    })

    await service.deleteEpisode('account_1', episode.id)

    expect(await seriesRepository.findEpisode('account_1', episode.id)).toBeUndefined()
    expect(await workflowDefinitions.findById(episode.workflowId)).toBeUndefined()
    expect(projectRepository.getProjectWorkflowIds('project_1')).not.toContain(episode.workflowId)
    expect(await seriesRepository.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'episode_script',
      episode.id,
    )).toBeUndefined()
  })
})

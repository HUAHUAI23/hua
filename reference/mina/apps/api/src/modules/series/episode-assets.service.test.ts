import { describe, expect, test } from 'bun:test'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { FakeSeriesRepository, FakeStoryAssetsRepository } from '../../test/doubles'
import type { StoryAssetWorkflowEventPublisher } from '../story-assets/story-asset-workflow-event-publisher'
import { EpisodeAssetsService } from './episode-assets.service'

const timestamp = '2026-06-18T00:00:00.000Z'
const accountId = 'account_1'
const projectId = 'project_1'

const createHarness = async () => {
  const series = new FakeSeriesRepository()
  const storyAssets = new FakeStoryAssetsRepository()
  const published: Array<{ assetId?: string | undefined; scope: AssetScope }> = []
  const eventPublisher: StoryAssetWorkflowEventPublisher = {
    publishChanged: async (input) => {
      published.push({ assetId: input.assetId, scope: input.scope })
    },
  }
  const episode = await series.createEpisode({
    accountId,
    episodeNumber: 1,
    id: 'episode_1',
    projectId,
    timestamp,
    title: 'Episode 1',
    workflowId: 'workflow_1',
  })
  const asset = await storyAssets.createAsset({
    accountId,
    assetType: 'character',
    defaultVariant: { id: 'variant_1', refKey: 'hero@default', stateKey: 'default', title: 'Default' },
    id: 'story_asset_1',
    name: 'Hero',
    refKey: 'hero',
    scope: { id: projectId, type: 'project' },
    timestamp,
  })
  return {
    asset,
    episode,
    published,
    storyAssets,
    service: new EpisodeAssetsService(series, storyAssets, eventPublisher),
  }
}

describe('EpisodeAssetsService membership events', () => {
  test('linking an asset to an episode announces the change on its project scope', async () => {
    const { asset, published, service } = await createHarness()

    await service.addManualLink(accountId, 'episode_1', asset.id)

    expect(published).toEqual([{ assetId: asset.id, scope: { id: projectId, type: 'project' } }])
  })

  test('unlinking and re-recording usages both announce the change', async () => {
    const { asset, published, service } = await createHarness()
    await service.addManualLink(accountId, 'episode_1', asset.id)

    await service.recordUsages(accountId, 'episode_1', asset.id, [{ variantId: 'variant_1' }], true)
    await service.removeLink(accountId, 'episode_1', asset.id)

    // Membership drives which asset, at which variant, the studio rail reads -- an open rail on
    // another client has no other way to learn any of these three changed.
    expect(published).toHaveLength(3)
    expect(published.every((event) => event.scope.id === projectId)).toBe(true)
  })

  test('extraction runs announce the episode links they recorded', async () => {
    const { asset, published, service } = await createHarness()

    await service.recordExtractedLinks(accountId, 'episode_1', [asset.id])

    expect(published).toEqual([{ assetId: undefined, scope: { id: projectId, type: 'project' } }])
  })

  test('an extraction run that recorded nothing stays silent', async () => {
    const { published, service } = await createHarness()

    await service.recordExtractedLinks(accountId, 'episode_1', [])

    expect(published).toEqual([])
  })
})


test('episode usages accumulate several states and views; invalid ownership is rejected', async () => {
  const { asset, service, storyAssets } = await createHarness()
  await storyAssets.createVariant({ accountId, storyAssetId: asset.id, id: 'school', stateKey: 'school', refKey: 'var_school', title: '校服', isDefault: false, sortOrder: 1, timestamp })
  await service.addManualLink(accountId, 'episode_1', asset.id)
  await service.recordUsages(accountId, 'episode_1', asset.id, [{ variantId: 'variant_1', segmentKey: 'border' }])
  await service.recordUsages(accountId, 'episode_1', asset.id, [{ variantId: 'school', segmentKey: 'classroom', renderKeys: ['identity_anchor'] }])
  await service.recordUsages(accountId, 'episode_1', asset.id, [{ variantId: 'school', segmentKey: 'classroom', renderKeys: ['identity_anchor'] }])
  const [item] = await service.listForEpisode(accountId, 'episode_1')
  expect(item?.usages).toHaveLength(2)
  await expect(service.recordUsages(accountId, 'episode_1', asset.id, [{ variantId: 'another-assets-state' }])).rejects.toThrow()
})

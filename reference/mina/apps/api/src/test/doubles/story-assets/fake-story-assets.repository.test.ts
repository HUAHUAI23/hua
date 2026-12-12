import { describe, expect, test } from 'bun:test'

import { FakeStoryAssetsRepository } from './fake-story-assets.repository'

describe('FakeStoryAssetsRepository', () => {
  test('requires voice updates to match the owning story asset', async () => {
    const repository = new FakeStoryAssetsRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    const firstAsset = await repository.createAsset({
      accountId: 'account_1',
      assetType: 'character',
      defaultVariant: { id: 'variant_1', refKey: 'var_first-base', stateKey: 'base', title: '默认造型' },
      id: 'story_asset_1',
      name: 'First',
      refKey: 'char_first',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })
    const secondAsset = await repository.createAsset({
      accountId: 'account_1',
      assetType: 'character',
      defaultVariant: { id: 'variant_2', refKey: 'var_second-base', stateKey: 'base', title: '默认造型' },
      id: 'story_asset_2',
      name: 'Second',
      refKey: 'char_second',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })
    const secondVoice = await repository.createVoice({
      accountId: 'account_1',
      id: 'story_asset_voice_2',
      isPrimary: true,
      mediaObjectId: 'media_voice_2',
      note: 'Original note',
      refKey: 'voice_second',
      storyAssetId: secondAsset.id,
      timestamp,
    })

    const wrongParentUpdate = await repository.updateVoice({
      accountId: 'account_1',
      note: 'Wrong parent update',
      storyAssetId: firstAsset.id,
      timestamp: '2026-01-01T00:01:00.000Z',
      voiceId: secondVoice.id,
    })

    expect(wrongParentUpdate).toBeUndefined()
    await expect(repository.findAssetById('account_1', secondAsset.id)).resolves.toMatchObject({
      voices: [expect.objectContaining({ id: secondVoice.id, note: 'Original note' })],
    })

    const owningParentUpdate = await repository.updateVoice({
      accountId: 'account_1',
      note: 'Updated note',
      storyAssetId: secondAsset.id,
      timestamp: '2026-01-01T00:02:00.000Z',
      voiceId: secondVoice.id,
    })

    expect(owningParentUpdate).toMatchObject({ id: secondVoice.id, note: 'Updated note' })
  })
})

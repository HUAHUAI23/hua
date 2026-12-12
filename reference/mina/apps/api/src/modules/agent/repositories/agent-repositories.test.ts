import { describe, expect, test } from 'bun:test'

import { FakeChatRepository } from '../../../test/doubles/chat/fake-chat.repository'
import { FakeAgentPlansRepository } from '../../../test/doubles/agent/fake-agent-plans.repository'
import { FakeGenerationProfilesRepository } from '../../../test/doubles/agent/fake-generation-profiles.repository'
import { FakeStyleProfilesRepository } from '../../../test/doubles/agent/fake-style-profiles.repository'
import { FakeStoryAssetsRepository } from '../../../test/doubles/story-assets/fake-story-assets.repository'
import { buildCreateAgentPlanInput } from '../../../test/builders/agent/agent-plan-builder'
import { buildUpsertGenerationProfileInput } from '../../../test/builders/agent/generation-profile-builder'
import { buildCreateStoryAssetInput } from '../../../test/builders/story-assets/story-asset-builder'

const timestamp = '2026-01-01T00:00:00.000Z'

describe('agent collaboration repositories', () => {
  test('story asset ref keys are unique for active rows and reusable after soft delete', async () => {
    const repository = new FakeStoryAssetsRepository()

    await repository.createAsset(buildCreateStoryAssetInput({
      id: 'asset_1',
      refKey: 'char_lihua',
    }))

    await expect(repository.createAsset(buildCreateStoryAssetInput({
      id: 'asset_2',
      refKey: 'char_lihua',
    }))).rejects.toThrow('story_assets_scope_ref_key_uidx')

    expect(await repository.softDeleteAsset({
      accountId: 'account_test',
      assetId: 'asset_1',
      timestamp,
    })).toBe(true)

    await expect(repository.createAsset(buildCreateStoryAssetInput({
      id: 'asset_3',
      refKey: 'char_lihua',
    }))).resolves.toMatchObject({
      id: 'asset_3',
      refKey: 'char_lihua',
    })
  })

  test('story asset images allow only one active primary image per asset', async () => {
    const repository = new FakeStoryAssetsRepository()
    await repository.createAsset(buildCreateStoryAssetInput({ id: 'asset_1' }))

    await repository.createImage({
      accountId: 'account_test',
      id: 'image_1',
      isPrimary: true,
      mediaObjectId: 'media_1',
      refKey: 'img_a1',
      sortOrder: 0,
      storyAssetId: 'asset_1',
      timestamp,
      variantId: 'story_asset_variant_1',
    })

    await expect(repository.createImage({
      accountId: 'account_test',
      id: 'image_2',
      isPrimary: true,
      mediaObjectId: 'media_2',
      refKey: 'img_a2',
      sortOrder: 1,
      storyAssetId: 'asset_1',
      timestamp,
      variantId: 'story_asset_variant_1',
    })).rejects.toThrow('story_asset_images_primary_uidx')

    await expect(repository.createImage({
      accountId: 'account_test',
      id: 'image_3',
      isPrimary: false,
      mediaObjectId: 'media_3',
      refKey: 'img_a3',
      sortOrder: 2,
      storyAssetId: 'asset_1',
      timestamp,
      variantId: 'story_asset_variant_1',
    })).resolves.toMatchObject({
      id: 'image_3',
      isPrimary: false,
    })
  })

  test('generation profile layers keep each kind independent and never touch the account row', async () => {
    const repository = new FakeGenerationProfilesRepository()
    await repository.upsertProfile(buildUpsertGenerationProfileInput({ id: 'profile_account' }))
    const scope = { id: 'project_test', type: 'project' as const }
    const defaults = buildUpsertGenerationProfileInput()
    await repository.upsertLayer({
      accountId: 'account_test',
      id: 'profile_project',
      imageDefaults: null,
      scope,
      timestamp: defaults.timestamp,
      videoDefaults: defaults.videoDefaults,
    })

    await expect(repository.findLayer({ accountId: 'account_test', scope })).resolves.toMatchObject({
      imageDefaults: null,
      videoDefaults: { model: defaults.videoDefaults.model },
    })
    await expect(repository.findLayer({ accountId: 'account_other', scope })).resolves.toBeUndefined()
    await expect(repository.findAccountProfile('account_test')).resolves.toMatchObject({ id: 'profile_account' })
  })

  test('style profiles are isolated by account as well as scope', async () => {
    const repository = new FakeStyleProfilesRepository()
    const scope = { id: 'project_same', type: 'project' as const }
    const first = await repository.upsertByScope({
      accountId: 'account_1',
      id: 'style_1',
      image: { prompt: 'First account image style' },
      referenceNotes: [],
      scope,
      summary: 'First account style',
      timestamp,
      video: { prompt: 'First account video style' },
    })
    const second = await repository.upsertByScope({
      accountId: 'account_2',
      id: 'style_2',
      image: { prompt: 'Second account image style' },
      referenceNotes: [],
      scope,
      summary: 'Second account style',
      timestamp,
      video: { prompt: 'Second account video style' },
    })

    await expect(repository.findByScope({ accountId: 'account_1', scope })).resolves.toEqual(first)
    await expect(repository.findByScope({ accountId: 'account_2', scope })).resolves.toEqual(second)
  })

  test('agent plans read back with ordered items', async () => {
    const repository = new FakeAgentPlansRepository()
    await repository.createPlan(buildCreateAgentPlanInput({
      id: 'plan_1',
      items: [
        {
          id: 'item_2',
          itemIndex: 2,
          sourceText: 'Shot 2',
          status: 'blocked',
          title: 'Shot 2',
        },
        {
          id: 'item_1',
          itemIndex: 1,
          sourceText: 'Shot 1',
          status: 'planned',
          title: 'Shot 1',
        },
      ],
      status: 'blocked',
    }))

    await expect(repository.findPlanById({
      accountId: 'account_test',
      planId: 'plan_1',
    })).resolves.toMatchObject({
      id: 'plan_1',
      items: [
        { id: 'item_1', itemIndex: 1 },
        { id: 'item_2', itemIndex: 2 },
      ],
      status: 'blocked',
    })
  })

  test('agent plans can be listed by ids for trace diagnostics', async () => {
    const repository = new FakeAgentPlansRepository()
    await repository.createPlan(buildCreateAgentPlanInput({
      id: 'plan_1',
      timestamp: '2026-01-01T00:00:00.000Z',
    }))
    await repository.createPlan(buildCreateAgentPlanInput({
      id: 'plan_2',
      timestamp: '2026-01-01T00:00:01.000Z',
    }))
    await repository.createPlan(buildCreateAgentPlanInput({
      accountId: 'account_other',
      id: 'plan_other',
      timestamp: '2026-01-01T00:00:02.000Z',
    }))

    await expect(repository.listPlansByIds({
      accountId: 'account_test',
      planIds: ['plan_2', 'plan_missing', 'plan_1', 'plan_other'],
    })).resolves.toMatchObject([
      { accountId: 'account_test', id: 'plan_1' },
      { accountId: 'account_test', id: 'plan_2' },
    ])
  })

  test('chat assistant runs persist the selected chain key', async () => {
    const repository = new FakeChatRepository()
    await repository.createThread({
      accountId: 'account_test',
      id: 'thread_1',
      timestamp,
    })
    await repository.createMessageWithAssistantRun({
      accountId: 'account_test',
      assistantMessageId: 'message_assistant',
      assistantRunId: 'run_1',
      chainKey: 'writing.storyboard',
      maxAttempts: 3,
      parts: [{ type: 'text', text: 'write storyboard' }],
      threadId: 'thread_1',
      timestamp,
      userId: 'user_1',
      userMessageId: 'message_user',
    })

    await expect(repository.claimNextAssistantRun({
      threadId: 'thread_1',
      timestamp,
    })).resolves.toMatchObject({
      chainKey: 'writing.storyboard',
      id: 'run_1',
      status: 'running',
    })
  })
})

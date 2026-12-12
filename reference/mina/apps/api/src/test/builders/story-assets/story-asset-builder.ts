import type { CreateStoryAssetRecordInput } from '../../../modules/story-assets/story-assets.repository'

const timestamp = '2026-01-01T00:00:00.000Z'

export const buildCreateStoryAssetInput = (
  patch: Partial<CreateStoryAssetRecordInput> = {},
): CreateStoryAssetRecordInput => ({
  accountId: patch.accountId ?? 'account_test',
  assetType: patch.assetType ?? 'character',
  attributes: patch.attributes ?? {},
  defaultVariant: patch.defaultVariant ?? {
    id: 'story_asset_variant_1',
    refKey: 'var_lihua-base',
    stateKey: 'base',
    title: '默认造型',
  },
  id: patch.id ?? 'story_asset_1',
  name: patch.name ?? 'Li Hua',
  scope: patch.scope ?? { id: 'project_test', type: 'project' },
  refKey: patch.refKey ?? 'char_lihua',
  timestamp: patch.timestamp ?? timestamp,
  ...(patch.createdByUserId ? { createdByUserId: patch.createdByUserId } : {}),
  ...(patch.description ? { description: patch.description } : {}),
})

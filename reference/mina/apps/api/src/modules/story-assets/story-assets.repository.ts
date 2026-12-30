import type {
  AssetScope,
  StoryAsset,
  StoryAssetImage,
  StoryAssetImageProfile,
  StoryAssetProductionRecipe,
  StoryAssetProductionContext,
  StoryAssetSummary,
  StoryAssetType,
  StoryAssetVariant,
  StoryAssetVoice,
} from '@mina/contracts/modules/story-assets'

export interface CreateStoryAssetRecordInput {
  accountId: string
  aliases?: string[]
  assetType: StoryAssetType
  attributes?: Record<string, string | number | boolean>
  createdByUserId?: string
  description?: string
  defaultVariant: {
    id: string
    refKey: string
    stateKey: string
    title: string
    productionContext?: StoryAssetProductionContext
  }
  id: string
  name: string
  refKey: string
  scope: AssetScope
  timestamp: string
}

export interface UpdateStoryAssetRecordInput {
  accountId: string
  aliases?: string[]
  assetId: string
  attributes?: Record<string, string | number | boolean>
  description?: string | null
  name?: string
  productionRecipe?: StoryAssetProductionRecipe | null
  timestamp: string
}

export interface CreateStoryAssetImageRecordInput {
  accountId: string
  id: string
  isPrimary: boolean
  mediaObjectId: string
  profile?: StoryAssetImageProfile
  refKey: string
  sortOrder: number
  storyAssetId: string
  timestamp: string
  variantId: string
}

export interface CreateStoryAssetVariantRecordInput {
  productionContext?: StoryAssetProductionContext
  accountId: string
  description?: string
  id: string
  inheritsFromVariantId?: string
  isDefault: boolean
  originEpisodeId?: string
  refKey: string
  sortOrder: number
  stateKey: string
  storyAssetId: string
  timestamp: string
  title: string
}

export interface UpdateStoryAssetVariantRecordInput {
  productionContext?: StoryAssetProductionContext | null
  accountId: string
  description?: string | null
  inheritsFromVariantId?: string | null
  isDefault?: boolean
  productionRecipe?: StoryAssetProductionRecipe | null
  sortOrder?: number
  storyAssetId: string
  timestamp: string
  title?: string
  variantId: string
}

export interface UpdateStoryAssetImageRecordInput {
  expectedVariantId?: string
  accountId: string
  imageId: string
  isPrimary?: boolean
  profile?: StoryAssetImageProfile | null
  sortOrder?: number
  storyAssetId: string
  timestamp: string
  variantId?: string
}

export interface CreateStoryAssetVoiceRecordInput {
  accountId: string
  id: string
  isPrimary: boolean
  mediaObjectId: string
  note?: string
  refKey: string
  storyAssetId: string
  timestamp: string
}

export interface UpdateStoryAssetVoiceRecordInput {
  accountId: string
  isPrimary?: boolean
  note?: string | null
  storyAssetId: string
  timestamp: string
  voiceId: string
}

export interface SetPrimaryStoryAssetImageInput {
  /** Attach and select a chat image under the caller's lease, only while
   * the asset, state and previous primary still match the request. */
  guarded?: {
    commit?: import('../../db/client').CommitWrite
    assetVersion: string
    variantVersion: string
    previous?: Pick<StoryAssetImage, 'id' | 'updatedAt'>
    create?: CreateStoryAssetImageRecordInput
  }
  accountId: string
  imageId: string
  storyAssetId: string
  timestamp: string
  variantId: string
}

export interface SetPrimaryStoryAssetVoiceInput {
  accountId: string
  storyAssetId: string
  timestamp: string
  voiceId: string
}

export interface ListStoryAssetsInput {
  coversOnly?: boolean
  accountId: string
  /**
   * Caps how many assets are hydrated. Callers that only need working
   * context pass a limit so a large scope is never fully loaded; the
   * most recently updated assets are kept, because those are the ones
   * in play. Omit it for the complete-scope board listing.
   */
  limit?: number
  scope: AssetScope
  type?: StoryAssetType
}

export interface ListStoryAssetSummariesInput {
  accountId: string
  scope: AssetScope
}

export interface StoryAssetIdentityRecord {
  aliases: string[]
  id: string
  name: string
  refKey: string
}

export interface HydrateStoryAssetsInput {
  accountId: string
  assetIds: string[]
}

export interface MoveStoryAssetScopeInput {
  accountId: string
  assetId: string
  refKey: string
  scope: AssetScope
  timestamp: string
}

export interface MergeStoryAssetsRecordInput {
  accountId: string
  aliases: string[]
  sourceAssetId: string
  targetAssetId: string
  timestamp: string
}

export interface MergeStoryAssetsRecordResult {
  refRewrites: Array<{ fromRefKey: string; toRefKey: string }>
  target: StoryAsset
}

export interface StoryAssetsRepository {
  createAsset(input: CreateStoryAssetRecordInput): Promise<StoryAsset>
  createImage(input: CreateStoryAssetImageRecordInput): Promise<StoryAssetImage>
  createVoice(input: CreateStoryAssetVoiceRecordInput): Promise<StoryAssetVoice>
  createVariant(input: CreateStoryAssetVariantRecordInput): Promise<StoryAssetVariant>
  findAssetById(accountId: string, assetId: string): Promise<StoryAsset | undefined>
  findAssetByVariantId(accountId: string, variantId: string): Promise<StoryAsset | undefined>
  findAssetByRefKey(input: { accountId: string; refKey: string; scope: AssetScope }): Promise<StoryAsset | undefined>
  /**
   * Full hydration for a known set of assets. Runs pair it with
   * {@link StoryAssetsRepository.listAssetSummaries} so a large scope is
   * matched in full but hydrated only for what it renders.
   */
  hydrateAssets(input: HydrateStoryAssetsInput): Promise<StoryAsset[]>
  listAssets(input: ListStoryAssetsInput): Promise<StoryAsset[]>
  /** One-table projection used by identity conflict checks. */
  listAssetIdentities(input: ListStoryAssetSummariesInput): Promise<StoryAssetIdentityRecord[]>
  /** The whole scope, projected to what matching and dedup need. */
  listAssetSummaries(input: ListStoryAssetSummariesInput): Promise<StoryAssetSummary[]>
  mergeAssetInto(input: MergeStoryAssetsRecordInput): Promise<MergeStoryAssetsRecordResult | undefined>
  moveAssetScope(input: MoveStoryAssetScopeInput): Promise<StoryAsset | undefined>
  nextNumericRefOrdinal(input: { accountId: string; prefix: string; scope: AssetScope }): Promise<number>
  setPrimaryImage(input: SetPrimaryStoryAssetImageInput): Promise<StoryAssetImage | undefined>
  setPrimaryVoice(input: SetPrimaryStoryAssetVoiceInput): Promise<StoryAssetVoice | undefined>
  softDeleteAsset(input: { accountId: string; assetId: string; timestamp: string }): Promise<boolean>
  softDeleteImage(input: { accountId: string; imageId: string; storyAssetId: string; timestamp: string }): Promise<boolean>
  softDeleteVoice(input: { accountId: string; storyAssetId: string; timestamp: string; voiceId: string }): Promise<boolean>
  softDeleteVariant(input: { accountId: string; storyAssetId: string; timestamp: string; variantId: string }): Promise<boolean>
  updateAsset(input: UpdateStoryAssetRecordInput): Promise<StoryAsset | undefined>
  updateImage(input: UpdateStoryAssetImageRecordInput): Promise<StoryAssetImage | undefined>
  updateVoice(input: UpdateStoryAssetVoiceRecordInput): Promise<StoryAssetVoice | undefined>
  updateVariant(input: UpdateStoryAssetVariantRecordInput): Promise<StoryAssetVariant | undefined>
}

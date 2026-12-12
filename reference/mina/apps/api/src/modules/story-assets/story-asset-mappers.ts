import {
  StoryAssetImageSchema,
  StoryAssetSchema,
  StoryAssetVariantSchema,
  StoryAssetVoiceSchema,
  type StoryAsset,
  type StoryAssetImage,
  type StoryAssetVariant,
  type StoryAssetVoice,
} from '@mina/contracts/modules/story-assets'

import type {
  storyAssetImages,
  storyAssets,
  storyAssetVariants,
  storyAssetVoices,
} from '../../db/schema'

type StoryAssetRow = typeof storyAssets.$inferSelect
type StoryAssetImageRow = typeof storyAssetImages.$inferSelect
type StoryAssetVariantRow = typeof storyAssetVariants.$inferSelect
type StoryAssetVoiceRow = typeof storyAssetVoices.$inferSelect

export const toIso = (value: Date): string => value.toISOString()

export const storyAssetImageFromRow = (row: StoryAssetImageRow, origin?: string | null): StoryAssetImage =>
  StoryAssetImageSchema.parse({
    id: row.id,
    storyAssetId: row.storyAssetId,
    variantId: row.variantId,
    mediaObjectId: row.mediaObjectId,
    refKey: row.refKey,
    ...(row.profile ? { profile: row.profile } : {}),
    ...(origin === 'user_upload' ? { supplied: true } : {}),
    isPrimary: row.isPrimary,
    sortOrder: row.sortOrder,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export const storyAssetVariantFromRow = (row: StoryAssetVariantRow): StoryAssetVariant =>
  StoryAssetVariantSchema.parse({
    accountId: row.accountId,
    createdAt: toIso(row.createdAt),
    ...(row.description ? { description: row.description } : {}),
    id: row.id,
    ...(row.inheritsFromVariantId ? { inheritsFromVariantId: row.inheritsFromVariantId } : {}),
    isDefault: row.isDefault,
    ...(row.originEpisodeId ? { originEpisodeId: row.originEpisodeId } : {}),
    ...(row.productionRecipe ? { productionRecipe: row.productionRecipe } : {}),
    ...(row.productionContext ? { productionContext: row.productionContext } : {}),
    refKey: row.refKey,
    sortOrder: row.sortOrder,
    stateKey: row.stateKey,
    storyAssetId: row.storyAssetId,
    title: row.title,
    updatedAt: toIso(row.updatedAt),
  })

export const storyAssetVoiceFromRow = (row: StoryAssetVoiceRow): StoryAssetVoice =>
  StoryAssetVoiceSchema.parse({
    id: row.id,
    storyAssetId: row.storyAssetId,
    mediaObjectId: row.mediaObjectId,
    refKey: row.refKey,
    ...(row.note ? { note: row.note } : {}),
    isPrimary: row.isPrimary,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export const storyAssetFromRow = (
  row: StoryAssetRow,
  images: StoryAssetImage[] = [],
  voices: StoryAssetVoice[] = [],
  variants: StoryAssetVariant[] = [],
): StoryAsset =>
  StoryAssetSchema.parse({
    id: row.id,
    accountId: row.accountId,
    scope: { id: row.scopeId, type: row.scopeType },
    assetType: row.assetType,
    aliases: row.aliases,
    name: row.name,
    refKey: row.refKey,
    ...(row.description ? { description: row.description } : {}),
    attributes: row.attributes,
    ...(row.productionRecipe ? { productionRecipe: row.productionRecipe } : {}),
    images,
    variants,
    voices,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

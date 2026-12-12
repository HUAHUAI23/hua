/** Pure presentation rules shared by every story-asset surface. */
import type { StoryAsset, StoryAssetImage, StoryAssetType, StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import type { WebMessages } from '../../../lib/i18n-messages'

export const storyAssetTypeLabel = (m: WebMessages, type: StoryAssetType): string =>
  type === 'character' ? m.story_assets_type_character()
    : type === 'scene' ? m.story_assets_type_scene() : m.story_assets_type_prop()

type AssetWithVariants = Pick<StoryAsset, 'variants'>
type AssetWithImages = Pick<StoryAsset, 'images'>

export const defaultStoryAssetVariant = (
  asset: AssetWithVariants,
): StoryAssetVariant | undefined =>
  asset.variants.find((variant) => variant.isDefault)
  ?? [...asset.variants].sort((left, right) => left.sortOrder - right.sortOrder)[0]

export const storyAssetImagesForVariant = (
  asset: AssetWithImages,
  variantId: string | undefined,
): StoryAssetImage[] =>
  variantId
    ? asset.images
        .filter((image) => image.variantId === variantId)
        .sort((left, right) => left.sortOrder - right.sortOrder)
    : []

export const primaryStoryAssetImage = (
  asset: AssetWithImages,
  variantId: string | undefined,
): StoryAssetImage | undefined => {
  const images = storyAssetImagesForVariant(asset, variantId)
  return images.find((image) => image.isPrimary) ?? images[0]
}

export const defaultStoryAssetImage = (
  asset: AssetWithImages & AssetWithVariants,
): StoryAssetImage | undefined =>
  primaryStoryAssetImage(asset, defaultStoryAssetVariant(asset)?.id)

export const missingStoryAssetVariantCount = (
  asset: AssetWithImages & AssetWithVariants,
): number => {
  const variantIdsWithImages = new Set(asset.images.map((image) => image.variantId))
  return asset.variants.filter((variant) => !variantIdsWithImages.has(variant.id)).length
}

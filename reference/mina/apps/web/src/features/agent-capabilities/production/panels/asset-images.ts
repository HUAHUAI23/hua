import type { StoryAsset } from '@mina/contracts/modules/story-assets'

/** The image that stands for a state: its primary, else its first. */
export const stateImage = (asset: StoryAsset, variantId: string) => {
  const images = asset.images.filter(image => image.variantId === variantId)
  return images.find(image => image.isPrimary) ?? images[0]
}

export const defaultState = (asset: StoryAsset) => asset.variants.find(variant => variant.isDefault) ?? asset.variants[0]

/** The picture that stands for an asset: its default state's image, else any of its images. */
export const assetCover = (asset: StoryAsset) => {
  const base = defaultState(asset)
  return (base ? stateImage(asset, base.id) : undefined) ?? asset.images[0]
}

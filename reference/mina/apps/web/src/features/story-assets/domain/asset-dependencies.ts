import { assetAnchorRenderKey, assetStateDefaultImage,
  type AssetReferenceRequirement, type StoryAsset, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'

/** The image a reference is drawn over, named the way the library shows it. */
export interface AssetDependency {
  label: string
  /** False: there is no usable image yet, so generating this one prepares it first. */
  ready: boolean
}

/**
 * What generating one reference uses, in the same terms the generation itself follows: a derived
 * state or an extra view starts from an image of its own lineage. An asset image never draws in
 * another identity, and a plain main image of a default state uses nothing.
 */
export function assetReferenceDependencies(asset: StoryAsset, variant: StoryAssetVariant, reference: AssetReferenceRequirement | undefined,
  styleRevision?: string): AssetDependency[] {
  if (!reference) return []
  const anchor = assetAnchorRenderKey(asset.assetType)
  const base = reference.renderKey !== anchor ? variant : variant.isDefault ? undefined
    : asset.variants.find(item => item.id === variant.inheritsFromVariantId) ?? asset.variants.find(item => item.isDefault)
  return base ? [{ label: base.title, ready: Boolean(assetStateDefaultImage(asset, base, styleRevision ? { styleRevision } : {})) }] : []
}

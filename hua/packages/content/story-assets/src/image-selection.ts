import type { AssetDetail, AssetImage, ResolveImageOptions, VariantId } from './contract.ts'

function imageFor(asset: AssetDetail, variantId: VariantId): AssetImage | undefined {
  const images = asset.images.filter(image => image.variantId === variantId)
  return images.find(image => image.isPrimary) ?? images[0]
}

/**
 * Selects an available image by explicit reference, text state, episode binding, then default state.
 * @param asset - live asset and its variants and images.
 * @param options - prompt or script text and optional episode binding.
 * @returns The primary image in the first matching state that contains an image.
 */
export function selectAssetImage(asset: AssetDetail, options: ResolveImageOptions): AssetImage | undefined {
  const text = options.text ?? ''
  const explicit = [...text.matchAll(/(?<![a-z0-9_@])@(var_[a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9_-])/gi)]
    .map(match => asset.variants.find(variant => variant.refKey.toLowerCase() === match.at(1)?.toLowerCase()))
    .filter((variant): variant is (typeof asset.variants)[number] => variant !== undefined)
  for (const variant of explicit) {
    const image = imageFor(asset, variant.id)
    if (image) return image
  }
  const normalizedText = text.normalize('NFKC').toLocaleLowerCase('und')
  const stateMatch = asset.variants.filter(variant => variant.stateKey !== 'base'
    && (normalizedText.includes(variant.stateKey.normalize('NFKC').toLocaleLowerCase('und'))
      || normalizedText.includes(variant.title.normalize('NFKC').toLocaleLowerCase('und'))))
  for (const variant of stateMatch) {
    const image = imageFor(asset, variant.id)
    if (image) return image
  }
  if (options.episodeVariantId) {
    const image = imageFor(asset, options.episodeVariantId)
    if (image) return image
  }
  const base = asset.variants.find(variant => variant.stateKey === 'base')
  return base ? imageFor(asset, base.id) : undefined
}

/** Compact story asset text and its scope-local reference index. */
import type { AssetDetail, AssetManifest, ResolvedRef } from './contract.ts'

function label(value: string | null): string {
  return value ? ' ' + JSON.stringify(value) : ''
}

/**
 * Each line starts with @key. Indentation groups states under an asset and images
 * under a state. A star marks the primary image. User text is JSON-quoted so it
 * cannot introduce another line. Only the index contains internal identifiers.
 * @param assets - selected assets from a single scope.
 * @param includeImages - include image lines and their corresponding keys.
 * @returns Text and lookup entries generated together.
 */
export function buildAssetManifest(assets: readonly AssetDetail[], includeImages = true): AssetManifest {
  const lines: string[] = []
  const refs = new Map<string, ResolvedRef>()
  for (const asset of assets) {
    const assetId = asset.id
    lines.push(`@${asset.refKey}${label(asset.name)}${label(asset.description)}`)
    refs.set(asset.refKey, { kind: 'asset', assetId })
    const images = Map.groupBy(includeImages ? asset.images : [], image => image.variantId)
    for (const variant of asset.variants) {
      const variantId = variant.id
      lines.push(`  @${variant.refKey}${label(variant.title)}`)
      refs.set(variant.refKey, { kind: 'variant', assetId, variantId })
      for (const image of images.get(variantId) ?? []) {
        lines.push(`    @${image.refKey}${image.isPrimary ? ' *' : ''}${label(image.caption)}`)
        refs.set(image.refKey, { kind: 'image', assetId, variantId, imageId: image.id, mediaId: image.mediaId })
      }
    }
  }
  return { text: lines.join('\n'), refs }
}

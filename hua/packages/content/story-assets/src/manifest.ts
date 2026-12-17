/** Compact story asset text and its scope-local reference index. */
import { AssetError, type AssetDetail, type AssetManifest, type ManifestOptions, type ResolvedRef } from './contract.ts'

/** Prompt guidance for consumers of StoryAssets.manifest. */
export const ASSET_MANIFEST_FORMAT = '行首 @char_、@scene_、@prop_ 分别指角色、场景、道具。缩进两格的 @var_ 是上方资产的状态，四格的 @img_ 是上方状态的图片，* 表示主图。引号内是名称、描述或图片说明。仅引用行首完整的 @键。'

/**
 * @param assets - assets in creation order, already filtered by scope and type.
 * @param options - image visibility and conservative UTF-8 budget.
 * @returns Complete reference lines and their matching index. Labels that do not fit are omitted.
 */
export function buildAssetManifest(assets: Iterable<AssetDetail>, options: ManifestOptions = {}): AssetManifest {
  let remaining = options.maxTokens ?? 4096
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new AssetError('HUA_ASSET_INVALID_INPUT')
  const lines: string[] = []
  const refs = new Map<string, ResolvedRef>()

  function append(key: string, target: ResolvedRef, prefix: string, primary: boolean, ...labels: (string | null)[]) {
    let line = `${prefix}@${key}${primary ? ' *' : ''}`
    const size = Buffer.byteLength(line) + (lines.length ? 1 : 0)
    if (size > remaining) return false
    remaining -= size
    for (const value of labels) {
      if (!value) continue
      if (value.length > remaining) break
      const label = ' ' + JSON.stringify(value)
      const bytes = Buffer.byteLength(label)
      if (bytes > remaining) break
      line += label
      remaining -= bytes
    }
    lines.push(line)
    refs.set(key, target)
    return true
  }

  outer: for (const asset of assets) {
    const assetId = asset.id
    if (!append(asset.refKey, { kind: 'asset', assetId }, '', false, asset.name, asset.description)) break
    const images = Map.groupBy(options.includeImages === false ? [] : asset.images, image => image.variantId)
    for (const variant of asset.variants) {
      const variantId = variant.id
      if (!append(variant.refKey, { kind: 'variant', assetId, variantId }, '  ', false, variant.title)) break outer
      for (const image of images.get(variantId) ?? []) {
        if (!append(image.refKey, {
          kind: 'image', assetId, variantId, imageId: image.id, mediaId: image.mediaId,
        }, '    ', image.isPrimary, image.caption)) break outer
      }
    }
  }
  return { text: lines.join('\n'), refs }
}

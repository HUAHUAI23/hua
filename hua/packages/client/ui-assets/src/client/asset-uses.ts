import type { AssetDetail } from '@hua/story-assets/types'
import type { CanvasAssetLinks, CanvasAssetUse } from '@hua/ui-layout/client'

/**
 * Merge prompt and media references to all variants without repeating a shot.
 * @param links - Active canvas index.
 * @param detail - Asset and its live bindings.
 * @returns Distinct nodes, including nodes with identical titles.
 */
export function assetUses(links: CanvasAssetLinks | undefined, detail: AssetDetail | undefined) {
  if (!links || !detail) return []
  const keys = [detail.refKey, ...detail.variants.map(item => item.refKey),
    ...detail.images.flatMap(item => [item.refKey, item.mediaId]),
    ...detail.voices, ...detail.videos.map(item => item.mediaId)]
  const nodes = new Map<CanvasAssetUse['id'], CanvasAssetUse>()
  for (const key of keys) {
    for (const node of links.usage.get(key) ?? []) nodes.set(node.id, node)
  }
  return [...nodes.values()]
}

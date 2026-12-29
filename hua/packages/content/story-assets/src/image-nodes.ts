/** Reference image producers shared by the canvas panel and Host actions. */
import type { CanvasNode } from '@hua/contracts'
import type { AssetVariantId, MediaObjectId, NodeId } from '@hua/ids'

/**
 * @param nodes - Live nodes of one canvas, including all output versions.
 * @returns Lookup by intended look, then by a bound output. Inputs and prompt mentions are consumers.
 */
export function imageProducers(nodes: readonly CanvasNode[]) {
  const targets = new Map<AssetVariantId, NodeId>()
  const outputs = new Map<MediaObjectId, NodeId>()
  for (const { id, data } of nodes) {
    if (data.nodeType !== 'image_generation') continue
    if (data.assetVariantId) targets.set(data.assetVariantId, id)
    for (const version of data.mediaView.versions) {
      for (const media of version.mediaIds) outputs.set(media, id)
    }
  }
  return (variant: AssetVariantId, images: readonly { variantId: AssetVariantId; mediaId: MediaObjectId }[]) => {
    const target = targets.get(variant)
    if (target) return target
    for (const image of images) {
      if (image.variantId === variant && outputs.has(image.mediaId)) return outputs.get(image.mediaId)
    }
    return undefined
  }
}

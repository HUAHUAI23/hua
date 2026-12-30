/** Reference image producers shared by the canvas panel and Host actions. */
import type { CanvasNode } from '@hua/contracts'
import type { AssetVariantId, NodeId } from '@hua/ids'

/**
 * @param nodes - Live nodes of one canvas.
 * @returns Lookup by explicit target, then by a saved binding still on this canvas.
 */
export function imageProducers(nodes: readonly CanvasNode[]) {
  const targets = new Map<AssetVariantId, NodeId>()
  const unassigned = new Set<NodeId>()
  for (const { id, data } of nodes) {
    if (data.nodeType !== 'image_generation') continue
    if (data.assetVariantId) targets.set(data.assetVariantId, id)
    else unassigned.add(id)
  }
  return (variant: AssetVariantId, bindings: readonly { variantId: AssetVariantId; nodeId: NodeId }[] = []) =>
    targets.get(variant) ?? bindings.find(item => item.variantId === variant && unassigned.has(item.nodeId))?.nodeId
}

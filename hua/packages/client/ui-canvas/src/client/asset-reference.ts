import type { CanvasNode } from '@hua/contracts'
import { newSlotItemId, type MediaObjectId } from '@hua/ids'
import type { GenerationModelOption } from '../types.ts'
import { orderedSlotItems } from '../video-input.ts'
import { mediaSlotsForNodeType, remainingMediaInputs, resolveModelCapabilities } from './connection-policy.ts'

/**
 * Append a direct image reference without replacing frames or graph inputs.
 * @param node - Latest editable generation node.
 * @param mediaObjectId - Validated image.
 * @param nodes - Canvas nodes used to count connected outputs.
 * @param models - Available generation models.
 * @param continued - Whether the node already continues another shot.
 * @returns Edited data or the reason the image was not added.
 */
export function withAssetReference(node: CanvasNode, mediaObjectId: MediaObjectId, nodes: readonly CanvasNode[],
  models: readonly GenerationModelOption[] | undefined, continued: boolean) {
  const { data } = node
  if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return 'unsupportedReferenceImages'
  const slot = data.nodeType === 'image_generation' ? 'inputImages' : 'referenceImages'
  const capabilities = resolveModelCapabilities(node, models)
  const allowed = mediaSlotsForNodeType(data.nodeType, capabilities)
  const remaining = remainingMediaInputs(allowed, data.mediaSlots, capabilities, nodes, continued)
  if (!remaining.has(slot)) return 'unsupportedReferenceImages'
  if (continued || data.mediaSlots.firstFrame?.length || data.mediaSlots.lastFrame?.length) return 'framesWithReferences'
  const existing = orderedSlotItems(data.mediaSlots[slot])
  if (existing.some(item => item.source.type === 'media_object' && item.source.mediaObjectId === mediaObjectId)) return 'duplicateReference'
  if ((remaining.get(slot) ?? 0) <= 0) return 'connectionSlotLimit'
  const item = {
    id: newSlotItemId(), order: existing.length, required: true,
    source: { type: 'media_object' as const, mediaObjectId },
  }
  const items = [...existing, item].map((entry, order) => ({ ...entry, order }))
  return { ...data, mediaSlots: { ...data.mediaSlots, [slot]: items } }
}

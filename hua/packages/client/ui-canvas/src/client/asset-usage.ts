/** Canvas references are indexed by stable @ keys and media IDs, never by display name. */
import type { CanvasNode } from '@hua/contracts'
import type { CanvasAssetUse } from '@hua/ui-layout/client'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'

/**
 * Collect each node once per binding, including references to an upstream output.
 * @param nodes - Current canvas with pending edits merged.
 * @returns Nodes indexed by stable asset or media identity.
 */
export function assetUsage(nodes: readonly CanvasNode[]) {
  const index = new Map<string, CanvasAssetUse[]>()
  const outputs = new Map(nodes.map(({ id, data }) => [id, data.nodeType === 'local_upload'
    ? data.media?.mediaObjectId : 'mediaView' in data ? resolveEffectiveMediaId(data.mediaView) : undefined]))
  for (const { id, data } of nodes) {
    const keys = new Set<string | undefined>([outputs.get(id)])
    const text = 'prompt' in data ? data.prompt : data.nodeType === 'text' ? data.text : ''
    for (const match of text.matchAll(/(?<!@)@((?:char|scene|prop|var|img)_[\w-]+)/g)) keys.add(match[1])
    if ('mediaSlots' in data) {
      for (const items of Object.values(data.mediaSlots)) {
        for (const { source } of items) {
          keys.add(source.type === 'media_object' ? source.mediaObjectId : outputs.get(source.nodeId))
        }
      }
    }
    const use = { id, title: data.title }
    for (const key of keys) {
      if (!key) continue
      const uses = index.get(key)
      if (uses) uses.push(use)
      else index.set(key, [use])
    }
  }
  return index
}

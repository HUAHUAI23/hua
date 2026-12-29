/** Media consumed across a chain of generation nodes, independent of run and edge IDs. */
import { uploadInput } from '@hua/contracts'
import type { CanvasSnapshot } from '@hua/canvas'
import { MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import { z } from 'zod'
import { effectiveOutput } from './media.ts'

/** Ordered media IDs per upstream source. A continuation consumes just the first video. */
export const dependenciesSchema = z.array(z.strictObject({
  source: NodeIdSchema,
  kind: z.enum(['media', 'continuation']),
  mediaIds: z.array(MediaObjectIdSchema),
}))

/** Input snapshot taken before asynchronous derivation or task submission. */
export type Dependencies = z.infer<typeof dependenciesSchema>

/**
 * @param snapshot - One committed canvas revision shared by all comparisons.
 * @returns A lookup of each generator's transitive inputs, including optional empty sources.
 */
export function dependencyLookup(snapshot: CanvasSnapshot): (nodeId: NodeId) => Dependencies {
  const outputs = new Map<NodeId, MediaObjectId[]>()
  for (const { id, data } of snapshot.nodes) {
    if ('mediaView' in data) outputs.set(id, effectiveOutput(data.mediaView) ?? [])
    if (data.nodeType === 'local_upload' && data.media) outputs.set(id, [uploadInput(data) ?? data.media.mediaObjectId])
  }
  const incoming = new Map<NodeId, Dependencies>()
  for (const { kind, source, target } of snapshot.edges) {
    if (kind === 'reference') continue
    const media = outputs.get(source) ?? []
    const inputs = incoming.get(target) ?? []
    inputs.push({ source, kind, mediaIds: kind === 'continuation' ? media.slice(0, 1) : media })
    incoming.set(target, inputs)
  }

  return nodeId => {
    const pending = new Set([nodeId])
    const inputs = new Map<string, Dependencies[number]>()
    for (const id of pending) {
      for (const input of incoming.get(id) ?? []) {
        pending.add(input.source)
        inputs.set(`${input.source}:${input.kind}`, input)
      }
    }
    return [...inputs.values()].sort((a, b) => a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind))
  }
}

import { z } from 'zod'
import { PlanItemSchema } from '../agent/plan-graph.schemas'
import type { WorkflowCanvasNode } from '../canvas/canvas.schemas'
import { effectiveNodeMediaSlots } from '../media/video-input'

export const StoryboardVideoSyncSchema = z.object({
  documentId: z.string().min(1),
  workflowId: z.string().min(1),
  baseVersion: z.number().int().positive(),
  planId: z.string().min(1),
  items: z.array(PlanItemSchema).min(1).max(200),
  expectedBindings: z.array(z.object({
    shotId: z.string().min(1),
    nodeId: z.string().min(1).optional(),
    fingerprint: z.string().optional(),
  })).max(200),
  expectedAuxiliaryBindings: z.array(z.object({ nodeId: z.string().min(1), fingerprint: z.string() })).optional(),
  /**
   * The shots are independent of one another: a shot whose video node was edited while the AI
   * worked is left out and the rest land. Absent, the plan lands whole or not at all, which a
   * plan that rewrites the storyboard text with its prompts needs.
   */
  perShot: z.boolean().optional(),
})

export type StoryboardVideoSync = z.infer<typeof StoryboardVideoSyncSchema>

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]))
    : value

/**
 * The inputs a generation would use: media kept aside by the video input mode does not count, and
 * regrouping that only changes where an upstream output is resolved does not change the input.
 */
const usedMediaSlots = (data: Extract<WorkflowCanvasNode['data'], { nodeType: 'image_generation' | 'video_generation' }>): Record<string, unknown[]> =>
  Object.fromEntries(Object.entries(effectiveNodeMediaSlots(data)).flatMap(([slot, items]) => items?.length
    ? [[slot, items.map((item) => item.source.type === 'node_output'
      ? { ...item, source: { type: item.source.type, nodeId: item.source.nodeId } } : item)]] : []))

/** Layout and completed output may change while AI works; author inputs may not. */
export const storyboardNodeFingerprint = (node: WorkflowCanvasNode): string => JSON.stringify(canonical({
  nodeType: node.data.nodeType,
  config: node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation'
    ? { task: node.data.config.task }
    : node.data.config,
  mediaSlots: node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation' ? usedMediaSlots(node.data) : undefined,
}))

/** cyrb53: a fast, synchronous 53-bit string hash, identical in every runtime. */
const hash53 = (value: string): string => {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * A short, fixed-length stand-in for `storyboardNodeFingerprint`: equal inputs
 * give equal digests, so a run can say which inputs it ran without carrying
 * the whole node snapshot.
 */
export const storyboardNodeInputDigest = (node: WorkflowCanvasNode): string => hash53(storyboardNodeFingerprint(node))

/** Read-only inputs referenced by a node-form revision, including transitive inputs. */
export function storyboardInputBindings(nodes: readonly WorkflowCanvasNode[], target: WorkflowCanvasNode) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const seen = new Set([target.id])
  const pending = [target]
  const bindings: Array<{ nodeId: string; fingerprint: string }> = []
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!('mediaSlots' in node.data)) continue
    for (const items of Object.values(node.data.mediaSlots ?? {})) for (const item of items ?? []) {
      if (item.source.type !== 'node_output' || seen.has(item.source.nodeId)) continue
      seen.add(item.source.nodeId)
      const source = byId.get(item.source.nodeId)
      if (source) { bindings.push({ nodeId: source.id, fingerprint: storyboardNodeFingerprint(source) }); pending.push(source) }
    }
  }
  return bindings
}

export function storyboardAuxiliaryBindings(nodes: readonly WorkflowCanvasNode[], documentId: string, shotIds: readonly string[]) {
  const keys = new Set(shotIds.map(shotId => `shot:${documentId}:${shotId}`))
  return nodes.flatMap(node => node.data.nodeType === 'image_generation' && node.data.config.planItemRef
    && keys.has(node.data.config.planItemRef.identityKey) ? [{ nodeId: node.id, fingerprint: storyboardNodeFingerprint(node) }] : [])
}

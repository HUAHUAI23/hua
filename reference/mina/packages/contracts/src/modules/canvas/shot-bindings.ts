import { z } from 'zod'

import type { ShotRef } from '../series/episode.schemas'
import type { ShotOrigin, WorkflowCanvasNode } from './canvas.schemas'

/**
 * Which canvas node *is* a storyboard shot's video, and the flow group that
 * frames it. A one-to-one relation owned by the shot: the collaborative
 * document keeps it in a top-level map keyed by `documentId:shotId`, so two
 * bindings for one shot cannot be stored. Concurrent writers converge on one
 * value; the other node survives untouched as an unbound candidate.
 *
 * Bindings are not part of the canvas undo scope. Undoing a node's deletion
 * therefore restores its binding only while nobody has rebound the shot.
 */
export const ShotBindingSchema = z.object({
  video: z.string().min(1),
  group: z.string().min(1).optional(),
})

export const ShotBindingsSchema = z.record(z.string().min(1), ShotBindingSchema)

export type ShotBinding = z.infer<typeof ShotBindingSchema>
export type ShotBindings = z.infer<typeof ShotBindingsSchema>

export const emptyShotBindings: ShotBindings = Object.freeze({}) as ShotBindings

export const shotBindingKey = (ref: ShotRef): string => `${ref.documentId}:${ref.shotId}`

export const shotRefFromBindingKey = (key: string): ShotRef | undefined => {
  const index = key.indexOf(':')
  return index > 0 && index < key.length - 1 ? { documentId: key.slice(0, index), shotId: key.slice(index + 1) } : undefined
}

export const shotOrigin = (ref: ShotRef): ShotOrigin => ({ kind: 'shot', documentId: ref.documentId, shotId: ref.shotId })

/** Fresh ids per creation: concurrent creations must yield two nodes, never one overwritten node. */
export const newShotVideoNodeId = (ref: ShotRef): string => `shot_video_${ref.documentId}_${ref.shotId}_${crypto.randomUUID().slice(0, 8)}`
export const newShotGroupNodeId = (ref: ShotRef): string => `shot_group_${ref.documentId}_${ref.shotId}_${crypto.randomUUID().slice(0, 8)}`

const sameBinding = (left: ShotBinding | undefined, right: ShotBinding | undefined): boolean =>
  left?.video === right?.video && left?.group === right?.group

/**
 * The bindings a reader may rely on: the video exists and is a video node,
 * and the group, when kept, exists and is a flow group. A binding to a
 * deleted node reads as "no node yet" and is left in storage, so undoing
 * the deletion brings the binding back with the node.
 */
export const resolveShotBindings = (
  nodes: readonly WorkflowCanvasNode[],
  bindings: Readonly<Record<string, unknown>> | undefined,
): ShotBindings => {
  if (!bindings) return {}
  const types = new Map(nodes.map(node => [node.id, node.data.nodeType]))
  const resolved: ShotBindings = {}
  for (const [key, raw] of Object.entries(bindings)) {
    const parsed = ShotBindingSchema.safeParse(raw)
    if (!parsed.success || !shotRefFromBindingKey(key) || types.get(parsed.data.video) !== 'video_generation') continue
    const group = parsed.data.group && types.get(parsed.data.group) === 'flow_group' ? parsed.data.group : undefined
    resolved[key] = { video: parsed.data.video, ...(group ? { group } : {}) }
  }
  return resolved
}

export const shotBindingFor = (bindings: ShotBindings, ref: ShotRef): ShotBinding | undefined => bindings[shotBindingKey(ref)]

export type VideoGenerationCanvasNode = WorkflowCanvasNode & { data: Extract<WorkflowCanvasNode['data'], { nodeType: 'video_generation' }> }

/** The node bound as this shot's video, when it exists. */
export const boundShotVideoNode = (
  nodes: readonly WorkflowCanvasNode[],
  bindings: ShotBindings,
  ref: ShotRef,
): VideoGenerationCanvasNode | undefined => {
  const id = shotBindingFor(bindings, ref)?.video
  const node = id ? nodes.find(entry => entry.id === id) : undefined
  return node?.data.nodeType === 'video_generation' ? node as VideoGenerationCanvasNode : undefined
}

/** Reverse lookup: the shot a node is bound to, as its video or as its group. */
export const shotRefOfNode = (bindings: ShotBindings, nodeId: string): (ShotRef & { role: 'video' | 'group' }) | undefined => {
  for (const [key, binding] of Object.entries(bindings)) {
    if (binding.video !== nodeId && binding.group !== nodeId) continue
    const ref = shotRefFromBindingKey(key)
    if (ref) return { ...ref, role: binding.video === nodeId ? 'video' : 'group' }
  }
  return undefined
}

/** Bound shots of one storyboard document, keyed by shot id. */
export const documentShotBindings = (bindings: ShotBindings, documentId: string): Map<string, ShotBinding> => {
  const result = new Map<string, ShotBinding>()
  for (const [key, binding] of Object.entries(bindings)) {
    const ref = shotRefFromBindingKey(key)
    if (ref?.documentId === documentId) result.set(ref.shotId, binding)
  }
  return result
}

/** Nodes created for a shot (by origin) that are not its bound video or group. */
export const shotCandidateNodes = (
  nodes: readonly WorkflowCanvasNode[],
  bindings: ShotBindings,
  ref: ShotRef,
): WorkflowCanvasNode[] => {
  const binding = shotBindingFor(bindings, ref)
  return nodes.filter(node => node.data.nodeType === 'video_generation'
    && node.data.config.origin?.documentId === ref.documentId && node.data.config.origin.shotId === ref.shotId
    && node.id !== binding?.video)
}

/** True for groups created to frame a shot, bound or not: they never take part in asset grouping. */
export const isShotFlowGroup = (node: WorkflowCanvasNode): boolean =>
  node.data.nodeType === 'flow_group' && Boolean(node.data.config.origin)

export type ShotBindingChange = { key: string; binding: ShotBinding | undefined }

/** The writes that turn `current` into `next`; unchanged keys produce no write. */
export const diffShotBindings = (current: ShotBindings, next: ShotBindings): ShotBindingChange[] => {
  const changes: ShotBindingChange[] = []
  for (const [key, binding] of Object.entries(next)) {
    if (!sameBinding(current[key], binding)) changes.push({ key, binding })
  }
  for (const key of Object.keys(current)) {
    if (!(key in next)) changes.push({ key, binding: undefined })
  }
  return changes
}

export const bindShot = (bindings: ShotBindings, ref: ShotRef, binding: ShotBinding): ShotBindings =>
  ({ ...bindings, [shotBindingKey(ref)]: { video: binding.video, ...(binding.group ? { group: binding.group } : {}) } })

export const unbindShot = (bindings: ShotBindings, ref: ShotRef): ShotBindings => {
  const key = shotBindingKey(ref)
  if (!(key in bindings)) return bindings
  const { [key]: _removed, ...rest } = bindings
  return rest
}

/**
 * Whether a video node reads the current last frame of `continuedVideoId` (docs/design/agent-plaza/36, 39).
 * A shot compiled as a continuation names that frame image 1 in its prompt; without the link every image
 * number in the prompt is one off.
 */
export const readsLastFrameOf = (node: WorkflowCanvasNode | undefined, continuedVideoId: string | undefined): boolean =>
  Boolean(continuedVideoId && node && 'mediaSlots' in node.data && Object.values(node.data.mediaSlots ?? {}).some(items => items?.some(item =>
    item.source.type === 'node_output' && item.source.resolve === 'current_media' && item.source.selector?.role === 'last_frame' && item.source.nodeId === continuedVideoId)))

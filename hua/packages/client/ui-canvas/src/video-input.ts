/**
 * How a video node uses its connected media: first and last frame, continuation, or references.
 * Adapted from mina `packages/contracts` `media/video-input.ts` and `domain/video-input-policy.ts`.
 * The mode follows from the occupied media slots and is not stored.
 */

import type { CanvasOp } from '@hua/canvas'
import type { CanvasEdge, CanvasNode, MediaSlotItem, MediaSlotName, NodeMediaSlots } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { ModelMediaCapabilities } from './types.ts'

/** `frames` opens and closes on given images. `references` only guides the content. */
export type VideoInputMode = 'frames' | 'references'

/** Media slots holding a frame of the generated video. */
export type VideoFrameSlot = 'firstFrame' | 'lastFrame'

/** One user action on the media of a video node. Item ids are slot item ids. */
export type VideoInputChange =
  | { readonly kind: 'mode'; readonly mode: VideoInputMode }
  | { readonly kind: 'frame'; readonly slot: VideoFrameSlot; readonly itemId: string }
  | { readonly kind: 'reference'; readonly itemId: string }
  /** Open on the last frame of `source`, replacing the current first frame. */
  | { readonly kind: 'continue'; readonly source: NodeId }
  /** Use the continued video as a reference video instead. */
  | { readonly kind: 'uncontinue' }

type VideoData = Extract<CanvasNode['data'], { nodeType: 'video_generation' }>

/** One piece of media, independent of the slot it currently occupies. */
interface Entry {
  readonly slot: MediaSlotName | 'continuation'
  readonly item?: MediaSlotItem
  readonly edge?: CanvasEdge
  readonly source?: NodeId
}

interface Layout {
  first?: Entry | undefined
  last?: Entry | undefined
  images: Entry[]
  videos: Entry[]
}

/**
 * List the modes a model can serve. An unknown model allows both.
 * @param capabilities - media capabilities of the selected model.
 * @returns supported modes, `frames` first.
 */
export function supportedVideoModes(capabilities: ModelMediaCapabilities | undefined): VideoInputMode[] {
  if (!capabilities) return ['frames', 'references']
  const modes: VideoInputMode[] = []
  if (capabilities.supportsFirstFrame) modes.push('frames')
  if (capabilities.supportsReferenceImages || capabilities.supportsReferenceVideos || capabilities.supportsReferenceAudio) {
    modes.push('references')
  }
  return modes
}

/**
 * Resolve the mode of a video node from its media.
 * @param slots - current media slots.
 * @param continued - whether the node continues another video.
 * @param capabilities - media capabilities of the selected model.
 * @param preferred - mode picked in the form while no frame is set.
 * @returns the mode used for new connections and shown in the form.
 */
export function videoInputMode(
  slots: NodeMediaSlots,
  continued: boolean,
  capabilities: ModelMediaCapabilities | undefined,
  preferred?: VideoInputMode,
): VideoInputMode {
  if (continued || slots.firstFrame?.length || slots.lastFrame?.length) return 'frames'
  const supported = supportedVideoModes(capabilities)
  if (supported.length === 1 && supported[0]) return supported[0]
  if (preferred) return preferred
  return slots.referenceImages?.length || slots.referenceVideos?.length || slots.referenceAudios?.length
    ? 'references'
    : 'frames'
}

/**
 * Order the items of a slot the way they are sent to the model.
 * @param items - items of one media slot.
 * @returns a sorted copy.
 */
export function orderedSlotItems(items: readonly MediaSlotItem[] = []): MediaSlotItem[] {
  return [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

function readLayout(nodeId: NodeId, data: VideoData, edges: readonly CanvasEdge[]): Layout {
  const entries = (slot: MediaSlotName): Entry[] => orderedSlotItems(data.mediaSlots[slot]).map(item => {
    const edge = edges.find(entry => entry.kind === 'media' && entry.target === nodeId && entry.targetSlotItemId === item.id)
    return { slot, item, ...(edge ? { edge } : {}), ...(item.source.type === 'node_output' ? { source: item.source.nodeId } : {}) }
  })
  const link = edges.find(edge => edge.kind === 'continuation' && edge.target === nodeId)
  return {
    first: link ? { slot: 'continuation', edge: link, source: link.source } : entries('firstFrame')[0],
    last: entries('lastFrame')[0],
    images: entries('referenceImages'),
    videos: entries('referenceVideos'),
  }
}

/** Whether the last frame of `source` can open a video made with these target capabilities. */
function canContinue(
  source: CanvasNode | undefined,
  capabilitiesOf: (node: CanvasNode) => ModelMediaCapabilities | undefined,
  target: ModelMediaCapabilities | undefined,
): boolean {
  return source?.data.nodeType === 'video_generation'
    && capabilitiesOf(source)?.supportsLastFrameOutput !== false
    && (!target || target.supportsFirstFrame === true)
}

function rearrange(
  layout: Layout,
  change: VideoInputChange,
  target: ModelMediaCapabilities | undefined,
  continuable: (source: NodeId | undefined) => boolean,
): boolean {
  const { images, videos } = layout
  const addVideo = (entry: Entry) => {
    if (!videos.some(video => video.source === entry.source)) videos.unshift(entry)
  }
  switch (change.kind) {
    case 'mode': {
      if (!supportedVideoModes(target).includes(change.mode)) return false
      if (change.mode === 'references') {
        if (layout.last) images.unshift(layout.last)
        if (layout.first?.slot === 'continuation') addVideo(layout.first)
        else if (layout.first) images.unshift(layout.first)
        layout.first = layout.last = undefined
        return true
      }
      const last = !target || target.supportsLastFrame === true
      // A generated video opens the shot only when every image still has a frame to go to.
      const index = videos.findIndex(video => continuable(video.source))
      if (!layout.first && index >= 0 && images.length <= (last && !layout.last ? 1 : 0)) {
        layout.first = videos.splice(index, 1)[0]
      }
      layout.first ??= images.shift()
      if (last) layout.last ??= images.shift()
      return true
    }
    case 'frame': {
      const from = (['first', 'last'] as const).find(side => layout[side]?.item?.id === change.itemId)
      const to = change.slot === 'firstFrame' ? 'first' : 'last'
      if (from === to) return true
      const index = images.findIndex(image => image.item?.id === change.itemId)
      const entry = from ? layout[from] : images[index]
      if (!entry) return false
      if (from) layout[from] = undefined
      else images.splice(index, 1)
      const displaced = layout[to]
      layout[to] = entry
      if (displaced?.slot === 'continuation') addVideo(displaced)
      else if (displaced && from) layout[from] = displaced
      else if (displaced) images.splice(index, 0, displaced)
      return true
    }
    case 'reference': {
      const from = (['first', 'last'] as const).find(side => layout[side]?.item?.id === change.itemId)
      const entry = from && layout[from]
      if (!entry) return images.some(image => image.item?.id === change.itemId)
      images.push(entry)
      layout[from] = undefined
      return true
    }
    case 'continue': {
      if (!continuable(change.source)) return false
      if (layout.first?.slot === 'continuation' && layout.first.source === change.source) return true
      const index = videos.findIndex(video => video.source === change.source)
      const entry = index >= 0 ? videos.splice(index, 1)[0] : undefined
      const displaced = layout.first
      layout.first = entry ?? { slot: 'referenceVideos', source: change.source }
      if (displaced?.slot === 'continuation') addVideo(displaced)
      else if (displaced) images.unshift(displaced)
      return true
    }
    case 'uncontinue': {
      if (layout.first?.slot !== 'continuation') return false
      addVideo(layout.first)
      layout.first = undefined
      return true
    }
  }
}

/** Current canvas state needed to change the media of one video node. */
export interface VideoInputContext {
  readonly nodeId: NodeId
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly capabilitiesOf: (node: CanvasNode) => ModelMediaCapabilities | undefined
}

/**
 * Turn one media change into a single operation batch, so one undo restores the previous use.
 * Media is moved between slots and never dropped.
 * @param context - confirmed canvas state and model lookup.
 * @param change - requested change.
 * @returns the batch, empty when nothing changes, or undefined when the change is not possible.
 */
export function videoInputOperations(context: VideoInputContext, change: VideoInputChange): CanvasOp[] | undefined {
  const { nodeId, nodes, edges, capabilitiesOf } = context
  const node = nodes.find(item => item.id === nodeId)
  if (node?.data.nodeType !== 'video_generation') return undefined
  const { data } = node
  const layout = readLayout(nodeId, data, edges)
  const before = [layout.first, layout.last, ...layout.images, ...layout.videos].filter(entry => entry !== undefined)
  const target = capabilitiesOf(node)
  const continuable = (source: NodeId | undefined) =>
    source !== nodeId && canContinue(nodes.find(item => item.id === source), capabilitiesOf, target)
  if (!rearrange(layout, change, target, continuable)) return undefined

  const { inputImages, referenceAudios } = data.mediaSlots
  const mediaSlots: NodeMediaSlots = { ...(inputImages && { inputImages }), ...(referenceAudios && { referenceAudios }) }
  const connects: CanvasOp[] = []
  const kept = new Set<Entry>()
  const place = (slot: MediaSlotName, entries: readonly Entry[]) => {
    const items: MediaSlotItem[] = []
    entries.forEach((entry, order) => {
      const moved = entry.slot !== slot
      if (!moved) kept.add(entry)
      if (entry.item && (!moved || !entry.source)) items.push({ ...entry.item, order })
      else if (entry.source) {
        connects.push({ op: 'connect', edge: { kind: 'media', source: entry.source, target: nodeId, targetSlot: slot }, order })
      }
    })
    if (items.length) mediaSlots[slot] = items
  }
  const { first } = layout
  if (first?.slot === 'referenceVideos' && first.source) {
    connects.push({ op: 'connect', edge: { kind: 'continuation', source: first.source, target: nodeId } })
  } else if (first?.slot === 'continuation') {
    kept.add(first)
  } else {
    place('firstFrame', first ? [first] : [])
  }
  place('lastFrame', layout.last ? [layout.last] : [])
  place('referenceImages', layout.images)
  place('referenceVideos', layout.videos)

  const removed = before.flatMap(entry => entry.edge && !kept.has(entry) ? [entry.edge] : [])
  const slotsChanged = (['firstFrame', 'lastFrame', 'referenceImages', 'referenceVideos'] as const).some(slot =>
    JSON.stringify(mediaSlots[slot] ?? []) !== JSON.stringify(orderedSlotItems(data.mediaSlots[slot])))
  if (!removed.length && !connects.length && !slotsChanged) return []
  return [
    ...removed.map(edge => ({ op: 'disconnect' as const, edgeId: edge.id })),
    { op: 'update_node', nodeId, patch: { nodeType: 'video_generation', mediaSlots } },
    ...connects,
  ]
}

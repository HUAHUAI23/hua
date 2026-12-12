import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from './media.schemas'

const imageSlots = ['firstFrame', 'lastFrame', 'referenceImages'] as const
const sorted = (items: readonly NodeMediaSlotItem[]) => [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))

export interface VideoMediaCapabilities {
  firstFrame?: boolean
  lastFrame?: boolean
  referenceImages?: { max: number }
  referenceVideos?: { max: number }
  referenceAudios?: { max: number }
}

const supportedSlots = (slots: NodeMediaSlots, capabilities?: VideoMediaCapabilities): NodeMediaSlots => !capabilities ? slots
  : Object.fromEntries(Object.entries(slots).filter(([slot]) => {
    const capability = capabilities[slot as keyof VideoMediaCapabilities]
    return typeof capability === 'object' ? capability.max > 0 : capability === true
  }))

/** The stored slots are the retained collection, including inputs unused in this mode. */
export const videoImageItems = (slots: NodeMediaSlots, binding?: VideoInput): NodeMediaSlotItem[] => {
  const items = imageSlots.flatMap(slot => sorted(slots[slot] ?? []))
  const byId = new Map(items.map(item => [item.id, item]))
  const ids = [...new Set([...(binding?.imageOrder ?? []), ...items.map(item => item.id)])]
  return ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : [])
}

export const createVideoInput = (slots: NodeMediaSlots, mode?: VideoInput['mode']): VideoInput => ({
  mode: mode ?? ((slots.firstFrame?.length || slots.lastFrame?.length) ? 'frames'
    : (slots.referenceImages?.length || slots.referenceVideos?.length || slots.referenceAudios?.length) ? 'references' : 'frames'),
  ...(slots.firstFrame?.[0] ? { firstFrameId: slots.firstFrame[0].id } : {}),
  ...(slots.lastFrame?.[0] ? { lastFrameId: slots.lastFrame[0].id } : {}),
  imageOrder: videoImageItems(slots).map(item => item.id),
})

export const switchVideoInputMode = (slots: NodeMediaSlots, current: VideoInput | undefined, mode: VideoInput['mode'], supportsLastFrame = true): VideoInput => {
  const previous = current ?? createVideoInput(slots)
  const images = videoImageItems(slots, previous)
  const ids = new Set(images.map(item => item.id))
  // Fill only on an explicit switch. Removing a bound frame leaves that position empty.
  const firstFrameId = ids.has(previous.firstFrameId ?? '') ? previous.firstFrameId : images[0]?.id
  const lastFrameId = ids.has(previous.lastFrameId ?? '') && previous.lastFrameId !== firstFrameId
    ? previous.lastFrameId : supportsLastFrame ? images.find(item => item.id !== firstFrameId)?.id : undefined
  return { ...previous, mode, firstFrameId, lastFrameId, imageOrder: images.map(item => item.id) }
}

/** Shared by the editor, cost estimates, dependency planning and actual task input resolution. */
export const effectiveVideoMediaSlots = (slots: NodeMediaSlots, binding?: VideoInput, capabilities?: VideoMediaCapabilities): NodeMediaSlots => {
  // Existing documents keep their exact input semantics until the user explicitly changes them.
  if (!binding) return slots
  const images = videoImageItems(slots, binding)
  const into = (items: NodeMediaSlotItem[], slot: MediaSlotName) => items.map((item, order) => ({ ...item, slot, order }))
  if (binding.mode === 'references') {
    return supportedSlots({
      referenceImages: into(images, 'referenceImages'),
      referenceVideos: sorted(slots.referenceVideos ?? []),
      referenceAudios: sorted(slots.referenceAudios ?? []),
    }, capabilities)
  }
  return supportedSlots({
    firstFrame: into(images.filter(item => item.id === binding.firstFrameId), 'firstFrame'),
    lastFrame: into(images.filter(item => item.id === binding.lastFrameId && item.id !== binding.firstFrameId), 'lastFrame'),
  }, capabilities)
}

export const effectiveNodeMediaSlots = (data: {
  nodeType: string
  mediaSlots?: NodeMediaSlots | undefined
  config: object
}, capabilities?: VideoMediaCapabilities): NodeMediaSlots => data.nodeType === 'video_generation'
  ? effectiveVideoMediaSlots(data.mediaSlots ?? {}, 'videoInput' in data.config ? data.config.videoInput as VideoInput : undefined, capabilities)
  : data.mediaSlots ?? {}

export const storedMediaItem = (slots: NodeMediaSlots, id: string): NodeMediaSlotItem | undefined =>
  Object.values(slots).flat().find(item => item.id === id)

export const videoInputProblem = (slots: NodeMediaSlots, binding?: VideoInput, capabilities?: VideoMediaCapabilities): 'unsupported' | 'limit' | 'firstFrame' | undefined => {
  if (!binding) return undefined
  if (capabilities && (binding.mode === 'frames' ? !capabilities.firstFrame
    : ![capabilities.referenceImages, capabilities.referenceVideos, capabilities.referenceAudios].some(limit => limit && limit.max > 0))) return 'unsupported'
  const active = effectiveVideoMediaSlots(slots, binding, capabilities)
  if (binding.mode === 'frames' && !active.firstFrame?.length && (active.lastFrame?.length || videoImageItems(slots, binding).length)) return 'firstFrame'
  if (binding.mode === 'references' && Object.values(slots).flat().length && !Object.values(active).flat().length) return 'unsupported'
  if (capabilities) for (const [slot, items] of Object.entries(active)) {
    const limit = capabilities[slot as keyof VideoMediaCapabilities]
    if (typeof limit === 'object' && items.length > limit.max) return 'limit'
  }
  return undefined
}

/** Add once to the retained collection; only an explicitly targeted frame position is rebound. */
export const attachVideoMediaItem = (slots: NodeMediaSlots, current: VideoInput, item: NodeMediaSlotItem): { mediaSlots: NodeMediaSlots; videoInput: VideoInput } => {
  const videoInput = { ...current }
  const isImage = imageSlots.includes(item.slot as typeof imageSlots[number])
  if (isImage) {
    const ids = videoImageItems(slots, current).map(value => value.id)
    const at = item.order === 0 ? 0 : ids.length
    ids.splice(at, 0, item.id)
    videoInput.imageOrder = ids
    if (current.mode === 'frames') {
      if (item.slot === 'firstFrame') videoInput.firstFrameId = item.id
      if (item.slot === 'lastFrame') videoInput.lastFrameId = item.id
    }
  }
  // Frame slots retain their original single-item shape; overflow lives in the image collection.
  const slot = (item.slot === 'firstFrame' || item.slot === 'lastFrame') && slots[item.slot]?.length ? 'referenceImages' : item.slot
  const items = sorted(slots[slot] ?? [])
  items.splice(Math.min(Math.max(item.order, 0), items.length), 0, { ...item, slot })
  return { mediaSlots: { ...slots, [slot]: intoOrder(items) }, videoInput }
}

const intoOrder = (items: NodeMediaSlotItem[]) => items.map((item, order) => ({ ...item, order }))

/** Apply edits to the visible inputs while retaining media hidden by the current mode/model. */
export const mergeVideoInputEdits = (slots: NodeMediaSlots, binding: VideoInput, previous: NodeMediaSlots, next: NodeMediaSlots): { mediaSlots: NodeMediaSlots; videoInput: VideoInput } => {
  const previousIds = new Set(Object.values(previous).flat().map(item => item.id))
  const nextItems = Object.values(next).flat()
  const nextById = new Map(nextItems.map(item => [item.id, item]))
  let mediaSlots: NodeMediaSlots = Object.fromEntries(Object.entries(slots).map(([slot, items]) => [slot,
    items.filter(item => !previousIds.has(item.id) || nextById.has(item.id)).map(item => {
      const edit = nextById.get(item.id)
      return edit ? { ...edit, slot: item.slot, order: item.slot === 'referenceVideos' || item.slot === 'referenceAudios' ? edit.order : item.order } : item
    }),
  ]))
  let videoInput = { ...binding }
  for (const item of nextItems) if (!storedMediaItem(mediaSlots, item.id)) {
    const attached = attachVideoMediaItem(mediaSlots, videoInput, item)
    mediaSlots = attached.mediaSlots
    videoInput = attached.videoInput
  }
  if (binding.mode === 'frames') {
    videoInput.firstFrameId = next.firstFrame?.[0]?.id
    videoInput.lastFrameId = next.lastFrame?.[0]?.id
  } else {
    videoInput.imageOrder = [...new Set([...(next.referenceImages ?? []).map(item => item.id), ...videoImageItems(mediaSlots, videoInput).map(item => item.id)])]
  }
  return { mediaSlots, videoInput }
}

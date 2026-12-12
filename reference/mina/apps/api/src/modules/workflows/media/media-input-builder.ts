import type { MediaSlotName, NodeMediaSlotItem } from '@mina/contracts/modules/media'
import type { MediaInput, NodeOutputResource, ResourceKind, ResourceRole } from '@mina/contracts/modules/tasks'

export const slotToInputRole = (slot: MediaSlotName): ResourceRole => {
  if (slot === 'inputImages') return 'reference_image'
  if (slot === 'firstFrame') return 'first_frame'
  if (slot === 'lastFrame') return 'last_frame'
  if (slot === 'referenceAudios') return 'reference_audio'
  if (slot === 'referenceVideos') return 'reference_video'
  return 'reference_image'
}

export const slotToResourceKind = (slot: MediaSlotName): ResourceKind => {
  if (slot === 'referenceAudios') return 'audio'
  if (slot === 'referenceVideos') return 'video'
  return 'image'
}

export const mediaInputWithSlotMetadata = (
  input: MediaInput,
  item: Pick<NodeMediaSlotItem, 'id' | 'order' | 'slot'>,
): MediaInput => ({
  ...input,
  metadata: {
    ...(input.metadata ?? {}),
    slot: item.slot,
    slotItemId: item.id,
    slotOrder: item.order,
  },
})

export const findOutputBySelector = (
  output: { resources: NodeOutputResource[] },
  resourceKind: ResourceKind,
  role: ResourceRole,
  index: number,
): NodeOutputResource | undefined =>
  output.resources.filter((resource) => resource.kind === resourceKind && resource.role === role)[index]

const frameSourceKeys: Partial<Record<ResourceRole, string>> = {
  first_frame: 'sourceFirstFrameVideoResourceId',
  last_frame: 'sourceLastFrameVideoResourceId',
  video_cover: 'sourceVideoResourceId',
}

/**
 * The resource a slot reads from a node's current output: the one the node shows, or, when the slot
 * asks for a frame of a video (a continuation reads the previous shot's last frame), that frame of
 * the video the node shows.
 */
export const findCurrentOutput = (
  output: { resources: NodeOutputResource[] },
  mediaView: { outputResourceId?: string | undefined; outputIndex?: number | undefined },
  selector?: { resourceKind: ResourceKind; role: ResourceRole } | undefined,
): NodeOutputResource | undefined => {
  const shown = findOutputByMediaView(output, mediaView.outputResourceId, mediaView.outputIndex)
  const key = selector ? frameSourceKeys[selector.role] : undefined
  if (!shown || !selector || !key || shown.kind !== 'video' || selector.resourceKind !== 'image') return shown
  const frames = output.resources.filter(resource => resource.kind === 'image' && resource.role === selector.role)
  const videos = output.resources.filter(resource => resource.kind === 'video')
  return frames.find(frame => frame.metadata?.[key] === shown.id || frame.metadata?.sourceVideoResourceId === shown.id)
    ?? (videos.length === 1 ? frames[0] : undefined)
}

export const findOutputByMediaView = (
  output: { resources: NodeOutputResource[] },
  outputResourceId: string | undefined,
  outputIndex: number | undefined,
): NodeOutputResource | undefined => {
  if (outputResourceId) {
    const byId = output.resources.find((resource) => resource.id === outputResourceId)
    if (byId) {
      return byId
    }
  }

  if (outputIndex !== undefined) {
    return output.resources[outputIndex]
  }

  return output.resources[0]
}

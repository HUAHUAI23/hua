import type { NodeMediaViewState } from '@mina/contracts/modules/canvas'
import type { NodeExecutionOutput, NodeOutputResource } from '@mina/contracts/modules/tasks'

export const resolveMediaViewResource = (
  output: NodeExecutionOutput | undefined,
  mediaView: NodeMediaViewState | undefined,
): NodeOutputResource | undefined => {
  if (!output?.resources.length) {
    return undefined
  }
  if (mediaView?.outputResourceId) {
    const byId = output.resources.find((resource) => resource.id === mediaView.outputResourceId)
    if (byId) {
      return byId
    }
  }
  if (mediaView?.outputIndex !== undefined) {
    return output.resources[mediaView.outputIndex]
  }
  return output.resources[0]
}

export const selectableResources = (output: NodeExecutionOutput | undefined): NodeOutputResource[] =>
  output?.resources.filter((resource) => resource.kind === 'image' || resource.kind === 'video') ?? []

export const primarySelectableResources = (output: NodeExecutionOutput | undefined): NodeOutputResource[] =>
  output?.resources.filter((resource) => resource.role === 'generated_image' || resource.role === 'generated_video') ?? []

export const videoPosterResource = (
  output: NodeExecutionOutput | undefined,
  video: NodeOutputResource | undefined,
): NodeOutputResource | undefined => {
  if (!output?.resources.length) {
    return undefined
  }
  const sourceVideoId = video?.id
  const videoCount = output.resources.filter((resource) => resource.kind === 'video' && resource.role === 'generated_video').length
  const matchesVideo = (resource: NodeOutputResource): boolean =>
    resource.metadata?.sourceVideoResourceId === sourceVideoId ||
    resource.metadata?.sourceFirstFrameVideoResourceId === sourceVideoId ||
    resource.metadata?.sourceLastFrameVideoResourceId === sourceVideoId
  const byRole = (role: NodeOutputResource['role']) => {
    const resources = output.resources.filter((resource) => resource.kind === 'image' && resource.role === role)
    if (resources.length === 0) {
      return undefined
    }
    if (!sourceVideoId) {
      return resources[0]
    }
    return resources.find(matchesVideo) ?? (videoCount <= 1 ? resources[0] : undefined)
  }
  return byRole('video_cover') ?? byRole('first_frame') ?? byRole('last_frame')
}

const frameSourceKey = { first_frame: 'sourceFirstFrameVideoResourceId', last_frame: 'sourceLastFrameVideoResourceId', video_cover: 'sourceVideoResourceId' } as const

/**
 * A still taken from the shown video (its last frame, say), as a run reads it from a slot whose source
 * selects one: the frame derived from that very video, never another take's (docs/design/agent-plaza/37 §3).
 */
export const frameOfShownVideo = (
  output: NodeExecutionOutput | undefined,
  shown: NodeOutputResource | undefined,
  role: keyof typeof frameSourceKey,
): NodeOutputResource | undefined => {
  if (!output || !shown || shown.kind !== 'video') return undefined
  const frames = output.resources.filter((resource) => resource.kind === 'image' && resource.role === role)
  const videos = output.resources.filter((resource) => resource.kind === 'video')
  return frames.find((frame) => frame.metadata?.[frameSourceKey[role]] === shown.id || frame.metadata?.sourceVideoResourceId === shown.id)
    ?? (videos.length === 1 ? frames[0] : undefined)
}

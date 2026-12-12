import type { NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import { createVideoInput, switchVideoInputMode, videoImageItems, videoInputProblem } from '@mina/contracts/modules/media/video-input'
import type { VideoGenerationCanvasNode } from './canvas-node-types'
import { resolveClientModel, type ClientModelMediaCapabilities } from '../forms/registry/client-model-registry'

export const videoCapabilities = (node: VideoGenerationCanvasNode) => {
  const task = node.data.config.task
  return task ? resolveClientModel(task)?.mediaCapabilities : undefined
}

export const supportsVideoInputMode = (capabilities: ClientModelMediaCapabilities | undefined, mode: VideoInput['mode']): boolean =>
  !capabilities || (mode === 'frames' ? Boolean(capabilities.firstFrame)
    : Boolean((capabilities.referenceImages?.max ?? 0) > 0 || (capabilities.referenceVideos?.max ?? 0) > 0 || (capabilities.referenceAudios?.max ?? 0) > 0))

export const defaultVideoInput = (slots: NodeMediaSlots, capabilities?: ClientModelMediaCapabilities, preferred?: VideoInput['mode']): VideoInput => {
  const inferred = createVideoInput(slots)
  const mode = preferred && supportsVideoInputMode(capabilities, preferred) ? preferred
    : supportsVideoInputMode(capabilities, inferred.mode) ? inferred.mode : inferred.mode === 'frames' ? 'references' : 'frames'
  return { ...inferred, mode }
}

export const changeVideoInputMode = (node: VideoGenerationCanvasNode, mode: VideoInput['mode']): boolean => {
  const capabilities = videoCapabilities(node)
  if (!supportsVideoInputMode(capabilities, mode)) return false
  node.data.config.videoInput = switchVideoInputMode(node.data.mediaSlots ?? {}, node.data.config.videoInput, mode, !capabilities || Boolean(capabilities.lastFrame))
  return true
}

export const bindVideoFrame = (node: VideoGenerationCanvasNode, slot: 'firstFrame' | 'lastFrame', id: string): boolean => {
  const capabilities = videoCapabilities(node)
  if (capabilities && !capabilities[slot]) return false
  const binding = node.data.config.videoInput ?? defaultVideoInput(node.data.mediaSlots ?? {}, capabilities)
  if (!videoImageItems(node.data.mediaSlots ?? {}, binding).some(item => item.id === id)) return false
  const next = { ...binding, mode: 'frames' as const }
  const key = slot === 'firstFrame' ? 'firstFrameId' : 'lastFrameId'
  const otherKey = slot === 'firstFrame' ? 'lastFrameId' : 'firstFrameId'
  const previous = next[key]
  if (next[otherKey] === id) next[otherKey] = previous
  next[key] = id
  node.data.config.videoInput = next
  return true
}

export const videoInputIssue = (node: VideoGenerationCanvasNode) =>
  videoInputProblem(node.data.mediaSlots ?? {}, node.data.config.videoInput, videoCapabilities(node))

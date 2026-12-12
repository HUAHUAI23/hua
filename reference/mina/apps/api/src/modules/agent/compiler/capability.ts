import type { GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { ProductionPlanMode } from '@mina/contracts/modules/agent/plan-graph'
import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'

import { emptyMediaEnvelope, type MediaEnvelope } from '../../tasks/config/media-envelope'
import type { ParsedDuration, VideoCapabilityProbe, CompilerModelRegistry } from './compiler-types'
import { imageFrameRatio } from './image-frame'

const placeholderMedia = (kind: 'image' | 'audio' | 'video', index: number): MediaInput => ({
  kind,
  role: kind === 'audio' ? 'reference_audio' : kind === 'video' ? 'reference_video' : 'reference_image',
  url: `mina://compiler-placeholder/${kind}/${index}`,
  source: { type: 'external_url' },
})

/**
 * Capability questions are answered here by preparing a throwaway task, so every probe states a
 * valid prompt: a spec is free to reject an empty one, and that rejection says nothing about what
 * the model can do.
 */
const PROBE_PROMPT = 'Compiler capability probe.'

const maxOrZero = (value: { max: number } | undefined): number => value?.max ?? 0

const videoParams = (
  profile: GenerationProfile,
  spec: ReturnType<CompilerModelRegistry['get']>,
  input: {
    durationSeconds: number
  },
): Record<string, unknown> => {
  const keys = specParamKeys(spec)
  return {
    ...spec.publicDescriptor?.defaults,
    ...profile.videoDefaults.params,
    ...(keys.has('generateAudio') ? { generateAudio: profile.videoDefaults.generateAudio ?? true } : {}),
    ...(profile.videoDefaults.aspectRatio && keys.has('aspectRatio') ? { aspectRatio: profile.videoDefaults.aspectRatio } : {}),
    ...(profile.videoDefaults.aspectRatio && keys.has('ratio') ? { ratio: profile.videoDefaults.aspectRatio } : {}),
    durationSeconds: input.durationSeconds,
    resolution: profile.videoDefaults.resolution,
  }
}

const specParamKeys = (spec: ReturnType<CompilerModelRegistry['get']>): Set<string> => {
  const shape = (spec.paramsSchema as { shape?: unknown }).shape
  return shape && typeof shape === 'object' ? new Set(Object.keys(shape)) : new Set()
}

const imageParams = (
  profile: GenerationProfile,
  imageSpec: ReturnType<CompilerModelRegistry['get']>,
): Record<string, unknown> => {
  const paramKeys = specParamKeys(imageSpec)
  const hasNativeAspectRatio = paramKeys.has('aspectRatio')
  const sizeValue = profile.imageDefaults.size
    ?? (!paramKeys.has('resolution') && paramKeys.has('size') ? profile.imageDefaults.resolution : undefined)
  return {
    ...profile.imageDefaults.params,
    ...(profile.imageDefaults.aspectRatio && hasNativeAspectRatio ? { aspectRatio: profile.imageDefaults.aspectRatio } : {}),
    ...(profile.imageDefaults.resolution && paramKeys.has('resolution') ? { resolution: profile.imageDefaults.resolution } : {}),
    ...(sizeValue && paramKeys.has('imageSize') ? { imageSize: sizeValue } : {}),
    ...(sizeValue && paramKeys.has('size') ? { size: sizeValue } : {}),
  }
}

const mediaForMode = (input: {
  audioCount: number
  imageCount: number
  mode: ProductionPlanMode
}): MediaEnvelope => {
  const media = emptyMediaEnvelope()
  if (input.mode === 'first_frame') {
    if (input.imageCount > 0) {
      media.firstFrame = placeholderMedia('image', 0)
    }
  } else if (input.mode === 'first_last_frame') {
    if (input.imageCount > 0) {
      media.firstFrame = placeholderMedia('image', 0)
    }
    if (input.imageCount > 1) {
      media.lastFrame = placeholderMedia('image', 1)
    }
  } else if (input.mode === 'reference_images' || input.mode === 'i2i_video') {
    media.referenceImages = Array.from({ length: input.imageCount }, (_unused, index) => placeholderMedia('image', index))
  }
  media.referenceAudios = Array.from({ length: input.audioCount }, (_unused, index) => placeholderMedia('audio', index))
  return media
}

const candidateDurations = (preferred: number): number[] => {
  const candidates = new Set<number>([preferred])
  for (let seconds = 1; seconds <= 120; seconds += 1) {
    candidates.add(seconds)
  }
  return [...candidates]
}

const modeFitsCapabilities = (
  mode: ProductionPlanMode,
  input: {
    audioCount: number
    imageCount: number
  },
  media: ReturnType<CompilerModelRegistry['get']>['capabilities']['media'],
): boolean => {
  if (input.audioCount > maxOrZero(media.referenceAudios)) {
    return false
  }
  if (mode === 'text_to_video') {
    return input.imageCount === 0
  }
  if (mode === 'first_frame') {
    return media.firstFrame === true && input.imageCount <= 1
  }
  if (mode === 'first_last_frame') {
    return media.firstFrame === true && media.lastFrame === true && input.imageCount <= 2
  }
  if (mode === 'reference_images') {
    return Boolean(media.referenceImages) && input.imageCount <= maxOrZero(media.referenceImages)
  }
  return media.firstFrame === true && input.imageCount <= 1
}

/**
 * Whether a continuation reaches the video model only as its first frame: the model takes no
 * reference image but does take a first frame (docs/design/agent-plaza/40 §1).
 */
export const continuationFirstFrameOnly = (probe: VideoCapabilityProbe): boolean => {
  const durationSeconds = probe.defaultDurationSeconds
  return !probe.canPrepareVideo({ mode: 'reference_images', imageCount: 1, durationSeconds }) && probe.canPrepareVideo({ mode: 'first_frame', imageCount: 1, durationSeconds })
}

export const createVideoCapabilityProbe = (
  registry: CompilerModelRegistry,
  profile: GenerationProfile,
): VideoCapabilityProbe => {
  const videoSpec = registry.get('video_generation', profile.videoDefaults.providerName, profile.videoDefaults.model)
  const imageSpec = registry.get('image_generation', profile.imageDefaults.providerName, profile.imageDefaults.model)
  const defaultDurationSeconds = profile.videoDefaults.defaultDurationSeconds

  const videoDraft = (input: {
    durationSeconds: number
    mode: ProductionPlanMode
    prompt: string
  }): TaskConfig => ({
    kind: 'video_generation',
    provider: profile.videoDefaults.providerName,
    model: profile.videoDefaults.model,
    prompt: input.prompt,
    media: emptyMediaEnvelope(),
    params: videoParams(profile, videoSpec, input),
  })

  const canPrepareVideo = (input: {
    audioCount?: number
    durationSeconds: number
    imageCount?: number
    mode: ProductionPlanMode
  }): boolean => {
    const imageCount = input.imageCount ?? 0
    const audioCount = input.audioCount ?? 0
    if (!modeFitsCapabilities(input.mode, { audioCount, imageCount }, videoSpec.capabilities.media)) {
      return false
    }
    try {
      videoSpec.prepareConfig({
        draft: videoDraft({
          durationSeconds: input.durationSeconds,
          mode: input.mode,
          prompt: PROBE_PROMPT,
        }),
        media: mediaForMode({
          audioCount,
          imageCount,
          mode: input.mode,
        }),
      })
      return true
    } catch {
      return false
    }
  }

  let range: { min: number; max: number } | undefined | null = null
  /** Read from the model's own validation, in the first input mode that accepts any length. */
  const durationRange = (): { min: number; max: number } | undefined => {
    if (range !== null) return range
    range = undefined
    for (const probe of [{ mode: 'text_to_video' as const, imageCount: 0 }, { mode: 'first_frame' as const, imageCount: 1 }, { mode: 'reference_images' as const, imageCount: 1 }]) {
      const offered = candidateDurations(defaultDurationSeconds).filter(seconds => canPrepareVideo({ durationSeconds: seconds, ...probe }))
      if (offered.length) { range = { min: Math.min(...offered), max: Math.max(...offered) }; break }
    }
    return range
  }

  const resolveDuration = (input: {
    duration?: ParsedDuration
    mode: ProductionPlanMode
  }): { adjusted: boolean; seconds: number } => {
    if (!input.duration || input.duration.kind === 'default') {
      return {
        adjusted: false,
        seconds: defaultDurationSeconds,
      }
    }
    const requestedDuration = input.duration
    if (canPrepareVideo({
      durationSeconds: requestedDuration.seconds,
      mode: input.mode,
    })) {
      return {
        adjusted: false,
        seconds: requestedDuration.seconds,
      }
    }
    for (const seconds of candidateDurations(requestedDuration.seconds)
      .filter((seconds) => seconds !== requestedDuration.seconds)
      .sort((a, b) => Math.abs(a - requestedDuration.seconds) - Math.abs(b - requestedDuration.seconds) || a - b)) {
      if (canPrepareVideo({
        durationSeconds: seconds,
        mode: input.mode,
      })) {
        return {
          adjusted: true,
          seconds,
        }
      }
    }
    return {
      adjusted: true,
      seconds: defaultDurationSeconds,
    }
  }

  const imageDraft = (input: { prompt: string; aspectRatio?: string }): TaskConfig => {
    const prepare = (aspectRatio?: string) => imageSpec.prepareConfig({
      draft: {
        kind: 'image_generation',
        provider: profile.imageDefaults.providerName,
        model: profile.imageDefaults.model,
        prompt: input.prompt,
        params: { ...imageParams(profile, imageSpec), ...(aspectRatio ? { aspectRatio } : {}) },
      },
      media: emptyMediaEnvelope(),
    })
    // A requested frame the model does not offer falls back to the profile's own.
    if (input.aspectRatio && specParamKeys(imageSpec).has('aspectRatio')) {
      try { return prepare(input.aspectRatio) } catch { /* use the profile frame */ }
    }
    return prepare()
  }

  return {
    defaultDurationSeconds,
    durationRange,
    imageFrameRatio: (() => {
      try { return imageFrameRatio(imageDraft({ prompt: PROBE_PROMPT }).params) } catch { return undefined }
    })(),
    videoAspectRatio: profile.videoDefaults.aspectRatio,
    imageDrawsVideoFrame: (() => {
      const aspectRatio = profile.videoDefaults.aspectRatio
      const videoFrame = aspectRatio ? imageFrameRatio({ aspectRatio }) : undefined
      if (!aspectRatio || videoFrame === undefined) return false
      try {
        const imageFrame = imageFrameRatio(imageDraft({ prompt: PROBE_PROMPT, aspectRatio }).params)
        return imageFrame !== undefined && Math.abs(imageFrame - videoFrame) < 0.01
      } catch { return false }
    })(),
    maxAudios: maxOrZero(videoSpec.capabilities.media.referenceAudios),
    maxImageInputs: maxOrZero(imageSpec.capabilities.media.inputImages),
    maxImages: Math.max(maxOrZero(videoSpec.capabilities.media.referenceImages),
      (videoSpec.capabilities.media.firstFrame ? 1 : 0) + (videoSpec.capabilities.media.lastFrame ? 1 : 0)),
    maxVideos: maxOrZero(videoSpec.capabilities.media.referenceVideos),
    canPrepareVideo,
    resolveDuration,
    videoTaskDraft(input) {
      return videoSpec.prepareConfig({
        draft: videoDraft(input),
        media: emptyMediaEnvelope(),
      })
    },
    imageTaskDraft: imageDraft,
  }
}

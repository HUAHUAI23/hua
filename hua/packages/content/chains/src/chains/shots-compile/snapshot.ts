/** 从 Host 授权的 AST 清单与 GEN 参数构造编译快照。 */
import type { PlanShot, ReferenceSnapshot, ShotCapabilities } from '@hua/compiler'
import { durationOptions } from '@hua/contracts'
import type { ModelSpecView } from '@hua/generation'
import type { AssetManifest, StoryAssets } from '@hua/story-assets'
import { ChainError } from '../../errors.ts'
import type { ChainContext } from '../../input.ts'
import type { ChainIntents, ChainScope } from '../../requests.ts'

/** 仅保留清单实际列出的键，主图和默认状态由 AST 决定。 */
export function shotAssets(scope: ChainScope, manifest: AssetManifest, service: Pick<StoryAssets, 'get'>): ReferenceSnapshot['assets'] {
  const { refs } = manifest
  return [...refs.values()].flatMap(ref => {
    if (ref.kind !== 'asset') return []
    const asset = service.get(ref.assetId)
    if (asset.scope.kind !== scope.kind || asset.scope.id !== scope.id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const { id, refKey, defaultVariantId } = asset
    return [{
      id, refKey, defaultVariantId,
      variants: asset.variants.filter(item => refs.has(item.refKey))
        .map(({ id, refKey, stateKey, title }) => ({ id, refKey, stateKey, title })),
      images: asset.images.filter(item => refs.has(item.refKey))
        .map(({ variantId, refKey, mediaId, isPrimary }) => ({ variantId, refKey, mediaId, isPrimary })),
    }]
  })
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** GEN 公开的可选秒数和默认时长。 */
export function videoTiming({ ui }: ModelSpecView, params: Readonly<Record<string, unknown>>) {
  const field = ui?.fields.find(item => item.key === 'durationSeconds')
  const options = durationOptions(ui, params)
  const seconds = options?.seconds ?? []
  const reference = durationOptions(ui, params, true)?.seconds
  const automaticOnly = options?.automatic && !seconds.length
  const fallback = ui?.defaults.durationSeconds ?? field?.defaultValue
  return {
    seconds, ...(reference && { reference }), ...(automaticOnly && { automaticOnly }),
    ...(positive(fallback) && (!seconds.length || seconds.includes(fallback)) && { fallback }),
  }
}

function limit(supported?: boolean, maximum?: number) {
  return supported === false ? 0 : maximum ?? 0
}

/** 未声明可选时长的模型沿用镜头给定的秒数，不擅自改写分镜。 */
export function shotCapabilities(
  context: ChainContext, intent: ChainIntents['shots_compile'], shots: readonly PlanShot[],
): ShotCapabilities {
  if (context.shotCapabilities) return context.shotCapabilities
  const { video, firstFrame, timing } = context
  if (video?.outputKind !== 'video' || (intent.firstFrame && firstFrame?.outputKind !== 'image')) {
    throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  }
  const requested = intent.video.params.durationSeconds
  const fallback = positive(requested) ? requested : timing?.fallback
  const seconds = timing?.seconds.length ? timing.seconds : [...new Set(shots.flatMap(shot => {
    const duration = shot.sourceDuration ?? shot.duration
    return duration?.kind === 'seconds' ? [duration.seconds] : []
  }).concat(fallback ? [fallback] : []))].sort((a, b) => a - b)
  const defaultDurationSeconds = fallback ?? seconds[0] ?? (timing?.automaticOnly ? -1 : undefined)
  if (!defaultDurationSeconds) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  const maxReferenceImages = limit(video.supportsReferenceImages, video.maxReferenceImages ?? video.maxInputImages)
  const maxReferenceAudio = limit(video.supportsReferenceAudio, video.maxReferenceAudio ?? video.maxInputAudio)
  const maxReferenceVideos = limit(video.supportsReferenceVideos, video.maxReferenceVideos ?? video.maxInputVideos)
  return {
    maxReferenceImages, maxReferenceAudio, maxReferenceVideos, maxKeyframeInputs: firstFrame?.maxInputImages ?? 0,
    ...(!timing?.seconds.length && { undeclaredDurations: true }),
    defaultDurationSeconds, ...(timing?.automaticOnly && { automaticOnly: true }), referenceAudioRequiresVisualInput: false,
    durations: {
      text_to_video: seconds,
      ...((maxReferenceImages || maxReferenceAudio || maxReferenceVideos) && { reference_images: timing?.reference ?? seconds }),
      ...(video.supportsFirstFrame && { first_frame: seconds }),
      ...(video.supportsFirstFrame && video.supportsLastFrame && { first_last_frame: seconds }),
    },
  }
}

/** Media-dependent video constraints enforced by prepareConfig after parameter schema validation. */
import type { NodeMediaSlots } from '@hua/contracts'
import type { GenerationModelOption, ModelParamValue } from './types.ts'

/** A continuation supplies the same first frame as an explicit image slot. */
export function videoMediaRules(slots: NodeMediaSlots, key: GenerationModelOption['key'], continuation: boolean) {
  const mini = key === 'video/volcengine/doubao-seedance-2-0-mini-260615'
  const seedance = mini || key === 'video/volcengine/doubao-seedance-2-5-260628'
    || key === 'video/volcengine/doubao-seedance-2-5-flash-261115'
  const veo = key === 'video/google/veo-3.1-generate-preview' || key === 'video/google/veo-3.1-fast-generate-preview'
  const first = continuation || !!slots.firstFrame?.length
  const visual = !!(slots.referenceImages?.length || slots.referenceVideos?.length)
  const audio = !!slots.referenceAudios?.length
  const references = visual || audio
  const frameConflict = (seedance || veo) && (first ? references : !!slots.lastFrame?.length)
  const audioNeedsVisualReference = mini && !frameConflict && audio && !visual
  const personGeneration = first || references || slots.lastFrame?.length ? 'allow_adult' : 'allow_all'
  return {
    personGeneration: veo ? personGeneration : undefined,
    incompatible: frameConflict || audioNeedsVisualReference,
    audioNeedsVisualReference,
    adaptive: seedance && first,
    eightSeconds: veo && !!slots.referenceImages?.length,
  }
}

/** Apply media constraints to the latest slots after local or Host model reconciliation. */
export function paramsForMedia(
  data: { readonly mediaSlots: NodeMediaSlots },
  model: Pick<GenerationModelOption, 'key'>,
  params: Record<string, ModelParamValue>,
  continuation = false,
): Record<string, ModelParamValue> {
  const rules = videoMediaRules(data.mediaSlots, model.key, continuation)
  if (rules.adaptive) return { ...params, ratio: 'adaptive' }
  if (!rules.personGeneration) return params
  const next = { ...params }
  if (rules.eightSeconds) next.durationSeconds = 8
  if (next.personGeneration !== rules.personGeneration) delete next.personGeneration
  return next
}

/** Media-dependent video constraints enforced by prepareConfig after parameter schema validation. */
import type { MediaSlotName, NodeMediaSlots } from '@hua/contracts'
import type { GenerationModelOption, ModelParamValue } from './types.ts'

/** A new node has only its incoming slot until the Host assigns slot item IDs. */
export function videoMediaRules(slots: NodeMediaSlots | MediaSlotName, key: GenerationModelOption['key'], continuation: boolean) {
  const mini = key === 'video/volcengine/doubao-seedance-2-0-mini-260615'
  const seedance = mini || key === 'video/volcengine/doubao-seedance-2-5-260628'
    || key === 'video/volcengine/doubao-seedance-2-5-flash-261115'
  const veo = key === 'video/google/veo-3.1-generate-preview' || key === 'video/google/veo-3.1-fast-generate-preview'
  const has = (slot: MediaSlotName) => typeof slots === 'string' ? slots === slot : !!slots[slot]?.length
  const first = continuation || has('firstFrame')
  const visual = has('referenceImages') || has('referenceVideos')
  const audio = has('referenceAudios')
  const references = visual || audio
  const frameConflict = (seedance || veo) && (first ? references : has('lastFrame'))
  const audioNeedsVisualReference = mini && !frameConflict && audio && !visual
  const personGeneration = first || references || has('lastFrame') ? 'allow_adult' : 'allow_all'
  return {
    personGeneration: veo ? personGeneration : undefined,
    incompatible: frameConflict || audioNeedsVisualReference,
    audioNeedsVisualReference,
    adaptive: seedance && first,
    eightSeconds: veo && has('referenceImages'),
  }
}

/** Apply media constraints to the incoming edge on creation or the current slots on edit. */
export function paramsForMedia(
  data: { readonly mediaSlots: NodeMediaSlots } | { readonly targetSlot: MediaSlotName },
  model: Pick<GenerationModelOption, 'key'>,
  params: Record<string, ModelParamValue>,
  continuation = false,
): Record<string, ModelParamValue> {
  const rules = videoMediaRules('targetSlot' in data ? data.targetSlot : data.mediaSlots, model.key, continuation)
  if (rules.adaptive) return { ...params, ratio: 'adaptive' }
  if (!rules.personGeneration) return params
  const next = { ...params }
  if (rules.eightSeconds) next.durationSeconds = 8
  if (next.personGeneration !== rules.personGeneration) delete next.personGeneration
  return next
}

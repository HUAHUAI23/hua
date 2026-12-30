/** Media-dependent video constraints enforced by prepareConfig after parameter schema validation. */
import type { MediaSlotName, NodeMediaSlots } from '@hua/contracts'
import type { GenerationModelOption, ModelParamValue } from './types.ts'

/** A new node has only its incoming slot until the Host assigns slot item IDs. */
export function videoMediaRules(slots: NodeMediaSlots | MediaSlotName, capabilities: GenerationModelOption['capabilities'], continuation: boolean) {
  const has = (slot: MediaSlotName) => typeof slots === 'string' ? slots === slot : !!slots[slot]?.length
  const first = continuation || has('firstFrame')
  const visual = has('referenceImages') || has('referenceVideos')
  const audio = has('referenceAudios')
  const references = visual || audio
  const frameConflict = !!capabilities?.exclusiveFrameMode && (first ? references : has('lastFrame'))
  const audioNeedsVisualReference = !!capabilities?.audioNeedsVisualReference && !frameConflict && audio && !visual
  const personGeneration = first || references || has('lastFrame') ? 'allow_adult' : 'allow_all'
  return {
    personGeneration: capabilities?.personGenerationByMedia ? personGeneration : undefined,
    incompatible: frameConflict || audioNeedsVisualReference,
    audioNeedsVisualReference,
    adaptive: !!capabilities?.adaptiveFirstFrame && first,
    durationSeconds: has('referenceImages') ? capabilities?.referenceDurationSeconds : undefined,
  }
}

/** Apply media constraints to the incoming edge on creation or the current slots on edit. */
export function paramsForMedia(
  data: { readonly mediaSlots: NodeMediaSlots } | { readonly targetSlot: MediaSlotName },
  model: Pick<GenerationModelOption, 'capabilities'>,
  params: Record<string, ModelParamValue>,
  continuation = false,
): Record<string, ModelParamValue> {
  const rules = videoMediaRules('targetSlot' in data ? data.targetSlot : data.mediaSlots, model.capabilities, continuation)
  if (rules.adaptive) return { ...params, ratio: 'adaptive' }
  if (!rules.personGeneration && !rules.durationSeconds) return params
  const next = { ...params }
  if (rules.durationSeconds) next.durationSeconds = rules.durationSeconds
  if (rules.personGeneration && next.personGeneration !== rules.personGeneration) delete next.personGeneration
  return next
}

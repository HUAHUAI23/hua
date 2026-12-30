/** Shared model and media checks for the generation composer and video card. */
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { GenerationModelOption, ModelParamValidationResult } from '../types.ts'
import { countNodeSlotEffectiveItems, mediaSlotsForNodeType, remainingMediaInputs } from './connection-policy.ts'
import { videoMediaRules } from '../model-media.ts'
import { evaluateGenerationRunReadiness } from './model-params.ts'

type GenerationData = Extract<CanvasNode['data'], { nodeType: 'video_generation' | 'image_generation' }>

/** Check slot support and capacity without excluding models whose parameters can still be edited. */
export function supportsNodeMedia(
  data: GenerationData,
  model: GenerationModelOption,
  nodes: readonly CanvasNode[],
  continuation: boolean,
): boolean {
  if (!continuation && !Object.values(data.mediaSlots).some(items => items.length)) return true
  if (videoMediaRules(data.mediaSlots, model.capabilities, continuation).incompatible) return false
  const slots = mediaSlotsForNodeType(data.nodeType, model.capabilities)
  if (continuation && (data.mediaSlots.firstFrame?.length || !slots.some(item => item.slot === 'firstFrame'))) return false
  const remaining = remainingMediaInputs(slots, data.mediaSlots, model.capabilities, nodes, continuation)
  return mediaSlotsForNodeType(data.nodeType).every(({ slot }) =>
    !data.mediaSlots[slot]?.length || (remaining.get(slot) ?? -1) >= 0)
}

export { paramsForMedia } from '../model-media.ts'

const UNSUPPORTED_MEDIA = {
  inputImages: 'unsupportedInputImages',
  firstFrame: 'unsupportedFirstFrame',
  lastFrame: 'unsupportedLastFrame',
  referenceImages: 'unsupportedReferenceImages',
  referenceVideos: 'unsupportedReferenceVideos',
  referenceAudios: 'unsupportedReferenceAudios',
} as const

/** Name what the selected model cannot use, so the user knows what to change. */
function unsupportedMedia(data: GenerationData, model: GenerationModelOption, continuation: boolean) {
  const slots = data.mediaSlots
  const supported = new Set(mediaSlotsForNodeType(data.nodeType, model.capabilities).map(item => item.slot))
  if (continuation && !supported.has('firstFrame')) return 'unsupportedContinuation'
  for (const { slot } of mediaSlotsForNodeType(data.nodeType)) {
    if (slots[slot]?.length && !supported.has(slot)) return UNSUPPORTED_MEDIA[slot]
  }
  if (videoMediaRules(slots, model.capabilities, continuation).incompatible) {
    return continuation || slots.firstFrame?.length ? 'framesWithReferences' : 'lastFrameNeedsFirst'
  }
  return 'tooManyMedia'
}

function mediaIssue(
  node: CanvasNode,
  data: GenerationData,
  model: GenerationModelOption,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
) {
  const continuation = edges.some(edge => edge.target === node.id && edge.kind === 'continuation')
  const { params, mediaSlots } = data
  const rules = videoMediaRules(mediaSlots, model.capabilities, continuation)
  if (rules.audioNeedsVisualReference) return 'audioNeedsVisualReference'
  if (!supportsNodeMedia(data, model, nodes, continuation)) return unsupportedMedia(data, model, continuation)
  if (rules.adaptive && (params.ratio ?? model.ui.defaults.ratio) !== 'adaptive') return 'firstFrameRatio'
  if (rules.personGeneration && params.personGeneration !== undefined && params.personGeneration !== rules.personGeneration) {
    return 'incompatiblePersonGeneration'
  }
  if (rules.durationSeconds && (params.durationSeconds ?? model.ui.defaults.durationSeconds) !== rules.durationSeconds) {
    return 'referenceImageDuration'
  }
  const singleImage = params.layerDecomposition === true
    || (params.background === 'transparent' && model.ui.defaults.background === 'opaque')
  if (singleImage && countNodeSlotEffectiveItems(node, 'inputImages', nodes, edges) !== 1) return 'oneImage'
  const mode = params.omniReferenceTaskType
  if ((mode === 'edit' || mode === 'extend') && !mediaSlots.referenceVideos?.length) return 'needVideo'
  if (mode === 'reference' && !mediaSlots.referenceImages?.length
    && !mediaSlots.referenceVideos?.length && !mediaSlots.referenceAudios?.length) return 'needReference'
  return undefined
}

/** Both run buttons require valid parameters and media for the selected model. */
export function generationReadiness(
  node: CanvasNode,
  models: readonly GenerationModelOption[],
  schemaValidation: ModelParamValidationResult | null,
  nodes: readonly CanvasNode[] = [],
  edges: readonly CanvasEdge[] = [],
) {
  const { data } = node
  if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return null
  const readiness = evaluateGenerationRunReadiness({
    kind: data.nodeType === 'video_generation' ? 'video' : 'image',
    model: data.model, prompt: data.prompt, params: data.params, models, schemaValidation,
  })
  const issue = readiness.selectedModel ? mediaIssue(node, data, readiness.selectedModel, nodes, edges) : undefined
  // 目录为空时仍在加载，不能断定模型已下架。
  const modelUnavailable = !!data.model && !readiness.selectedModel && models.length > 0
  return { ...readiness, modelUnavailable, mediaIssue: issue, canRun: readiness.canRun && !issue } as const
}

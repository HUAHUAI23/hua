/** Shared model and media checks for the generation composer and video card. */
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { GenerationModelOption, ModelParamValidationResult, ModelParamValue } from '../types.ts'
import { countNodeSlotEffectiveItems, mediaSlotsForNodeType, remainingMediaInputs } from './connection-policy.ts'
import { evaluateGenerationRunReadiness } from './model-params.ts'

type GenerationData = Extract<CanvasNode['data'], { nodeType: 'video_generation' | 'image_generation' }>

/** Check slot support and capacity without excluding models whose parameters can still be edited. */
export function supportsNodeMedia(
  data: GenerationData,
  model: GenerationModelOption,
  nodes: readonly CanvasNode[],
  continuation: boolean,
): boolean {
  if (!continuation && !Object.values(data.mediaSlots).some(items => items?.length)) return true
  const slots = mediaSlotsForNodeType(data.nodeType, model.capabilities)
  if (continuation && (data.mediaSlots.firstFrame?.length || !slots.some(item => item.slot === 'firstFrame'))) return false
  const remaining = remainingMediaInputs(slots, data.mediaSlots, model.capabilities, nodes, continuation)
  return mediaSlotsForNodeType(data.nodeType).every(({ slot }) =>
    !data.mediaSlots[slot]?.length || (remaining.get(slot) ?? -1) >= 0)
}

// Veo's prepareConfig applies this limit to reference images even at 720p, independently of the parameter schema.
function requiresEightSeconds(data: GenerationData, model: GenerationModelOption) {
  return !!data.mediaSlots.referenceImages?.length && (
    model.key === 'video/google/veo-3.1-generate-preview' || model.key === 'video/google/veo-3.1-fast-generate-preview'
  )
}

/** Apply media constraints to the latest slots after local or Host model reconciliation. */
export function paramsForMedia(
  data: GenerationData,
  model: GenerationModelOption,
  params: Record<string, ModelParamValue>,
) {
  return requiresEightSeconds(data, model) ? { ...params, durationSeconds: 8 } : params
}

function mediaIssue(
  node: CanvasNode,
  data: GenerationData,
  model: GenerationModelOption,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
) {
  const continuation = edges.some(edge => edge.target === node.id && edge.kind === 'continuation')
  if (!supportsNodeMedia(data, model, nodes, continuation)) return 'connectionSlotUnsupported'
  const { params, mediaSlots } = data
  if (requiresEightSeconds(data, model) && (params.durationSeconds ?? model.ui.defaults.durationSeconds) !== 8) {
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
  return { ...readiness, mediaIssue: issue, canRun: readiness.canRun && !issue } as const
}

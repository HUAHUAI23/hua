import type {
  CompileReport,
  PlanItem,
  PlanMediaSlotItem,
  PlanNode,
} from '@mina/contracts/modules/agent/plan-graph'
import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'
import { assetReferencePopulation, assetStyleRevision, assetAnchorRenderKey, assetStateDefaultImage, assetStateBinding, assetReferenceRevision, type ImageRequest, type AssetReferenceRequirement, type StoryAsset, type StoryAssetImage, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { VideoCapabilityProbe } from './compiler-types'
import { compileTexts } from './compile-text'
import { deriveEdges, toTaskDraft } from './plan-graph-builder'
import { applyStyleToPrompt } from './style-injection'

export interface AssetImagePlanVariant {
  key: string
  description?: string
  negativePrompt?: string
  prompt: string
  tags?: string[]
  title?: string
}

export type PictureSource = { label: string; source: PlanMediaSlotItem['source'] }
type SelectedPicture = PictureSource & { role: 'base' | 'reference' }

interface CompileAssetImagePlanInput {
  asset: StoryAsset
  capability: Pick<VideoCapabilityProbe, 'maxImageInputs' | 'imageTaskDraft'>
  imageStyle?: StylePromptProfile
  locale: MinaLocale
  inheritedSourceNodeKey?: string
  inheritedCanvasNodeId?: string
  selectedPictures?: readonly SelectedPicture[]
  /** A character sheet's fixed layout, appended so the frame-decided layout holds whatever the prompt says. */
  layoutLine?: string
  reference?: AssetReferenceRequirement
  revision?: string
  force?: boolean
  /** A remake that edits this image (the state's current one) rather than drawing from words. */
  editBase?: StoryAssetImage
  /**
   * An edit from given pictures: the base first, then references, in the order the prompt names
   * them (image 1, image 2 …). Takes the place of `editBase`.
   */
  inputs?: Array<{ mediaObjectId: string; label: string; role?: 'base' | 'reference' | 'style_reference' | 'continuity' }>
  /** The person asked the result to replace the state's main image (see StoryAssetBinding.replacePrimary). */
  replacePrimary?: boolean
  request?: ImageRequest
  targetVariant: StoryAssetVariant
  variants: AssetImagePlanVariant[]
}

const variantNodePrompt = (variant: AssetImagePlanVariant): string =>
  variant.negativePrompt
    ? `${variant.prompt}\n\nAvoid: ${variant.negativePrompt}`
    : variant.prompt

const mediaObjectSlot = (
  asset: StoryAsset,
  image: StoryAssetImage,
): PlanMediaSlotItem => ({
  key: 'slot-image-existing-asset',
  label: asset.name,
  order: 0,
  required: true,
  slot: 'inputImages',
  source: { mediaObjectId: image.mediaObjectId, type: 'media_object' },
})

const nodeOutputSlot = (
  previousNodeKey: string,
  label: string,
): PlanMediaSlotItem => ({
  key: 'slot-image-previous-output',
  label,
  order: 0,
  required: true,
  slot: 'inputImages',
  source: { nodeKey: previousNodeKey, type: 'plan_node_output' },
})

const imageInputsUnsupportedIssue = {
  code: 'image_inputs_unsupported',
  message: 'The selected image model does not support image inputs, so continuity references were not linked.',
  params: {},
  severity: 'error' as const,
}

/**
 * The image that stands for a state's reference now, whether or not it still matches the
 * state's description: the one a remake that keeps the picture starts from.
 */
export const currentReferenceImage = (asset: StoryAsset, variant: StoryAssetVariant, renderKey: string): StoryAssetImage | undefined => {
  return assetStateBinding(asset, variant, { renderKey })?.image
}

export const assetImagePlanNodeKey = (
  asset: StoryAsset,
  variant: StoryAssetVariant,
  renderKey: string,
): string => `asset-${asset.refKey}-${variant.refKey}-${renderKey}`

export const compileAssetImagePlan = (input: CompileAssetImagePlanInput): PlanItem => {
  const texts = compileTexts(input.locale)
  const report: CompileReport = {
    adjustments: [],
    blockedRefs: [],
    issues: [],
  }
  const main = assetStateDefaultImage(input.asset, input.targetVariant)
  const existingImage = assetStateBinding(input.asset, input.targetVariant, { renderKey: input.reference?.renderKey })?.image
  const isAdditionalView = Boolean(input.reference && input.reference.renderKey !== assetAnchorRenderKey(input.asset.assetType))
  const request: ImageRequest = input.request ?? {
    operation: input.replacePrimary !== undefined ? 'edit' : 'create',
    resultPolicy: isAdditionalView ? 'additional' : input.replacePrimary === false ? 'candidate' : 'primary',
    previousImage: main?.refKey ?? null,
  }
  const inheritedVariant = isAdditionalView ? input.targetVariant : input.asset.variants.find((variant) => variant.id === input.targetVariant.inheritsFromVariantId)
    ?? input.asset.variants.find((variant) => variant.isDefault)
  const inheritedImage = input.inheritedSourceNodeKey || (!isAdditionalView && (input.targetVariant.isDefault || inheritedVariant?.id === input.targetVariant.id))
    ? undefined
    : inheritedVariant ? assetStateDefaultImage(input.asset, inheritedVariant) : undefined
  const canUseImageInputs = input.capability.maxImageInputs > 0
  const variants = existingImage && !input.force && request.operation === 'create' && request.resultPolicy === 'primary' ? [] : input.variants
  const needsSource = !input.targetVariant.isDefault || isAdditionalView
  const hasSourceNode = input.inheritedSourceNodeKey || input.inheritedCanvasNodeId

  if (needsSource && (inheritedImage || hasSourceNode) && !canUseImageInputs) {
    report.issues.push(imageInputsUnsupportedIssue)
  }
  const inputs = input.inputs ?? []
  if (needsSource && !inheritedImage && !hasSourceNode && !input.editBase && !inputs.length) {
    report.issues.push({
      code: 'variant_source_image_missing',
      message: 'This non-default variant needs an inherited/default image before image-to-image generation can be planned.',
      params: { variantRef: input.targetVariant.refKey },
      severity: 'error',
    })
  }

  const nodes: PlanNode[] = []
  for (const [index, variant] of variants.entries()) {
    const output = index === 0 ? request : { ...request, resultPolicy: 'additional' as const }
    const isPrimaryReference = output.resultPolicy === 'primary'
    const nodeKey = assetImagePlanNodeKey(input.asset, input.targetVariant, variant.key)
    const prompt = applyStyleToPrompt(
      variantNodePrompt(input.layoutLine && !variant.prompt.includes(input.layoutLine)
        ? { ...variant, prompt: `${variant.prompt}\n\n${input.layoutLine}` } : variant),
      input.imageStyle,
      report,
      'image',
    )
    const mediaSlots: PlanMediaSlotItem[] = []
    if (inputs.length && index === 0) {
      mediaSlots.push(...inputs.map((item, order): PlanMediaSlotItem => ({ key: `slot-image-input-${order + 1}`, label: item.label, order, required: true,
        ...(item.role ? { role: item.role } : {}),
        slot: 'inputImages', source: { mediaObjectId: item.mediaObjectId, type: 'media_object' } })))
    } else if (input.editBase && index === 0 && canUseImageInputs) {
      mediaSlots.push({ ...mediaObjectSlot(input.asset, input.editBase), key: 'slot-image-edit-base', role: 'base' })
    } else if (needsSource && inheritedImage && canUseImageInputs) {
      mediaSlots.push(mediaObjectSlot(input.asset, inheritedImage))
    } else if (needsSource && input.inheritedSourceNodeKey && canUseImageInputs) {
      mediaSlots.push(nodeOutputSlot(input.inheritedSourceNodeKey, input.asset.name))
    } else if (needsSource && input.inheritedCanvasNodeId && canUseImageInputs) {
      mediaSlots.push({ key: 'slot-image-existing-node', label: input.asset.name, order: 0, required: true, slot: 'inputImages',
        source: { type: 'canvas_node_output', nodeId: input.inheritedCanvasNodeId } })
    } else if (input.targetVariant.isDefault && index > 0 && canUseImageInputs) {
      const previousNode = nodes[index - 1]
      if (previousNode) {
        mediaSlots.push(nodeOutputSlot(previousNode.key, input.asset.name))
      }
    }
    if (index === 0) {
      for (const { source, label, role } of input.selectedPictures ?? []) {
        const order = mediaSlots.length
        mediaSlots.push({ key: 'selected-' + order, label, order, required: true, slot: 'inputImages', role, source })
      }
      if (mediaSlots.some((slot, index) => slot.role === 'base' && index !== 0)) {
        report.issues.push({ code: 'image_base_conflict', severity: 'error', params: {},
          message: 'Only the first input can be a base. Use references for additional pictures.' })
      }
      if (mediaSlots.length > input.capability.maxImageInputs || (input.editBase && !canUseImageInputs)) {
        report.issues.push({ code: 'image_input_capacity', severity: 'error', params: {},
          message: 'The selected pictures exceed the model input limit. Choose fewer pictures or another model.' })
      }
    }
    nodes.push({
      assetBinding: {
        request: output,
        isPrimary: isPrimaryReference,
        ...(isPrimaryReference && output.operation !== 'create' ? { replacePrimary: true } : {}),
        refKey: input.asset.refKey,
        storyAssetId: input.asset.id,
        variantId: input.targetVariant.id,
        profile: {
          description: variant.description ?? [input.asset.description, input.targetVariant.description, input.reference?.description].filter(Boolean).join('\n').slice(0, 4_000),
          renderKey: variant.key,
          styleRevision: assetStyleRevision(input.imageStyle),
          sourceRevision: assetReferenceRevision(input.asset, input.targetVariant, variant.key),
          ...(assetReferencePopulation(input.asset, input.targetVariant, input.reference) ? { population: assetReferencePopulation(input.asset, input.targetVariant, input.reference) } : {}),
          tags: [...new Set(variant.tags ?? [])],
        },
      },
      key: nodeKey,
      mediaSlots,
      nodeType: 'image_generation',
      prompt,
      promptMentions: [],
      taskDraft: toTaskDraft(input.capability.imageTaskDraft({ prompt })),
      title: variant.title ?? texts.assetImageTitle({ name: input.asset.name }),
    })
  }

  const status = report.issues.some((issue) => issue.severity === 'error') || nodes.length === 0
    ? 'failed'
    : 'planned'

  return {
    edges: deriveEdges(nodes),
    ...(nodes.length > 1
      ? { group: { containerType: 'flow_group' as const, title: input.asset.name } }
      : {}),
    key: `asset-${input.asset.refKey}-${input.targetVariant.stateKey}${input.reference ? `-${input.reference.renderKey}` : ''}`,
    identity: { kind: 'asset_variant', variantId: input.targetVariant.id, ...(input.reference && input.reference.renderKey !== assetAnchorRenderKey(input.asset.assetType) ? { renderKey: input.reference.renderKey } : {}), ...(input.revision ? { revision: input.revision } : {}) },
    nodes,
    report,
    status,
    title: input.asset.name,
  }
}

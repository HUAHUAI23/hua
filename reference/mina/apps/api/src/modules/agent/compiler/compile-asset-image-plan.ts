import type {
  CompileReport,
  PlanItem,
  PlanMediaSlotItem,
  PlanNode,
} from '@mina/contracts/modules/agent/plan-graph'
import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'
import { assetReferencePopulation, assetStyleRevision, assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, imageMatchesAssetReference, type AssetReferenceRequirement, type StoryAsset, type StoryAssetImage, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { VideoCapabilityProbe } from './compiler-types'
import { compileTexts } from './compile-text'
import { deriveEdges, toTaskDraft } from './plan-graph-builder'
import { applyStyleToPrompt } from './style-injection'

export interface AssetImagePlanVariant {
  faceVisibility?: string
  framing?: string
  key: string
  negativePrompt?: string
  prompt: string
  tags?: string[]
  title?: string
  viewAngle?: string
}

interface CompileAssetImagePlanInput {
  asset: StoryAsset
  capability: Pick<VideoCapabilityProbe, 'maxImageInputs' | 'imageTaskDraft'>
  imageStyle?: StylePromptProfile
  locale: MinaLocale
  inheritedSourceNodeKey?: string
  inheritedCanvasNodeId?: string
  /** A character sheet's fixed layout, appended so the frame-decided layout holds whatever the prompt says. */
  layoutLine?: string
  reference?: AssetReferenceRequirement
  revision?: string
  force?: boolean
  /** A remake that edits this image (the state's current one) rather than drawing from words. */
  editBase?: StoryAssetImage
  /**
   * An edit from given pictures: the base first, then references, in the order the prompt names
   * them (image 1, image 2 …). Takes the place of `editBase`. At most what the model accepts.
   */
  inputs?: Array<{ mediaObjectId: string; label: string; role?: 'base' | 'style_reference' | 'continuity' }>
  /** The person asked the result to replace the state's main image (see StoryAssetBinding.replacePrimary). */
  replacePrimary?: boolean
  targetVariant: StoryAssetVariant
  variants: AssetImagePlanVariant[]
}

const variantNodePrompt = (variant: AssetImagePlanVariant): string =>
  variant.negativePrompt
    ? `${variant.prompt}\n\nAvoid: ${variant.negativePrompt}`
    : variant.prompt

const primaryImageForVariant = (asset: StoryAsset, variantId: string): StoryAssetImage | undefined => {
  const variant = asset.variants.find(item => item.id === variantId)
  const anchor = variant && assetReferenceRequirements(asset, variant).find(item => item.renderKey === assetAnchorRenderKey(asset.assetType))
  const images = variant && anchor ? asset.images.filter(image => imageMatchesAssetReference(asset, variant, anchor, image)) : []
  return images.find(image => image.isPrimary) ?? images[0]
}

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
  severity: 'warning' as const,
}

/**
 * The image that stands for a state's reference now, whether or not it still matches the
 * state's description: the one a remake that keeps the picture starts from.
 */
export const currentReferenceImage = (asset: StoryAsset, variant: StoryAssetVariant, renderKey: string): StoryAssetImage | undefined => {
  const anchor = assetAnchorRenderKey(asset.assetType)
  const images = asset.images.filter(image => image.variantId === variant.id && (image.profile?.renderKey ?? anchor) === renderKey)
  return images.find(image => image.isPrimary) ?? images[0]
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
  const existingImage = input.reference ? input.asset.images.find(image => imageMatchesAssetReference(input.asset, input.targetVariant, input.reference!, image, assetStyleRevision(input.imageStyle))) : primaryImageForVariant(input.asset, input.targetVariant.id)
  const isAdditionalView = Boolean(input.reference && input.reference.renderKey !== assetAnchorRenderKey(input.asset.assetType))
  const inheritedVariant = isAdditionalView ? input.targetVariant : input.asset.variants.find((variant) => variant.id === input.targetVariant.inheritsFromVariantId)
    ?? input.asset.variants.find((variant) => variant.isDefault)
  const inheritedImage = input.inheritedSourceNodeKey || (!isAdditionalView && (input.targetVariant.isDefault || inheritedVariant?.id === input.targetVariant.id))
    ? undefined
    : inheritedVariant ? primaryImageForVariant(input.asset, inheritedVariant.id) : undefined
  const canUseImageInputs = input.capability.maxImageInputs > 0
  const variants = existingImage && !input.force ? [] : input.variants
  const needsSource = !input.targetVariant.isDefault || isAdditionalView
  const hasSourceNode = input.inheritedSourceNodeKey || input.inheritedCanvasNodeId

  if ((input.editBase || input.inputs?.length || (needsSource && (inheritedImage || hasSourceNode))) && !canUseImageInputs) {
    report.issues.push(imageInputsUnsupportedIssue)
  }
  // An edit names its pictures itself; more than the model accepts are left out, last first.
  const inputs = canUseImageInputs ? (input.inputs ?? []).slice(0, input.capability.maxImageInputs) : []
  if (input.inputs && inputs.length < input.inputs.length && canUseImageInputs) {
    report.issues.push({ code: 'image_inputs_truncated', message: `The image model takes ${input.capability.maxImageInputs} input images; the rest were left out.`,
      params: { kept: inputs.length, given: input.inputs.length }, severity: 'warning' })
  }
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
    const isPrimaryReference = index === 0 && !isAdditionalView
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
    nodes.push({
      assetBinding: {
        isPrimary: isPrimaryReference,
        ...(input.replacePrimary && isPrimaryReference ? { replacePrimary: true } : {}),
        refKey: input.asset.refKey,
        storyAssetId: input.asset.id,
        variantId: input.targetVariant.id,
        profile: {
          description: [input.asset.description, input.targetVariant.description, input.reference?.description].filter(Boolean).join('\n').slice(0, 4_000),
          renderKey: variant.key,
          styleRevision: assetStyleRevision(input.imageStyle),
          sourceRevision: assetReferenceRevision(input.asset, input.targetVariant, variant.key),
          ...(assetReferencePopulation(input.asset, input.targetVariant, input.reference) ? { population: assetReferencePopulation(input.asset, input.targetVariant, input.reference) } : {}),
          ...(variant.faceVisibility ? { faceVisibility: variant.faceVisibility } : {}),
          ...(variant.framing ? { framing: variant.framing } : {}),
          tags: [...new Set([variant.key, ...(variant.tags ?? [])])],
          ...(variant.viewAngle ? { viewAngle: variant.viewAngle } : {}),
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

import type {
  CompileReport,
  PlanEdge,
  PlanItem,
  PlanMediaSlotItem,
  PlanNode,
  PlanPromptMention,
  ProductionPlanMode,
} from '@mina/contracts/modules/agent/plan-graph'
import type { TaskConfig, TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { StoryAssetBinding } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { AudioReference, PackedReferenceSlots, ResolvedPromptReference, VideoCapabilityProbe, VisualReference } from './compiler-types'
import { slottedVideos } from './token-renderer'
import { addAdjustment } from './compile-report'
import { compileTexts } from './compile-text'

export interface GeneratedImageNodeSpec {
  assetBinding?: StoryAssetBinding
  nodeKey: string
  prompt: string
  title: string
}

/** A shot's opening still: an image node drawn from its own refs, read by the video as image 1. */
export interface KeyframeNodeSpec {
  /** Imageless assets its refs needed, emitted with the shot's other fallback nodes. */
  generatedImageNodes: GeneratedImageNodeSpec[]
  key: string
  packed: PackedReferenceSlots
  prompt: string
  promptMentions: PlanPromptMention[]
  title: string
}

interface BuildPlanItemInput {
  capability: VideoCapabilityProbe
  durationSeconds: number
  generatedImageNodes: GeneratedImageNodeSpec[]
  groupTitle: string
  itemKey: string
  keyframe?: KeyframeNodeSpec
  locale: MinaLocale
  mode: ProductionPlanMode
  packed: PackedReferenceSlots
  prompt: string
  promptMentions: PlanPromptMention[]
  report: CompileReport
  title: string
}

/** Drop the media envelope from a prepared config; plan nodes carry
 * drafts and the canvas re-binds media through slots. */
export const toTaskDraft = (config: TaskConfig): TaskDraftConfig => ({
  kind: config.kind,
  model: config.model,
  params: config.params,
  prompt: config.prompt,
  provider: config.provider,
})

const visualSlotName = (mode: ProductionPlanMode | 'image_inputs', index: number): PlanMediaSlotItem['slot'] => {
  if (mode === 'image_inputs') {
    return 'inputImages'
  }
  if (mode === 'first_frame') {
    return 'firstFrame'
  }
  if (mode === 'first_last_frame') {
    return index === 0 ? 'firstFrame' : 'lastFrame'
  }
  return 'referenceImages'
}

const mediaSource = (ref: VisualReference | AudioReference): PlanMediaSlotItem['source'] => {
  if (ref.source.type === 'media_object') {
    return {
      mediaObjectId: ref.source.mediaObjectId,
      type: 'media_object',
    }
  }
  if (ref.source.type === 'generated') {
    return {
      nodeKey: ref.source.nodeKey,
      type: 'plan_node_output',
    }
  }
  if (ref.source.type === 'shot_output') {
    return { type: 'shot_output', shotId: ref.source.shotId, role: 'last_frame' }
  }
  return {
    expectedKind: ref.expectedKind,
    label: ref.source.label,
    type: 'placeholder',
  }
}

const visualSlotItems = (
  visuals: VisualReference[],
  mode: ProductionPlanMode | 'image_inputs',
): PlanMediaSlotItem[] =>
  visuals.map((ref, index) => ({
    key: `slot-image-${index + 1}`,
    label: ref.label,
    order: index,
    required: true,
    slot: visualSlotName(mode, index),
    source: mediaSource(ref),
  }))

const audioSlotItems = (audios: AudioReference[]): PlanMediaSlotItem[] =>
  audios.map((ref, index) => ({
    key: `slot-audio-${index + 1}`,
    label: ref.label,
    order: index,
    required: true,
    slot: 'referenceAudios',
    source: mediaSource(ref),
  }))

/** Reference clips (a bound reference-video segment, an attached clip) go to the model's video inputs. */
const videoSlotItems = (videos: ResolvedPromptReference[]): PlanMediaSlotItem[] =>
  slottedVideos(videos).map(({ ref, mediaObjectId }, index) => ({
    key: `slot-video-${index + 1}`,
    label: ref.label,
    order: index,
    required: true,
    slot: 'referenceVideos' as const,
    source: { mediaObjectId, type: 'media_object' as const },
  }))

const isVisualMention = (mention: PlanPromptMention): boolean =>
  mention.slotItemKey.startsWith('slot-image-')

/**
 * Edges are a projection of plan_node_output slot sources, mirroring
 * canvas semantics where media edges follow target node slots.
 */
export const deriveEdges = (nodes: PlanNode[]): PlanEdge[] => {
  const edges: PlanEdge[] = []
  const seen = new Set<string>()
  for (const node of nodes) {
    for (const slot of node.mediaSlots) {
      if (slot.source.type !== 'plan_node_output') {
        continue
      }
      const key = `${slot.source.nodeKey}->${node.key}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      edges.push({ fromNodeKey: slot.source.nodeKey, toNodeKey: node.key })
    }
  }
  return edges
}

export const buildPlanItem = (input: BuildPlanItemInput): PlanItem => {
  const texts = compileTexts(input.locale)
  const nodes: PlanNode[] = []
  const videoNodeKey = `${input.itemKey}-video`

  for (const spec of input.generatedImageNodes) {
    nodes.push({
      ...(spec.assetBinding ? { assetBinding: spec.assetBinding } : {}),
      key: spec.nodeKey,
      mediaSlots: [],
      nodeType: 'image_generation',
      prompt: spec.prompt,
      promptMentions: [],
      taskDraft: toTaskDraft(input.capability.imageTaskDraft({ prompt: spec.prompt })),
      title: spec.title,
    })
  }

  const visualItems = visualSlotItems(input.packed.visuals, input.mode)
  const audioItems = audioSlotItems(input.packed.audios)

  if (input.keyframe) {
    nodes.push({
      key: input.keyframe.key,
      mediaSlots: visualSlotItems(input.keyframe.packed.visuals, 'image_inputs'),
      nodeType: 'image_generation',
      prompt: input.keyframe.prompt,
      promptMentions: input.keyframe.promptMentions.filter(isVisualMention),
      taskDraft: toTaskDraft(input.capability.imageTaskDraft({
        prompt: input.keyframe.prompt,
        ...(input.capability.videoAspectRatio ? { aspectRatio: input.capability.videoAspectRatio } : {}),
      })),
      title: input.keyframe.title,
    })
  }

  const videoSlots: PlanMediaSlotItem[] = [...visualItems, ...videoSlotItems(input.packed.videos), ...audioItems]

  nodes.push({
    key: videoNodeKey,
    mediaSlots: videoSlots,
    nodeType: 'video_generation',
    prompt: input.prompt,
    promptMentions: input.promptMentions,
    taskDraft: toTaskDraft(input.capability.videoTaskDraft({
      durationSeconds: input.durationSeconds,
      mode: input.mode,
      prompt: input.prompt,
    })),
    title: input.title,
  })

  const edges = deriveEdges(nodes)
  const allSlots = nodes.flatMap((node) => node.mediaSlots)
  const placeholderCount = allSlots.filter((slot) => slot.source.type === 'placeholder').length
  for (const slot of allSlots) {
    if (slot.source.type === 'placeholder') {
      addAdjustment(input.report, 'placeholder_slot_added', { label: slot.source.label })
    }
  }

  const status = input.report.issues.some((issue) => issue.severity === 'error')
    ? 'failed'
    : placeholderCount > 0 || input.report.blockedRefs.length > 0
      ? 'blocked'
      : 'planned'

  return {
    edges,
    group: nodes.length > 1
      ? {
          containerType: 'flow_group',
          ...(status === 'blocked' ? { note: texts.groupBlockedNote() } : {}),
          title: input.groupTitle,
        }
      : undefined,
    key: input.itemKey,
    nodes,
    report: input.report,
    status,
    title: input.title,
  }
}

import { ShotCompileInputsSchema } from '../series/shot-compile-inputs'
import { z } from 'zod'

import { MediaSlotNameSchema } from '../media/slot.schemas'
import { StoryAssetBindingSchema } from '../story-assets/story-asset.schemas'
import { ResourceKindSchema, TaskDraftConfigSchema } from '../tasks/task.schemas'
import { ChainKeySchema } from './chain.schemas'

export const AgentPlanStatusSchema = z.enum(['planned', 'partial', 'blocked', 'failed'])
export const PlanItemStatusSchema = z.enum(['planned', 'blocked', 'failed'])
export const PlanNodeTypeSchema = z.enum(['image_generation', 'video_generation', 'text'])
export const PlanGroupContainerTypeSchema = z.enum(['flow_group', 'node_group'])

export const CompileAdjustmentCodeSchema = z.enum([
  'unknown_reference_removed',
  'implicit_reference_added',
  'reference_cap_truncated',
  'mode_fallback',
  'duration_clamped',
  'placeholder_slot_added',
  'style_applied',
  'duplicate_reference_merged',
  /** Why an asset reference image was planned (docs/design/agent-plaza/35 §C4). */
  'image_planned',
])

export const CompileIssueSeveritySchema = z.enum(['info', 'warning', 'error'])
/** 'i2i_video' is read on stored plans only; an opening still is now the shot's keyframe node. */
export const ProductionPlanModeSchema = z.enum(['text_to_video', 'first_frame', 'first_last_frame', 'reference_images', 'i2i_video'])

const primitiveParam = z.union([z.string(), z.number(), z.boolean()])

export const CompileAdjustmentSchema = z.object({
  code: CompileAdjustmentCodeSchema,
  params: z.record(z.string(), primitiveParam).default({}),
})

export const CompileIssueSchema = z.object({
  code: z.string().trim().min(1).max(120),
  severity: CompileIssueSeveritySchema,
  message: z.string().trim().min(1).max(1_000).optional(),
  params: z.record(z.string(), primitiveParam).default({}),
})

export const BlockedReferenceSchema = z.object({
  refKey: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(500),
  expectedKind: z.enum(['image', 'audio']),
})

export const CompileReportSchema = z.object({
  adjustments: z.array(CompileAdjustmentSchema).default([]),
  blockedRefs: z.array(BlockedReferenceSchema).default([]),
  durationSeconds: z.number().int().positive().optional(),
  issues: z.array(CompileIssueSchema).default([]),
  /** The shot opens on a generated still; the reason is the production model's own, for display. */
  keyframe: z.object({ reason: z.string().trim().max(1_000).optional() }).optional(),
  mode: ProductionPlanModeSchema.optional(),
})

export const PlanPromptMentionSchema = z.object({
  token: z.string().trim().min(1).max(120),
  slotItemKey: z.string().min(1),
})

export const PlanMediaSlotSourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('media_object'),
    mediaObjectId: z.string().min(1),
  }),
  z.object({
    type: z.literal('plan_node_output'),
    nodeKey: z.string().min(1),
    outputIndex: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('canvas_node_output'),
    nodeId: z.string().min(1),
  }),
  /**
   * The last frame of another shot's bound video, as that video stands when this shot renders: a
   * continuation (docs/design/agent-plaza/36). Resolved to the shot's node where the plan lands.
   */
  z.object({
    type: z.literal('shot_output'),
    shotId: z.string().min(1).max(64),
    role: z.literal('last_frame'),
  }),
  z.object({
    type: z.literal('placeholder'),
    label: z.string().trim().min(1).max(500),
    expectedKind: z.enum(['image', 'audio']),
  }),
])

export const PlanMediaSlotItemSchema = z.object({
  role: z.enum(['base', 'reference', 'style_reference', 'continuity']).optional(),
  key: z.string().min(1),
  slot: MediaSlotNameSchema,
  order: z.number().int().nonnegative(),
  source: PlanMediaSlotSourceSchema,
  label: z.string().trim().min(1).max(500).optional(),
  required: z.boolean().default(true),
})

const planNodeBase = z.object({
  key: z.string().min(1),
  title: z.string().trim().min(1).max(500),
  prompt: z.string().max(100_000),
  promptMentions: z.array(PlanPromptMentionSchema).default([]),
  mediaSlots: z.array(PlanMediaSlotItemSchema).default([]),
})

export const PlanNodeSchema = z.discriminatedUnion('nodeType', [
  planNodeBase.extend({
    nodeType: z.literal('image_generation'),
    taskDraft: TaskDraftConfigSchema,
    assetBinding: StoryAssetBindingSchema.optional(),
  }),
  planNodeBase.extend({
    nodeType: z.literal('video_generation'),
    taskDraft: TaskDraftConfigSchema,
  }),
  planNodeBase.extend({
    nodeType: z.literal('text'),
    taskDraft: TaskDraftConfigSchema.optional(),
  }),
])

export const PlanEdgeSchema = z.object({
  fromNodeKey: z.string().min(1),
  toNodeKey: z.string().min(1),
})

export const PlanGroupSchema = z.object({
  containerType: PlanGroupContainerTypeSchema,
  title: z.string().trim().min(1).max(500),
  note: z.string().max(5_000).optional(),
})

export const PlanItemIdentitySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('shot'),
    documentId: z.string().min(1),
    shotId: z.string().min(1),
  }),
  z.object({
    kind: z.literal('asset_variant'),
    variantId: z.string().min(1),
    renderKey: z.string().min(1).max(120).optional(),
    revision: z.string().min(1).max(160).optional(),
  }),
])

export const PlanItemSchema = z.object({
  key: z.string().min(1),
  title: z.string().trim().min(1).max(500),
  status: PlanItemStatusSchema,
  identity: PlanItemIdentitySchema.optional(),
  /** Identifies the inputs of a reusable, validated shot compilation or asset image prompt. */
  compilationFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** What this shot was compiled from, carried onto its canvas node to tell when it is out of date. */
  compileInputs: ShotCompileInputsSchema.optional(),
  group: PlanGroupSchema.optional(),
  nodes: z.array(PlanNodeSchema).default([]),
  edges: z.array(PlanEdgeSchema).default([]),
  report: CompileReportSchema.default({
    adjustments: [],
    blockedRefs: [],
    issues: [],
  }),
})

export const PlanGraphSchema = z.object({
  imagePurpose: z.enum(['batch', 'edit', 'supplement']).optional(),
  items: z.array(PlanItemSchema).min(1),
})

export const PlanPartSummarySchema = z.object({
  planId: z.string().min(1),
  chainKey: ChainKeySchema,
  status: AgentPlanStatusSchema,
  itemCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  /** Non-blocking compiler diagnostics; creative output remains valid when this is non-zero. */
  warningCount: z.number().int().nonnegative().optional(),
})

export const AgentPlanItemRecordSchema = z.object({
  id: z.string().min(1),
  itemIndex: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(500),
  sourceText: z.string().max(100_000),
  generatedText: z.string().max(100_000).optional(),
  status: PlanItemStatusSchema,
  durationSeconds: z.number().int().positive().optional(),
  compileReport: CompileReportSchema.optional(),
  errorCode: z.string().trim().min(1).max(160).optional(),
  errorDebugMessage: z.string().max(2_000).optional(),
})

export const AgentPlanRecordSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  chainKey: ChainKeySchema,
  sourceText: z.string().max(100_000),
  status: AgentPlanStatusSchema,
  items: z.array(AgentPlanItemRecordSchema),
  assistantMessageId: z.string().min(1).optional(),
  assistantRunId: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
  errorCode: z.string().trim().min(1).max(160).optional(),
  errorDebugMessage: z.string().max(2_000).optional(),
  errorMessageKey: z.string().trim().min(1).max(200).optional(),
  errorParams: z.record(z.string(), primitiveParam).optional(),
  planGraph: PlanGraphSchema.optional(),
  projectId: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  updatedAt: z.string().datetime(),
  workflowId: z.string().min(1).optional(),
})

export const AgentPlanResponseSchema = z.object({
  item: AgentPlanRecordSchema,
})

export const PlanNodeOutputKindSchema = ResourceKindSchema

export type AgentPlanStatus = z.infer<typeof AgentPlanStatusSchema>
export type AgentPlanItemRecord = z.infer<typeof AgentPlanItemRecordSchema>
export type AgentPlanRecord = z.infer<typeof AgentPlanRecordSchema>
export type AgentPlanResponse = z.infer<typeof AgentPlanResponseSchema>
export type BlockedReference = z.infer<typeof BlockedReferenceSchema>
export type CompileAdjustment = z.infer<typeof CompileAdjustmentSchema>
export type CompileAdjustmentCode = z.infer<typeof CompileAdjustmentCodeSchema>
export type CompileIssue = z.infer<typeof CompileIssueSchema>
export type CompileReport = z.infer<typeof CompileReportSchema>
export type PlanEdge = z.infer<typeof PlanEdgeSchema>
export type PlanGraph = z.infer<typeof PlanGraphSchema>
export type PlanGroup = z.infer<typeof PlanGroupSchema>
export type PlanItem = z.infer<typeof PlanItemSchema>
export type PlanItemIdentity = z.infer<typeof PlanItemIdentitySchema>

/** Canonical durable key shared by server context and canvas projection. */
export const planItemIdentityKey = (identity: PlanItemIdentity): string =>
  identity.kind === 'shot'
    ? `shot:${identity.documentId}:${identity.shotId}`
    : `asset_variant:${identity.variantId}${identity.renderKey && !['identity_anchor', 'space_anchor', 'object_anchor'].includes(identity.renderKey) ? `:${identity.renderKey}` : ''}${identity.revision ? `:${identity.revision}` : ''}`
export type PlanItemStatus = z.infer<typeof PlanItemStatusSchema>
export type PlanMediaSlotItem = z.infer<typeof PlanMediaSlotItemSchema>
export type PlanMediaSlotSource = z.infer<typeof PlanMediaSlotSourceSchema>
export type PlanNode = z.infer<typeof PlanNodeSchema>
export type PlanNodeOutputKind = z.infer<typeof PlanNodeOutputKindSchema>
export type PlanNodeType = z.infer<typeof PlanNodeTypeSchema>
export type PlanPartSummary = z.infer<typeof PlanPartSummarySchema>
export type PlanPromptMention = z.infer<typeof PlanPromptMentionSchema>
export type ProductionPlanMode = z.infer<typeof ProductionPlanModeSchema>

/** Recovery reuses saved image drafts and only repairs their asset dependencies. */
export const canRecompileAssetPlanItem = (item: PlanItem): boolean => {
  const errors = item.report.issues.filter(issue => issue.severity === 'error')
  const bindings = item.nodes.flatMap(node => node.nodeType === 'image_generation' && node.assetBinding
    ? [`${node.assetBinding.storyAssetId}:${node.assetBinding.variantId}`] : [])
  return item.status === 'failed' && item.nodes.length > 0
    && item.nodes.every(node => node.nodeType === 'image_generation' && node.assetBinding && node.taskDraft)
    && new Set(bindings).size === 1 && errors.length > 0
    && errors.every(issue => ['scene_subject_reference_missing', 'variant_source_plan_missing', 'variant_source_image_missing'].includes(issue.code))
}

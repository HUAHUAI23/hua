import { z } from 'zod'

import { BillingModeSchema } from '../ai-credentials/credential.schemas'
import { LocalizedErrorDetailsSchema } from '../../schemas/api-error.schemas'
import { MediaSlotNameSchema } from '../media/slot.schemas'

export const IsoDateTimeSchema = z.string().datetime()

export const ResourceKindSchema = z.enum(['image', 'video', 'audio'])
export const ResourceRoleSchema = z.enum([
  'generated_image',
  'generated_video',
  'video_cover',
  'last_frame',
  'first_frame',
  'reference_image',
  'reference_audio',
  'reference_video',
])

export const TaskKindSchema = z.enum(['image_generation', 'video_generation'])
export const TaskModeSchema = z.enum(['sync', 'async'])
/**
 * `preparing` comes before `queued` for a task whose media must first be registered with its upstream
 * (真人素材备案); it never reaches a provider until every registration is ready.
 */
export const TaskStatusSchema = z.enum(['preparing', 'queued', 'running', 'succeeded', 'failed', 'cancelled'])

/** Not finished yet: waiting for media, waiting for a slot, or generating. */
export const isActiveTaskStatus = (status: TaskStatus | undefined): boolean =>
  status === 'preparing' || status === 'queued' || status === 'running'
export const BillingMetricSchema = z.enum(['token', 'image', 'duration_second'])

export const ResourceMetadataSchema = z.record(z.string(), z.unknown())

export const ResourceRefSchema = z.object({
  id: z.string().min(1).optional(),
  kind: ResourceKindSchema,
  url: z.string().min(1),
  role: ResourceRoleSchema.optional(),
  index: z.number().int().min(0).optional(),
  metadata: ResourceMetadataSchema.optional(),
})

export const MediaInputSourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('media_object'),
    mediaObjectId: z.string().min(1),
  }),
  z.object({
    type: z.literal('workflow_current_media'),
    workflowId: z.string().min(1),
    nodeId: z.string().min(1),
    taskId: z.string().min(1),
    outputResourceId: z.string().min(1).optional(),
    outputIndex: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('workflow_run_output'),
    workflowId: z.string().min(1),
    workflowRunId: z.string().min(1),
    nodeId: z.string().min(1),
    taskId: z.string().min(1).optional(),
    outputResourceId: z.string().min(1).optional(),
    outputIndex: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('external_url'),
  }),
])

export const MediaInputSchema = z.object({
  kind: ResourceKindSchema,
  url: z.string().min(1),
  role: ResourceRoleSchema,
  mediaObjectId: z.string().min(1).optional(),
  source: MediaInputSourceSchema.optional(),
  metadata: ResourceMetadataSchema.optional(),
})

export const NodeOutputResourceSchema = z.object({
  id: z.string().min(1),
  kind: ResourceKindSchema,
  role: ResourceRoleSchema,
  index: z.number().int().min(0),
  url: z.string().min(1),
  mediaObjectId: z.string().min(1).optional(),
  metadata: ResourceMetadataSchema.optional(),
})

export const TaskResourceSourceSchema = MediaInputSourceSchema

export const NodeExecutionOutputSchema = z.object({
  resources: z.array(NodeOutputResourceSchema),
  variables: z
    .object({
      imageUrls: z.array(z.string()).optional(),
      videoUrls: z.array(z.string()).optional(),
      videoCoverUrls: z.array(z.string()).optional(),
      audioUrls: z.array(z.string()).optional(),
      firstFrameUrls: z.array(z.string()).optional(),
      lastFrameUrls: z.array(z.string()).optional(),
      actualCost: z.number().nonnegative().optional(),
    })
    .default({}),
})

export const TaskMediaConfigSchema = z
  .object({
    inputImages: z.array(MediaInputSchema).default([]),
    firstFrame: MediaInputSchema.optional(),
    lastFrame: MediaInputSchema.optional(),
    referenceImages: z.array(MediaInputSchema).default([]),
    referenceAudios: z.array(MediaInputSchema).default([]),
    referenceVideos: z.array(MediaInputSchema).default([]),
  })
  .default({
    inputImages: [],
    referenceImages: [],
    referenceAudios: [],
    referenceVideos: [],
  })

export const TaskDraftConfigSchema = z.object({
  kind: TaskKindSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  prompt: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
})

// 提示词是否必需由模型 spec 按操作模式判断（如自动图层拆分允许空提示词）。
export const RunnableTaskDraftConfigSchema = TaskDraftConfigSchema

export const TaskConfigSchema = RunnableTaskDraftConfigSchema.extend({
  media: TaskMediaConfigSchema,
})

export const TaskUsageSchema = z.object({
  metric: BillingMetricSchema,
  amount: z.number().nonnegative(),
})

/**
 * Where a BYOK task's membership quota came from, so a failed or cancelled task returns it
 * to the same place: the window it was counted in, or the reward grant it drew on. The
 * window start is a database timestamp; an explicit offset is accepted as well as `Z`.
 */
export const TaskQuotaChargeSchema = z.discriminatedUnion('bucket', [
  z.object({ bucket: z.literal('window'), windowStartedAt: z.string().datetime({ offset: true }) }),
  z.object({ bucket: z.literal('grant'), grantId: z.string().min(1) }),
])

export const TaskCostSchema = z.object({
  billingMode: BillingModeSchema.optional(),
  estimatedCost: z.number().nonnegative(),
  actualCost: z.number().nonnegative().optional(),
  actualUsageAmount: z.number().nonnegative().optional(),
  billingHoldId: z.string().min(1).optional(),
  quota: TaskQuotaChargeSchema.optional(),
  usage: TaskUsageSchema,
})

export const TaskResourceSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  taskId: z.string().min(1),
  direction: z.enum(['input', 'output']),
  kind: ResourceKindSchema,
  url: z.string().min(1),
  role: ResourceRoleSchema.optional(),
  outputIndex: z.number().int().min(0).optional(),
  mediaObjectId: z.string().min(1).optional(),
  slot: MediaSlotNameSchema.optional(),
  slotItemId: z.string().min(1).optional(),
  slotOrder: z.number().int().nonnegative().optional(),
  source: TaskResourceSourceSchema.optional(),
  metadata: ResourceMetadataSchema.optional(),
})

export const TaskSchema = z.object({
  id: z.string().min(1),
  idempotencyKey: z.string().min(1).optional(),
  accountId: z.string().min(1),
  kind: TaskKindSchema,
  mode: TaskModeSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  status: TaskStatusSchema,
  config: TaskConfigSchema,
  externalTaskId: z.string().min(1).optional(),
  providerStatus: z.string().min(1).optional(),
  providerMetadata: ResourceMetadataSchema.optional(),
  cost: TaskCostSchema,
  output: NodeExecutionOutputSchema.optional(),
  error: LocalizedErrorDetailsSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  submittedAt: IsoDateTimeSchema.optional(),
  startedAt: IsoDateTimeSchema.optional(),
  lastPolledAt: IsoDateTimeSchema.optional(),
  nextRetryAt: IsoDateTimeSchema.optional(),
  expiresAt: IsoDateTimeSchema.optional(),
  completedAt: IsoDateTimeSchema.optional(),
  retryCount: z.number().int().nonnegative().optional(),
  /** While `preparing`: how many of the media to register are ready. Read-time only, never stored. */
  review: z.object({ total: z.number().int().nonnegative(), ready: z.number().int().nonnegative() }).optional(),
})

export const TaskParamsSchema = z.object({
  id: z.string().min(1),
})

export const TaskListQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  kind: TaskKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  status: TaskStatusSchema.optional(),
})

export const CreateTaskSchema = z.object({
  config: TaskConfigSchema,
})

const TaskEstimateMediaCountSchema = z.number().int().min(0).max(16)

export const TaskEstimateMediaCountsSchema = z.object({
  inputImages: TaskEstimateMediaCountSchema.default(0),
  firstFrame: z.number().int().min(0).max(1).default(0),
  lastFrame: z.number().int().min(0).max(1).default(0),
  referenceAudios: TaskEstimateMediaCountSchema.default(0),
  referenceImages: z.number().int().min(0).max(30).default(0),
  referenceVideos: TaskEstimateMediaCountSchema.default(0),
})

export const EstimateTaskCostSchema = z.object({
  draft: TaskDraftConfigSchema,
  mediaCounts: TaskEstimateMediaCountsSchema.default({
    inputImages: 0,
    firstFrame: 0,
    lastFrame: 0,
    referenceAudios: 0,
    referenceImages: 0,
    referenceVideos: 0,
  }),
})

export const TaskCostEstimateSchema = z.object({
  billingMode: BillingModeSchema,
  billingMetric: BillingMetricSchema,
  currency: z.string().min(1),
  estimatedCost: z.number().nonnegative(),
  model: z.string().min(1),
  pricingKey: z.string().min(1).optional(),
  provider: z.string().min(1),
  taskKind: TaskKindSchema,
  usageAmount: z.number().nonnegative(),
  unitPrice: z.number().nonnegative(),
})

export const TaskCostEstimateResponseSchema = z.object({
  item: TaskCostEstimateSchema,
})

export const TaskListResponseSchema = z.object({
  items: z.array(TaskSchema),
  nextCursor: z.string().min(1).optional(),
})

export const TaskResponseSchema = z.object({
  item: TaskSchema,
})

export const TaskResourceListResponseSchema = z.object({
  items: z.array(TaskResourceSchema),
})

export const CancelTaskResponseSchema = z.object({
  success: z.literal(true),
})

export type BillingMetric = z.infer<typeof BillingMetricSchema>
export type CancelTaskResponse = z.infer<typeof CancelTaskResponseSchema>
export type CreateTaskInput = z.infer<typeof CreateTaskSchema>
export type EstimateTaskCostInput = z.infer<typeof EstimateTaskCostSchema>
export type TaskCost = z.infer<typeof TaskCostSchema>
export type MediaInput = z.infer<typeof MediaInputSchema>
export type MediaInputSource = z.infer<typeof MediaInputSourceSchema>
export type NodeExecutionOutput = z.infer<typeof NodeExecutionOutputSchema>
export type NodeOutputResource = z.infer<typeof NodeOutputResourceSchema>
export type ResourceKind = z.infer<typeof ResourceKindSchema>
export type ResourceRef = z.infer<typeof ResourceRefSchema>
export type ResourceRole = z.infer<typeof ResourceRoleSchema>
export type Task = z.infer<typeof TaskSchema>
export type TaskConfig = z.infer<typeof TaskConfigSchema>
export type TaskCostEstimate = z.infer<typeof TaskCostEstimateSchema>
export type TaskCostEstimateResponse = z.infer<typeof TaskCostEstimateResponseSchema>
export type TaskDraftConfig = z.infer<typeof TaskDraftConfigSchema>
export type TaskEstimateMediaCounts = z.infer<typeof TaskEstimateMediaCountsSchema>
export type TaskMediaConfig = z.infer<typeof TaskMediaConfigSchema>
export type RunnableTaskDraftConfig = z.infer<typeof RunnableTaskDraftConfigSchema>
export type TaskKind = z.infer<typeof TaskKindSchema>
export type TaskListQuery = z.infer<typeof TaskListQuerySchema>
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>
export type TaskMode = z.infer<typeof TaskModeSchema>
export type TaskParams = z.infer<typeof TaskParamsSchema>
export type TaskResource = z.infer<typeof TaskResourceSchema>
export type TaskResourceSource = z.infer<typeof TaskResourceSourceSchema>
export type TaskResourceListResponse = z.infer<typeof TaskResourceListResponseSchema>
export type TaskResponse = z.infer<typeof TaskResponseSchema>
export type TaskStatus = z.infer<typeof TaskStatusSchema>
export type TaskUsage = z.infer<typeof TaskUsageSchema>

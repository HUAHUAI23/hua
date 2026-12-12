import { z } from 'zod'
import { AiUpstreamSchema } from '../../schemas/ai-upstreams'

import { BillingTransactionSchema } from '../billing/billing.schemas'
import { CredentialSourceSchema } from '../ai-credentials/credential.schemas'
import { LocalizedErrorDetailsSchema } from '../../schemas/api-error.schemas'
import {
  BillingMetricSchema,
  IsoDateTimeSchema,
  ResourceKindSchema,
  TaskKindSchema,
  TaskModeSchema,
  TaskResourceSchema,
  TaskSchema,
  TaskStatusSchema,
} from '../tasks/task.schemas'

/**
 * Who a platform task belongs to. The account is what pays for it and is
 * always present; the owning user is a left join, so a task whose owner row
 * was deleted still lists rather than disappearing from the operator's view.
 */
export const AdminTaskOwnerSchema = z.object({
  accountId: z.string().min(1),
  accountName: z.string().min(1).optional(),
  displayName: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  username: z.string().min(1).optional(),
})

/**
 * What a task produced, as a pointer rather than a payload: the row carries the
 * resource id and its kind so the console can render a thumbnail, and the bytes
 * are fetched from the admin task resource content route.
 */
export const AdminTaskPreviewSchema = z.object({
  kind: ResourceKindSchema,
  resourceId: z.string().min(1),
})

/**
 * One row of the platform task table. Deliberately not the whole `Task`: the
 * list must not carry every task's media config and provider payload, so it
 * projects the columns an operator scans and leaves the rest to the detail
 * request.
 */
export const AdminTaskListItemSchema = z.object({
  actualCost: z.number().nonnegative().optional(),
  completedAt: IsoDateTimeSchema.optional(),
  createdAt: IsoDateTimeSchema,
  /** `user` means the task ran on the account's own key and cost no credit. */
  credentialSource: CredentialSourceSchema,
  credentialUpstream: AiUpstreamSchema.optional(),
  /** Wall clock from start to completion; absent while a task is unfinished. */
  durationMs: z.number().int().nonnegative().optional(),
  error: LocalizedErrorDetailsSchema.optional(),
  estimatedCost: z.number().nonnegative(),
  externalTaskId: z.string().min(1).optional(),
  id: z.string().min(1),
  kind: TaskKindSchema,
  mode: TaskModeSchema,
  model: z.string().min(1),
  outputCount: z.number().int().nonnegative(),
  owner: AdminTaskOwnerSchema,
  /** The first output resource, when the task produced one. */
  preview: AdminTaskPreviewSchema.optional(),
  /** The submitted prompt, already truncated by the API for list use. */
  prompt: z.string(),
  provider: z.string().min(1),
  retryCount: z.number().int().nonnegative(),
  startedAt: IsoDateTimeSchema.optional(),
  status: TaskStatusSchema,
  updatedAt: IsoDateTimeSchema,
  usageAmount: z.number().nonnegative(),
  usageMetric: BillingMetricSchema,
})

export const AdminTaskSortSchema = z.enum([
  'created_desc',
  'created_asc',
  'cost_desc',
  'cost_asc',
  'duration_desc',
  'updated_desc',
])

/**
 * Every dimension the platform task console can narrow on. They combine — the
 * aggregation endpoint answers the same query, so the facet counts always
 * describe the rows currently on screen.
 */
export const AdminTaskListQuerySchema = z.object({
  accountId: z.string().min(1).optional(),
  costMax: z.coerce.number().nonnegative().optional(),
  costMin: z.coerce.number().nonnegative().optional(),
  createdFrom: IsoDateTimeSchema.optional(),
  createdTo: IsoDateTimeSchema.optional(),
  credentialSource: CredentialSourceSchema.optional(),
  kind: TaskKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  mode: TaskModeSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  /** Offset paging: the console needs a total and jumpable pages, not a stream. */
  offset: z.coerce.number().int().min(0).default(0),
  provider: z.string().trim().min(1).max(200).optional(),
  /** Matches task id, external task id, prompt, model and the owner's identity. */
  search: z.string().trim().min(1).max(200).optional(),
  sort: AdminTaskSortSchema.default('created_desc'),
  status: TaskStatusSchema.optional(),
  userId: z.string().min(1).optional(),
})

/** The aggregation query is the list query without paging or ordering. */
export const AdminTaskAggregateQuerySchema = AdminTaskListQuerySchema.omit({
  limit: true,
  offset: true,
  sort: true,
})

export const AdminTaskListResponseSchema = z.object({
  items: z.array(AdminTaskListItemSchema),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
})

/**
 * One bucket of a grouped count. `label` carries the human name when the key is
 * an id — an account bucket keys on the account id and labels with the owner's
 * email, so the operator reads a person and filters on the id.
 */
export const AdminTaskFacetBucketSchema = z.object({
  actualCost: z.number().nonnegative(),
  key: z.string().min(1),
  label: z.string().min(1).optional(),
  taskCount: z.number().int().nonnegative(),
})

export const AdminTaskTotalsSchema = z.object({
  accountCount: z.number().int().nonnegative(),
  actualCost: z.number().nonnegative(),
  /** Mean duration of the finished tasks in the result; absent when none are. */
  averageDurationMs: z.number().nonnegative().optional(),
  estimatedCost: z.number().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  succeededCount: z.number().int().nonnegative(),
  taskCount: z.number().int().nonnegative(),
})

export const AdminTaskAggregateSchema = z.object({
  byAccount: z.array(AdminTaskFacetBucketSchema),
  byKind: z.array(AdminTaskFacetBucketSchema),
  byModel: z.array(AdminTaskFacetBucketSchema),
  byProvider: z.array(AdminTaskFacetBucketSchema),
  byStatus: z.array(AdminTaskFacetBucketSchema),
  totals: AdminTaskTotalsSchema,
})

export const AdminTaskAggregateResponseSchema = z.object({
  item: AdminTaskAggregateSchema,
})

export const AdminTaskDetailSchema = z.object({
  owner: AdminTaskOwnerSchema,
  resources: z.array(TaskResourceSchema),
  task: TaskSchema,
  /** The ledger entries this task produced: hold, capture and refund. */
  transactions: z.array(BillingTransactionSchema),
})

export const AdminTaskDetailResponseSchema = z.object({
  item: AdminTaskDetailSchema,
})

export const AdminTaskParamsSchema = z.object({
  taskId: z.string().min(1),
})

export const AdminTaskResourceParamsSchema = z.object({
  resourceId: z.string().min(1),
  taskId: z.string().min(1),
})

export type AdminTaskAggregate = z.infer<typeof AdminTaskAggregateSchema>
export type AdminTaskAggregateQuery = z.infer<typeof AdminTaskAggregateQuerySchema>
export type AdminTaskAggregateResponse = z.infer<typeof AdminTaskAggregateResponseSchema>
export type AdminTaskDetail = z.infer<typeof AdminTaskDetailSchema>
export type AdminTaskDetailResponse = z.infer<typeof AdminTaskDetailResponseSchema>
export type AdminTaskFacetBucket = z.infer<typeof AdminTaskFacetBucketSchema>
export type AdminTaskListItem = z.infer<typeof AdminTaskListItemSchema>
export type AdminTaskListQuery = z.infer<typeof AdminTaskListQuerySchema>
export type AdminTaskListResponse = z.infer<typeof AdminTaskListResponseSchema>
export type AdminTaskOwner = z.infer<typeof AdminTaskOwnerSchema>
export type AdminTaskParams = z.infer<typeof AdminTaskParamsSchema>
export type AdminTaskPreview = z.infer<typeof AdminTaskPreviewSchema>
export type AdminTaskResourceParams = z.infer<typeof AdminTaskResourceParamsSchema>
export type AdminTaskSort = z.infer<typeof AdminTaskSortSchema>
export type AdminTaskTotals = z.infer<typeof AdminTaskTotalsSchema>

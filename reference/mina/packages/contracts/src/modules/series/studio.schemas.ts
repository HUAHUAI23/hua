import { z } from 'zod'
import { ScriptBatchStatusSchema } from './script-batch.schemas'
import { MAX_SCRIPT_BATCH_CHARS } from './script-source'

const id = z.string().min(1)
const date = z.string().datetime()
const errorParams = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
export const StudioStageSchema = z.enum(['script', 'style', 'episodes'])
export const StudioRunSchema = z.object({
  id, messageId: id, threadId: id,
  kind: z.enum(['normalize', 'breakdown', 'edit']),
  status: z.enum(['queued', 'running', 'retry_wait', 'succeeded', 'failed', 'cancelled']),
  attempt: z.number().int().nonnegative(),
  startedAt: date.optional(), deadlineAt: date.optional(), lastHeartbeatAt: date,
  errorCode: z.string().optional(), errorMessage: z.string().optional(), errorParams,
})
export const StudioBatchOverviewSchema = z.object({
  id, batchIndex: z.number().int(), label: z.string(), status: ScriptBatchStatusSchema,
  contentVersion: z.number().int(), analysisVersion: z.number().int().optional(),
  analysisCurrent: z.boolean(), startEpisodeNumber: z.number().int(), endEpisodeNumber: z.number().int().optional(),
  episodeCount: z.number().int().nonnegative(), createdEpisodeCount: z.number().int().nonnegative(),
  conflictingBatchIds: z.array(id), canBreakdown: z.boolean(), run: StudioRunSchema.optional(),
})
export const StudioOperationItemSchema = z.object({
  index: z.number().int().nonnegative(), label: z.string(), batchId: id.optional(), runId: id.optional(),
  phase: z.enum(['normalize', 'breakdown']).optional(),
  contentVersion: z.number().int().positive().optional(),
  messageId: id.optional(), state: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  attempt: z.number().int().nonnegative().default(0), errorCode: z.string().optional(), errorMessage: z.string().optional(), errorParams,
})
export const StudioOperationSchema = z.object({
  id, projectId: id, threadId: id, kind: z.enum(['import', 'normalize', 'breakdown']),
  state: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'cancelled']),
  items: z.array(StudioOperationItemSchema), createdAt: date, updatedAt: date,
})
const operationBase = { clientOperationId: id.max(100), threadId: id }
const plan = z.object({ instructions: z.string().max(8000).optional(), revisionInstruction: z.string().trim().min(1).max(8000).optional(), episodeSeconds: z.number().int().positive().max(36_000).optional(), episodeCount: z.number().int().positive().max(1000).optional() })
export const CreateStudioOperationSchema = z.discriminatedUnion('kind', [
  z.object({ ...operationBase, kind: z.literal('import'), autoBreakdown: z.boolean().optional(), reviewRequired: z.boolean().optional(), segments: z.array(z.string().min(1).max(MAX_SCRIPT_BATCH_CHARS)).min(1).max(200), labels: z.array(z.string().min(1).max(200)).max(200), plan }),
  z.object({ ...operationBase, kind: z.literal('normalize'), autoBreakdown: z.boolean().optional(), reviewRequired: z.boolean().optional(), batchIds: z.array(id).min(1).max(200), plan }),
  z.object({ ...operationBase, kind: z.literal('breakdown'), batchIds: z.array(id).min(1).max(200) }),
]).refine(input => input.kind !== 'import' || input.segments.reduce((total, value) => total + value.length, 0) <= 2_000_000, 'Import is limited to 2 million characters.')
export const UpdateStudioOperationSchema = z.object({ action: z.enum(['pause', 'resume', 'retry', 'cancel']) })
export const StudioOverviewSchema = z.object({
  projectId: id, batches: z.array(StudioBatchOverviewSchema), episodeCount: z.number().int().nonnegative(),
  hasUsableScript: z.boolean(), styleBound: z.boolean(), canBindStyle: z.boolean(), canProduce: z.boolean(),
  operations: z.array(StudioOperationSchema),
})
export const StudioNumberingRepairSchema = z.object({
  projectId: id, fingerprint: z.string(), canApply: z.boolean(), blockers: z.array(z.string()),
  batches: z.array(z.object({ batchId: id, label: z.string(), batchIndex: z.number(),
    beforeStart: z.number(), beforeEnd: z.number().optional(), afterStart: z.number(), afterEnd: z.number(),
    contentVersion: z.number(), createdEpisodeCount: z.number(), changesExistingEpisodes: z.boolean() })),
})
export const StudioSplitConfirmationPreviewSchema = StudioNumberingRepairSchema.extend({ batchId: id, version: z.number().int().positive(), episodeCount: z.number().int().positive() })
export const ConfirmStudioSplitSchema = z.object({ expectedVersion: z.number().int().positive(), fingerprint: z.string().min(1) })
export type StudioSplitConfirmationPreview = z.infer<typeof StudioSplitConfirmationPreviewSchema>
export const ApplyStudioNumberingRepairSchema = z.object({ fingerprint: z.string().min(1), acknowledgeExistingEpisodeRenumbering: z.boolean() })
export type StudioRun = z.infer<typeof StudioRunSchema>
export type StudioBatchOverview = z.infer<typeof StudioBatchOverviewSchema>
export type StudioOverview = z.infer<typeof StudioOverviewSchema>
export type StudioOperation = z.infer<typeof StudioOperationSchema>
export type StudioOperationItem = z.infer<typeof StudioOperationItemSchema>
export type CreateStudioOperation = z.infer<typeof CreateStudioOperationSchema>
export type StudioNumberingRepair = z.infer<typeof StudioNumberingRepairSchema>

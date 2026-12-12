import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeModelPurposeSchema } from './release.schemas'
import { knowledgePageSchema } from './content-admin.schemas'

export const KnowledgeCallStateSchema = z.enum(['pending', 'succeeded', 'failed', 'unknown', 'canceled'])
export const KnowledgeUsageListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().max(100).default(25),
  purpose: KnowledgeModelPurposeSchema.optional(), state: KnowledgeCallStateSchema.optional(), jobId: KnowledgeIdSchema.optional(),
})
export const KnowledgeCostReconciliationSchema = z.object({
  costUsd: z.number().finite().nonnegative(), reference: z.string(), reason: z.string(), operatorId: z.string(), recordedAt: z.iso.datetime(),
})
export const KnowledgeUsageCallSchema = z.object({
  id: KnowledgeIdSchema, jobId: KnowledgeIdSchema.nullable(), purpose: KnowledgeModelPurposeSchema, profileVersionId: KnowledgeIdSchema.nullable(),
  state: KnowledgeCallStateSchema, inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().finite().nonnegative().nullable(), usageSource: z.enum(['provider', 'estimate', 'unknown']), reservedUsd: z.number().finite().nonnegative(),
  providerRequestId: z.string().nullable(), startedAt: z.iso.datetime(), dispatchedAt: z.iso.datetime().nullable(), finishedAt: z.iso.datetime().nullable(), errorCode: z.string().nullable(),
  reconciliation: KnowledgeCostReconciliationSchema.nullable(), receiptFingerprint: KnowledgeHashSchema,
})
export const KnowledgeUsageListSchema = knowledgePageSchema(KnowledgeUsageCallSchema)
export const KnowledgeUsageSummarySchema = z.object({
  dailyBudgetUsd: z.number().positive(), jobBudgetUsd: z.number().positive(),
  currentDailyBudgetUsageUsd: z.number().nonnegative(), recordedCostTodayUsd: z.number().nonnegative(),
  unresolvedReservedUsd: z.number().nonnegative(), unknownReceiptCount: z.number().int().nonnegative(), callsToday: z.number().int().nonnegative(),
})
export const KnowledgeReconcileCostSchema = z.strictObject({
  expectedFingerprint: KnowledgeHashSchema, costUsd: z.number().finite().min(0).max(1_000_000),
  reference: z.string().trim().min(1).max(500), reason: z.string().trim().min(1).max(2000),
})
export type KnowledgeUsageListQuery = z.infer<typeof KnowledgeUsageListQuerySchema>
export type KnowledgeUsageCall = z.infer<typeof KnowledgeUsageCallSchema>
export type KnowledgeUsageSummary = z.infer<typeof KnowledgeUsageSummarySchema>
export type KnowledgeReconcileCost = z.infer<typeof KnowledgeReconcileCostSchema>

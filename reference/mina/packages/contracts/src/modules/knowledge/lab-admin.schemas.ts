import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeEvaluationCaseContentSchema, KnowledgeNeedPlanSchema, KnowledgeTaskFactsSchema } from './evaluation.schemas'
export const KnowledgeLabRequestSchema = z.strictObject({ releaseId: KnowledgeIdSchema, buildId: KnowledgeIdSchema, facts: KnowledgeTaskFactsSchema, availableTokens: z.number().int().min(0).max(16000).default(3000) })
export const KnowledgeLabResultSchema = z.object({
  id: KnowledgeIdSchema, releaseId: KnowledgeIdSchema, buildId: KnowledgeIdSchema, state: z.string(), plan: KnowledgeNeedPlanSchema,
  scenePlans: z.array(KnowledgeNeedPlanSchema).default([]),
  snapshot: z.object({ id: KnowledgeIdSchema.nullable(), text: z.string(), hash: KnowledgeHashSchema, tokenCount: z.number().int().nonnegative(), degradedReason: z.string().nullable() }),
  items: z.array(z.object({ entityId: KnowledgeIdSchema, entityVersionId: KnowledgeIdSchema, title: z.string(), projectionId: KnowledgeIdSchema, outcome: z.string(), reasonCode: z.string(), score: z.unknown(), scope: z.unknown() })),
  timings: z.record(z.string(), z.number()),
})
export const KnowledgeSaveEvaluationCaseSchema = z.strictObject({ content: KnowledgeEvaluationCaseContentSchema, expectedRevision: z.number().int().positive().optional() })
export const KnowledgeEvaluationCaseSchema = z.object({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, version: z.number().int().positive(), revision: z.number().int().positive(), contentHash: KnowledgeHashSchema, content: KnowledgeEvaluationCaseContentSchema })
export const KnowledgeEvaluateRequestSchema = z.strictObject({ releaseId: KnowledgeIdSchema, buildId: KnowledgeIdSchema, caseVersionIds: z.array(KnowledgeIdSchema).min(1).max(1000), availableTokens: z.number().int().min(0).max(16000).default(3000) })
export const KnowledgeEvaluationRunSchema = z.object({ id: KnowledgeIdSchema, releaseId: KnowledgeIdSchema, buildId: KnowledgeIdSchema, suiteHash: KnowledgeHashSchema, state: z.string(), kind: z.string(), summary: z.unknown(), createdAt: z.string(), jobId: KnowledgeIdSchema.nullable() })
export type KnowledgeLabRequest = z.infer<typeof KnowledgeLabRequestSchema>
export type KnowledgeLabResult = z.infer<typeof KnowledgeLabResultSchema>
export type KnowledgeEvaluationCase = z.infer<typeof KnowledgeEvaluationCaseSchema>
export type KnowledgeSaveEvaluationCase = z.infer<typeof KnowledgeSaveEvaluationCaseSchema>
export type KnowledgeEvaluateRequest = z.infer<typeof KnowledgeEvaluateRequestSchema>
export type KnowledgeEvaluationRun = z.infer<typeof KnowledgeEvaluationRunSchema>

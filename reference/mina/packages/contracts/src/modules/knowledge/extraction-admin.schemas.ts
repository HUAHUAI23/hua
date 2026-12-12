import { z } from 'zod'
import { KnowledgeConditionSchema, KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeEntityKindSchema, KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeExtractionCatalogSchema, KnowledgeExtractionConceptSelectionSchema } from './extraction-catalog.schemas'
import { knowledgePageSchema } from './content-admin.schemas'
import { KnowledgeCandidateDecisionSchema, KnowledgeCandidatePayloadSchema, KnowledgeExtractionResponseSchema, KnowledgeImportCandidateSchema } from './import-candidates.schemas'
import { KnowledgeJobStateSchema } from './release.schemas'

export const KnowledgeExtractionSelectionSchema = z.strictObject({
  documentVersionId: KnowledgeIdSchema, profileVersionId: KnowledgeIdSchema,
  concepts: KnowledgeExtractionConceptSelectionSchema.optional(),
})
export const KnowledgeStartExtractionSchema = KnowledgeExtractionSelectionSchema.extend({
  expectedLatestBatch: z.number().int().nonnegative(),
  catalogHash: KnowledgeHashSchema.optional(),
}).refine(value => !value.concepts?.length || Boolean(value.catalogHash), { path: ['catalogHash'], message: 'Preview the selected concept catalog before starting extraction.' })
export const KnowledgeExtractionPreviewQuerySchema = KnowledgeExtractionSelectionSchema.extend({
  concepts: z.preprocess(value => { if (typeof value !== 'string') return value; try { return JSON.parse(value) } catch { return value } }, KnowledgeExtractionConceptSelectionSchema.optional()),
})
export const KnowledgeExtractionPreviewSchema = z.object({
  request: KnowledgeStartExtractionSchema, windowCount: z.number().int().positive(), maxCostUsd: z.number().nonnegative(),
  model: z.string(), maxInputTokens: z.number().int().positive(), maxOutputTokens: z.number().int().positive(),
  catalog: KnowledgeExtractionCatalogSchema, maxPlannedInputTokens: z.number().int().positive(),
})
export type KnowledgeExtractionPreview = z.infer<typeof KnowledgeExtractionPreviewSchema>
export const KnowledgeImportStateSchema = z.enum(['extracting', 'reviewing', 'completed', 'failed', 'canceled'])
export const KnowledgeImportListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().max(100).default(25), documentVersionId: KnowledgeIdSchema.optional(),
})
export const KnowledgeCandidateListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().max(100).default(25),
  q: z.string().trim().max(200).default(''),
  kind: z.enum(['entity', 'relation']).optional(), decision: KnowledgeCandidateDecisionSchema.optional(),
  sourceSpanId: KnowledgeIdSchema.optional(),
})
export const KnowledgeImportSummarySchema = z.object({
  id: KnowledgeIdSchema, documentId: KnowledgeIdSchema, documentVersionId: KnowledgeIdSchema, title: z.string(),
  profileVersionId: KnowledgeIdSchema, jobId: KnowledgeIdSchema, jobState: KnowledgeJobStateSchema,
  state: KnowledgeImportStateSchema, batch: z.number().int().positive(), createdAt: z.iso.datetime(),
  candidateCount: z.number().int().nonnegative(), acceptedCount: z.number().int().nonnegative(), rejectedCount: z.number().int().nonnegative(),
})
export const KnowledgeExtractionWindowReportSchema = z.object({
  key: z.string(), candidateCount: z.number().int().nonnegative(),
  missingSections: KnowledgeExtractionResponseSchema.shape.missingSections,
  observations: KnowledgeExtractionResponseSchema.shape.observations,
  invalidObservationSpanIds: z.array(KnowledgeIdSchema),
})
export const KnowledgeImportDetailSchema = KnowledgeImportSummarySchema.extend({ reports: z.array(KnowledgeExtractionWindowReportSchema), catalog: KnowledgeExtractionCatalogSchema.default([]), extractorVersion: z.string() })
export const KnowledgeImportListSchema = knowledgePageSchema(KnowledgeImportSummarySchema)
export const KnowledgeCandidateListSchema = knowledgePageSchema(KnowledgeImportCandidateSchema)
export const KnowledgeEditCandidateSchema = z.strictObject({ expectedRevision: z.number().int().positive(), proposal: KnowledgeCandidatePayloadSchema, primaryBaseId: KnowledgeIdSchema.nullable().optional() })
export const KnowledgeDecideCandidateSchema = z.strictObject({ expectedRevision: z.number().int().positive(), decision: z.enum(['pending', 'rejected', 'changes_requested']), reason: z.string().trim().min(1).max(2000) })
export const KnowledgeAcceptCandidateSchema = z.strictObject({ expectedRevision: z.number().int().positive(), expectedGraphRevision: z.number().int().nonnegative().nullable().default(null) })
export type KnowledgeStartExtraction = z.infer<typeof KnowledgeStartExtractionSchema>
export type KnowledgeImportListQuery = z.infer<typeof KnowledgeImportListQuerySchema>
export type KnowledgeCandidateListQuery = z.infer<typeof KnowledgeCandidateListQuerySchema>
export type KnowledgeImportSummary = z.infer<typeof KnowledgeImportSummarySchema>
export type KnowledgeImportDetail = z.infer<typeof KnowledgeImportDetailSchema>
export type KnowledgeExtractionWindowReport = z.infer<typeof KnowledgeExtractionWindowReportSchema>

export const KnowledgeClassifyCandidateSchema = z.strictObject({
  operationKey: z.uuid(), expectedRevision: z.number().int().positive(),
  concept: z.strictObject({ entityId: KnowledgeIdSchema, versionId: KnowledgeIdSchema, expectedRevision: z.number().int().positive() }),
  condition: KnowledgeConditionSchema.nullable().default(null), reason: z.string().trim().min(1).max(2000),
})
export const KnowledgeClassifyCandidateResultSchema = z.object({ candidate: KnowledgeImportCandidateSchema, relationCandidateId: KnowledgeIdSchema, referenceCandidateId: KnowledgeIdSchema })
export type KnowledgeClassifyCandidate = z.infer<typeof KnowledgeClassifyCandidateSchema>
export type KnowledgeClassifyCandidateResult = z.infer<typeof KnowledgeClassifyCandidateResultSchema>
export const KnowledgeBatchCandidatesSchema = z.strictObject({
  items: z.array(z.strictObject({ id: KnowledgeIdSchema, expectedRevision: z.number().int().positive() })).min(1).max(100),
  change: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('edit'), primaryBaseId: KnowledgeIdSchema.optional(), entityKind: KnowledgeEntityKindSchema.optional(), stages: z.array(KnowledgeStageSchema).min(1).max(3).optional(), modelIds: z.array(KnowledgeIdSchema).max(100).optional() }).refine(value => value.primaryBaseId !== undefined || value.entityKind !== undefined || value.stages !== undefined || value.modelIds !== undefined, { message: 'Select at least one field to change.' }),
    z.strictObject({ kind: z.literal('decision'), decision: KnowledgeDecideCandidateSchema.shape.decision, reason: KnowledgeDecideCandidateSchema.shape.reason }),
    z.strictObject({ kind: z.literal('accept_entities') }),
    KnowledgeClassifyCandidateSchema.omit({ expectedRevision: true }).extend({ kind: z.literal('classify') }),
  ]),
}).refine(value => new Set(value.items.map(item => item.id)).size === value.items.length, { path: ['items'], message: 'Select each candidate only once.' })
export const KnowledgeBatchCandidateResultsSchema = z.object({ results: z.array(z.object({ candidateId: KnowledgeIdSchema, expectedRevision: z.number().int().positive(), ok: z.boolean(), revision: z.number().int().positive().optional(), issueCount: z.number().int().nonnegative().optional(), relationCandidateId: KnowledgeIdSchema.optional(), referenceCandidateId: KnowledgeIdSchema.optional(), code: z.string().optional(), message: z.string().optional() })) })
export type KnowledgeBatchCandidates = z.infer<typeof KnowledgeBatchCandidatesSchema>
export type KnowledgeBatchCandidateResults = z.infer<typeof KnowledgeBatchCandidateResultsSchema>

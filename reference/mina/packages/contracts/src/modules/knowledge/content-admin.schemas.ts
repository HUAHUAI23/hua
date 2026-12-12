import { z } from 'zod'
import { KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeBaseContentSchema, KnowledgeEntityContentSchema, KnowledgeEntityKindSchema, KnowledgeHashSchema, KnowledgeIdSchema, KnowledgeReviewDecisionSchema, KnowledgeReviewStateSchema, KnowledgeSourceMetadataSchema, KnowledgeSourceSpanSchema } from './entity.schemas'

const date = z.iso.datetime()
const versionSummary = z.object({ id: KnowledgeIdSchema, version: z.number().int().positive(), title: z.string(), contentHash: KnowledgeHashSchema, createdAt: date, reviewState: KnowledgeReviewStateSchema })
export const KnowledgeReviewEventSchema = z.object({ id: KnowledgeIdSchema, decision: KnowledgeReviewDecisionSchema, reviewerId: KnowledgeIdSchema, reason: z.string(), createdAt: date })
export const KnowledgeBaseSchema = z.object({
  id: KnowledgeIdSchema, key: z.string(), headVersionId: KnowledgeIdSchema, revision: z.number().int().positive(),
  version: z.number().int().positive(), content: KnowledgeBaseContentSchema, contentHash: KnowledgeHashSchema,
  archivedAt: date.nullable(), createdAt: date, updatedAt: date, entityCount: z.number().int().nonnegative(), pendingCount: z.number().int().nonnegative(),
})
export const KnowledgeBaseDetailSchema = KnowledgeBaseSchema.extend({ versions: z.array(z.object({ id: KnowledgeIdSchema, version: z.number().int().positive(), content: KnowledgeBaseContentSchema, contentHash: KnowledgeHashSchema, createdAt: date })) })
export const KnowledgeEntitySummarySchema = z.object({
  id: KnowledgeIdSchema, primaryBaseId: KnowledgeIdSchema, baseName: z.string(), kind: KnowledgeEntityKindSchema,
  mergedIntoId: KnowledgeIdSchema.nullable().default(null), headVersionId: KnowledgeIdSchema, revision: z.number().int().positive(), title: z.string(), summary: z.string(),
  stages: z.array(KnowledgeStageSchema), reviewState: KnowledgeReviewStateSchema, activeVersionId: KnowledgeIdSchema.nullable(),
  archivedAt: date.nullable(), createdAt: date, updatedAt: date, relationCount: z.number().int().nonnegative(), sourceCount: z.number().int().nonnegative(),
})
export const KnowledgeEntityVersionSchema = z.object({
  id: KnowledgeIdSchema, entityId: KnowledgeIdSchema, version: z.number().int().positive(), content: KnowledgeEntityContentSchema,
  contentHash: KnowledgeHashSchema, createdAt: date, reviewState: KnowledgeReviewStateSchema, reviews: z.array(KnowledgeReviewEventSchema),
  sources: z.array(KnowledgeSourceSpanSchema.extend({ documentId: KnowledgeIdSchema, documentTitle: z.string(), sourceMetadata: KnowledgeSourceMetadataSchema })),
})
export const KnowledgeEntityDetailSchema = KnowledgeEntitySummarySchema.extend({ version: KnowledgeEntityVersionSchema, versions: z.array(versionSummary), mergeHistory: z.array(z.object({ id: KnowledgeIdSchema, reason: z.string(), createdAt: date, createdBy: KnowledgeIdSchema, targetId: KnowledgeIdSchema, targetVersionId: KnowledgeIdSchema, title: z.string(), sources: z.array(z.object({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, title: z.string() })) })).default([]) })
export const KnowledgeImpactSchema = z.object({
  entityIds: z.array(KnowledgeIdSchema), incomingRelationIds: z.array(KnowledgeIdSchema), outgoingRelationIds: z.array(KnowledgeIdSchema),
  dependentEntityIds: z.array(KnowledgeIdSchema), releaseIds: z.array(KnowledgeIdSchema), activeReleaseId: KnowledgeIdSchema.nullable(),
  evaluationCaseIds: z.array(KnowledgeIdSchema), sourceDocumentIds: z.array(KnowledgeIdSchema), fingerprint: KnowledgeHashSchema,
})
export const ConfirmKnowledgeArchiveSchema = z.strictObject({ expectedRevision: z.number().int().positive(), reason: z.string().trim().min(1).max(2000), impactHash: KnowledgeHashSchema })
export const KnowledgeDocumentSchema = z.object({ id: KnowledgeIdSchema, baseId: KnowledgeIdSchema, title: z.string(), headVersionId: KnowledgeIdSchema, revision: z.number().int().positive(), archivedAt: date.nullable(), createdAt: date })
export const KnowledgeDocumentVersionSchema = z.object({
  id: KnowledgeIdSchema, documentId: KnowledgeIdSchema, version: z.number().int().positive(), title: z.string(), text: z.string(),
  originalHash: KnowledgeHashSchema, textHash: KnowledgeHashSchema, parserVersion: z.string(), sourceMetadata: KnowledgeSourceMetadataSchema,
  createdAt: date, spans: z.array(KnowledgeSourceSpanSchema),
})
export const KnowledgeDocumentDetailSchema = KnowledgeDocumentSchema.extend({ versions: z.array(KnowledgeDocumentVersionSchema.omit({ text: true, spans: true })) })
export const CreateKnowledgeDocumentSchema = z.strictObject({
  baseId: KnowledgeIdSchema, title: z.string().trim().min(1).max(240), text: z.string().min(1).max(120000).refine(text => text.trim().length > 0, 'Source text must contain non-whitespace content.'), sourceMetadata: KnowledgeSourceMetadataSchema,
})
export const CreateKnowledgeDocumentVersionSchema = CreateKnowledgeDocumentSchema.omit({ baseId: true }).extend({ expectedRevision: z.number().int().positive() })
export const KnowledgeOverviewSchema = z.object({
  baseCount: z.number().int().nonnegative(), entityCount: z.number().int().nonnegative(), pendingCount: z.number().int().nonnegative(), failedJobCount: z.number().int().nonnegative(),
  activeRelease: z.object({ id: KnowledgeIdSchema, sequence: z.number().int().positive() }).nullable(), runtimeEnabled: z.boolean(),
})
export const KnowledgeSubmitReviewSchema = z.strictObject({ versionId: KnowledgeIdSchema, reason: z.string().trim().min(1).max(4000) })
export const knowledgePageSchema = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), page: z.number().int().positive(), pageSize: z.number().int().positive(), total: z.number().int().nonnegative() })
export const KnowledgeBaseListSchema = knowledgePageSchema(KnowledgeBaseSchema)
export const KnowledgeEntityListSchema = knowledgePageSchema(KnowledgeEntitySummarySchema)
export const KnowledgeDocumentListSchema = knowledgePageSchema(KnowledgeDocumentSchema)
export type KnowledgeBase = z.infer<typeof KnowledgeBaseSchema>
export type KnowledgeBaseDetail = z.infer<typeof KnowledgeBaseDetailSchema>
export type KnowledgeEntitySummary = z.infer<typeof KnowledgeEntitySummarySchema>
export type KnowledgeEntityVersion = z.infer<typeof KnowledgeEntityVersionSchema>
export type KnowledgeEntityDetail = z.infer<typeof KnowledgeEntityDetailSchema>
export type KnowledgeImpact = z.infer<typeof KnowledgeImpactSchema>
export type KnowledgeDocument = z.infer<typeof KnowledgeDocumentSchema>
export type KnowledgeDocumentDetail = z.infer<typeof KnowledgeDocumentDetailSchema>
export type KnowledgeDocumentVersion = z.infer<typeof KnowledgeDocumentVersionSchema>
export type KnowledgeOverview = z.infer<typeof KnowledgeOverviewSchema>

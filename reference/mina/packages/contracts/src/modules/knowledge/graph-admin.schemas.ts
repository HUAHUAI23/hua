import { z } from 'zod'
import { KnowledgeListQuerySchema } from './admin.schemas'
import { KnowledgeConditionSchema, KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeEntityKindSchema, KnowledgeHashSchema, KnowledgeIdSchema, KnowledgeReviewStateSchema } from './entity.schemas'
import { KnowledgeReviewEventSchema } from './content-admin.schemas'
import { KnowledgeSourceSpanSchema } from './entity.schemas'
import { CreateKnowledgeRelationSchema, CreateKnowledgeRelationVersionSchema, KnowledgeGraphViewContentSchema, KnowledgeRelationContentSchema, KnowledgeRelationTypeSchema } from './relation.schemas'

export const KnowledgeRelationListQuerySchema = KnowledgeListQuerySchema.extend({
  entity: KnowledgeIdSchema.optional(), type: KnowledgeRelationTypeSchema.optional(), reviewState: KnowledgeReviewStateSchema.optional(),
  stale: z.enum(['all', 'current', 'stale']).default('all'),
})
export const KnowledgeGraphNodeSchema = z.object({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, title: z.string(), kind: KnowledgeEntityKindSchema, primaryBaseId: KnowledgeIdSchema, baseName: z.string(), stages: z.array(KnowledgeStageSchema), archived: z.boolean() })
export const KnowledgeRelationVersionSchema = z.object({ id: KnowledgeIdSchema, relationId: KnowledgeIdSchema, version: z.number().int().positive(), content: KnowledgeRelationContentSchema, contentHash: KnowledgeHashSchema, createdAt: z.iso.datetime(), reviewState: KnowledgeReviewStateSchema, reviews: z.array(KnowledgeReviewEventSchema), evidence: z.array(KnowledgeSourceSpanSchema.safeExtend({ documentId: KnowledgeIdSchema, documentTitle: z.string() })) })
export const KnowledgeRelationSummarySchema = z.object({
  id: KnowledgeIdSchema, type: KnowledgeRelationTypeSchema, fromEntityId: KnowledgeIdSchema, toEntityId: KnowledgeIdSchema,
  fromTitle: z.string(), toTitle: z.string(), headVersionId: KnowledgeIdSchema, revision: z.number().int().positive(),
  version: KnowledgeRelationVersionSchema.omit({ reviews: true, evidence: true }), endpointStale: z.boolean(), archivedAt: z.iso.datetime().nullable(), createdAt: z.iso.datetime(),
})
export const KnowledgeRelationDetailSchema = KnowledgeRelationSummarySchema.extend({ version: KnowledgeRelationVersionSchema, versions: z.array(z.object({ id: KnowledgeIdSchema, version: z.number().int().positive(), contentHash: KnowledgeHashSchema, createdAt: z.iso.datetime() })), releaseIds: z.array(KnowledgeIdSchema), graphRevision: z.number().int().nonnegative() })
export const KnowledgeGraphIssueSchema = z.object({ code: z.enum(['endpoint_missing', 'endpoint_stale', 'endpoint_kind', 'self_loop', 'duplicate', 'cycle', 'evidence_missing']), relationId: z.string(), path: z.array(z.string()).optional() })
export const KnowledgeGraphEdgeSchema = KnowledgeRelationSummarySchema.omit({ version: true }).extend({ versionId: KnowledgeIdSchema, reviewState: KnowledgeReviewStateSchema, condition: KnowledgeConditionSchema.nullable() })
export const KnowledgeGraphResultSchema = z.object({ graphRevision: z.number().int().nonnegative(), nodes: z.array(KnowledgeGraphNodeSchema), edges: z.array(KnowledgeGraphEdgeSchema), hiddenNeighbors: z.record(z.string(), z.number().int().nonnegative()), truncatedNodes: z.number().int().nonnegative(), truncatedEdges: z.number().int().nonnegative() })
export const KnowledgeRelationValidationSchema = z.object({ valid: z.boolean(), graphRevision: z.number().int().nonnegative(), issues: z.array(KnowledgeGraphIssueSchema) })
export const KnowledgeRelationArchiveSchema = z.strictObject({ expectedRevision: z.number().int().positive(), expectedGraphRevision: z.number().int().nonnegative(), impactHash: KnowledgeHashSchema, reason: z.string().trim().min(1).max(2000) })
export const KnowledgeRelationImpactSchema = z.object({ releaseIds: z.array(KnowledgeIdSchema), fromEntityId: KnowledgeIdSchema, toEntityId: KnowledgeIdSchema, fingerprint: KnowledgeHashSchema })
export const KnowledgeGraphViewSchema = KnowledgeGraphViewContentSchema.extend({ id: KnowledgeIdSchema, revision: z.number().int().positive() })
export const UpdateKnowledgeGraphViewSchema = KnowledgeGraphViewContentSchema.extend({ expectedRevision: z.number().int().positive() })
export const KnowledgeValidateRelationSchema = CreateKnowledgeRelationSchema.extend({ relationId: KnowledgeIdSchema.optional() })
export const KnowledgeRebaseRelationSchema = z.strictObject({ relationId: KnowledgeIdSchema })
export const KnowledgeRebasePreviewSchema = z.object({ relation: KnowledgeRelationDetailSchema, proposed: CreateKnowledgeRelationVersionSchema, validation: KnowledgeRelationValidationSchema })
export type KnowledgeGraphNode = z.infer<typeof KnowledgeGraphNodeSchema>
export type KnowledgeGraphEdge = z.infer<typeof KnowledgeGraphEdgeSchema>
export type KnowledgeRelationVersion = z.infer<typeof KnowledgeRelationVersionSchema>
export type KnowledgeRelationSummary = z.infer<typeof KnowledgeRelationSummarySchema>
export type KnowledgeRelationDetail = z.infer<typeof KnowledgeRelationDetailSchema>
export type KnowledgeGraphResult = z.infer<typeof KnowledgeGraphResultSchema>
export type KnowledgeGraphView = z.infer<typeof KnowledgeGraphViewSchema>
export type KnowledgeRelationImpact = z.infer<typeof KnowledgeRelationImpactSchema>
export type KnowledgeRelationValidation = z.infer<typeof KnowledgeRelationValidationSchema>

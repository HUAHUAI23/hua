import { z } from 'zod'
import { KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeEntityKindSchema, KnowledgeIdSchema, KnowledgeReviewDecisionSchema, KnowledgeReviewStateSchema } from './entity.schemas'

export const KnowledgeErrorCodeSchema = z.enum([
  'KNOWLEDGE_REVISION_CONFLICT', 'KNOWLEDGE_ACTIVE_RELEASE_CHANGED', 'KNOWLEDGE_RELATION_CYCLE',
  'KNOWLEDGE_DEPENDENCY_MISSING', 'KNOWLEDGE_CONDITION_INVALID', 'KNOWLEDGE_SOURCE_SPAN_INVALID',
  'KNOWLEDGE_BUILD_NOT_READY', 'KNOWLEDGE_EMBEDDING_SPACE_MISMATCH', 'KNOWLEDGE_RELEASE_REVOKED',
  'KNOWLEDGE_NOT_FOUND', 'KNOWLEDGE_RELATION_INVALID', 'KNOWLEDGE_RELATION_DUPLICATE',
  'KNOWLEDGE_CONFIG_MISSING', 'KNOWLEDGE_REFERENCE_PROTECTED', 'KNOWLEDGE_LEASE_LOST',
  'KNOWLEDGE_UNAVAILABLE', 'KNOWLEDGE_BUDGET_EXCEEDED',
])
export type KnowledgeErrorCode = z.infer<typeof KnowledgeErrorCodeSchema>
export const KnowledgeListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(240).default(''),
  sort: z.enum(['updated_desc', 'title_asc', 'created_desc']).default('updated_desc'),
  archive: z.enum(['active', 'archived', 'all']).default('active'),
})
export const KnowledgeEntityListQuerySchema = KnowledgeListQuerySchema.extend({
  base: KnowledgeIdSchema.optional(), stage: KnowledgeStageSchema.optional(), kind: KnowledgeEntityKindSchema.optional(),
  concept: KnowledgeIdSchema.optional(), reviewState: KnowledgeReviewStateSchema.optional(),
  model: z.string().max(160).optional(), source: KnowledgeIdSchema.optional(),
})
export const KnowledgeReviewSchema = z.strictObject({
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('entity'), versionId: KnowledgeIdSchema }),
    z.strictObject({ kind: z.literal('relation'), versionId: KnowledgeIdSchema }),
  ]),
  decision: KnowledgeReviewDecisionSchema,
  reason: z.string().trim().min(1).max(4000),
})
export const KnowledgeBatchReviewSchema = z.strictObject({ reviews: z.array(KnowledgeReviewSchema).min(1).max(100) })
export const KnowledgeArchiveSchema = z.strictObject({ expectedRevision: z.number().int().positive(), reason: z.string().trim().min(1).max(2000) })
export interface KnowledgePage<T> { items: T[]; page: number; pageSize: number; total: number }

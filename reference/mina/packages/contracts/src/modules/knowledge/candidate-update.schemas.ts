import { z } from 'zod'
import { KnowledgeEntityContentSchema, KnowledgeEntityKindSchema, KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeRelationTypeSchema } from './relation.schemas'
import { KnowledgeConditionSchema } from './condition.schemas'

export const KnowledgeCandidateMatchQuerySchema = z.object({ limit: z.coerce.number().int().positive().max(20).default(10) })
export const KnowledgeCandidateMatchesSchema = z.object({
  candidateRevision: z.number().int().positive(),
  items: z.array(z.object({ entityId: KnowledgeIdSchema, versionId: KnowledgeIdSchema, revision: z.number().int().positive(), primaryBaseId: KnowledgeIdSchema, baseName: z.string(), kind: KnowledgeEntityKindSchema, title: z.string(), summary: z.string(),
    match: z.enum(['exact_content', 'title_or_alias', 'related_words']), matchedTerms: z.array(z.string()), changedFields: z.array(z.string()),
  })),
  examined: z.number().int().nonnegative(), truncated: z.boolean(),
})
export const KnowledgeCandidateUpdateRequestSchema = z.strictObject({
  expectedRevision: z.number().int().positive(), targetEntityId: KnowledgeIdSchema, expectedTargetRevision: z.number().int().positive(),
  sourcePolicy: z.enum(['retain_existing', 'candidate_only']),
})
export const KnowledgeCandidateUpdatePreviewSchema = z.object({
  fingerprint: KnowledgeHashSchema, candidateId: KnowledgeIdSchema, temporaryKey: z.string(), request: KnowledgeCandidateUpdateRequestSchema,
  target: z.object({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, version: z.number().int().positive(), revision: z.number().int().positive(), primaryBaseId: KnowledgeIdSchema, baseName: z.string(), kind: KnowledgeEntityKindSchema, content: KnowledgeEntityContentSchema }),
  proposed: KnowledgeEntityContentSchema, changedFields: z.array(z.string()), graphRevision: z.number().int().nonnegative(),
  evidence: z.array(z.object({ spanId: KnowledgeIdSchema, quote: z.string(), documentId: KnowledgeIdSchema, documentVersionId: KnowledgeIdSchema, documentTitle: z.string() })),
  relations: z.array(z.object({ id: KnowledgeIdSchema, headVersionId: KnowledgeIdSchema, revision: z.number().int().positive(), type: KnowledgeRelationTypeSchema, fromEntityId: KnowledgeIdSchema, toEntityId: KnowledgeIdSchema, fromTitle: z.string(), toTitle: z.string(), condition: KnowledgeConditionSchema.nullable() })),
  releaseIds: z.array(KnowledgeIdSchema), evaluationCaseIds: z.array(KnowledgeIdSchema), candidateRelationIds: z.array(KnowledgeIdSchema),
})
export const KnowledgeApplyCandidateUpdateSchema = KnowledgeCandidateUpdateRequestSchema.extend({ fingerprint: KnowledgeHashSchema })
export type KnowledgeCandidateMatches = z.infer<typeof KnowledgeCandidateMatchesSchema>
export type KnowledgeCandidateUpdateRequest = z.infer<typeof KnowledgeCandidateUpdateRequestSchema>
export type KnowledgeCandidateUpdatePreview = z.infer<typeof KnowledgeCandidateUpdatePreviewSchema>
export type KnowledgeApplyCandidateUpdate = z.infer<typeof KnowledgeApplyCandidateUpdateSchema>

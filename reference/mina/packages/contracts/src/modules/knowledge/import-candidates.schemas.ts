import { z } from 'zod'
import { KnowledgeConditionSchema } from './condition.schemas'
import { KnowledgeEntityContentSchema, KnowledgeEntityKindSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeRelationTypeSchema } from './relation.schemas'

export const KnowledgeCandidateKeySchema = z.string().regex(/^[a-zA-Z0-9:_-]{1,160}$/)
export const KnowledgeCandidateEvidenceSchema = z.strictObject({ spanId: KnowledgeIdSchema, quote: z.string().min(1).max(120000).refine(value => value.trim().length > 0), role: z.enum(['support', 'counterexample', 'supplement']).default('support') })
export const KnowledgeEntityCandidatePayloadSchema = z.strictObject({
  kind: z.literal('entity'), key: KnowledgeCandidateKeySchema, entityKind: KnowledgeEntityKindSchema,
  content: KnowledgeEntityContentSchema, evidence: z.array(KnowledgeCandidateEvidenceSchema).max(100).default([]), notes: z.string().max(4000).default(''),
})
export const KnowledgeRelationCandidatePayloadSchema = z.strictObject({
  kind: z.literal('relation'), key: KnowledgeCandidateKeySchema, relationType: KnowledgeRelationTypeSchema,
  fromKey: KnowledgeCandidateKeySchema, toKey: KnowledgeCandidateKeySchema,
  condition: KnowledgeConditionSchema.nullable().default(null), origin: z.enum(['documented', 'inferred', 'curator_assertion']),
  rationale: z.string().trim().min(1).max(4000), extractorConfidence: z.number().min(0).max(1).nullable().default(null),
  evidence: z.array(KnowledgeCandidateEvidenceSchema).max(100).default([]), notes: z.string().max(4000).default(''),
})
export const KnowledgeCandidatePayloadSchema = z.discriminatedUnion('kind', [KnowledgeEntityCandidatePayloadSchema, KnowledgeRelationCandidatePayloadSchema])
export const KnowledgeCandidateIssueSchema = z.object({ code: z.enum(['INVALID_SHAPE', 'MISSING_EVIDENCE', 'INVALID_QUOTE', 'UNKNOWN_SPAN', 'CONTEXT_ONLY', 'DUPLICATE_TEMPORARY_KEY', 'MISSING_ENDPOINT', 'INVALID_ENDPOINT_KIND', 'SELF_RELATION', 'UNVERIFIED_CLAIM', 'INVALID_ORIGIN', 'MISSING_PROJECTION']), path: z.string().max(500) })
export const KnowledgeCandidateDecisionSchema = z.enum(['pending', 'accepted', 'rejected', 'changes_requested'])
export const KnowledgeImportCandidateSchema = z.object({
  id: KnowledgeIdSchema, importId: KnowledgeIdSchema, temporaryKey: KnowledgeCandidateKeySchema,
  kind: z.enum(['entity', 'relation']), revision: z.number().int().positive(), decision: KnowledgeCandidateDecisionSchema,
  proposal: KnowledgeCandidatePayloadSchema.nullable(), raw: z.unknown(), issues: z.array(KnowledgeCandidateIssueSchema),
  duplicateCandidateKeys: z.array(KnowledgeCandidateKeySchema), sourceSpanIds: z.array(KnowledgeIdSchema),
  primaryBaseId: KnowledgeIdSchema.nullable().default(null),
  createdByRestructureId: KnowledgeIdSchema.nullable().default(null), supersededByRestructureId: KnowledgeIdSchema.nullable().default(null),
  derivedFromIds: z.array(KnowledgeIdSchema).default([]), replacedByIds: z.array(KnowledgeIdSchema).default([]),
  materializedEntityId: KnowledgeIdSchema.nullable().default(null), materializedRelationId: KnowledgeIdSchema.nullable().default(null),
  materializedEntityVersionId: KnowledgeIdSchema.nullable(), materializedRelationVersionId: KnowledgeIdSchema.nullable(),
  reference: z.object({ purpose: z.enum(['classification', 'extraction_catalog']), entityId: KnowledgeIdSchema, versionId: KnowledgeIdSchema }).nullable().default(null),
})
/** The envelope is strict, but malformed individual candidates remain reviewable. */
export const KnowledgeExtractionResponseSchema = z.strictObject({
  entities: z.array(z.unknown()).max(100), relations: z.array(z.unknown()).max(200),
  missingSections: z.array(z.string().trim().min(1).max(1000)).max(100).default([]),
  observations: z.array(z.strictObject({ kind: z.enum(['model_experience', 'unverified_assertion', 'story_specific']), text: z.string().min(1).max(4000), spanIds: z.array(KnowledgeIdSchema).max(100) })).max(100).default([]),
})
export type KnowledgeCandidatePayload = z.infer<typeof KnowledgeCandidatePayloadSchema>
export type KnowledgeCandidateIssue = z.infer<typeof KnowledgeCandidateIssueSchema>
export type KnowledgeImportCandidate = z.infer<typeof KnowledgeImportCandidateSchema>
export type KnowledgeExtractionResponse = z.infer<typeof KnowledgeExtractionResponseSchema>

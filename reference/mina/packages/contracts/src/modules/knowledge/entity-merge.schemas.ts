import { z } from 'zod'
import { KnowledgeEntityContentSchema, KnowledgeEntityKindSchema, KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeGraphIssueSchema } from './graph-admin.schemas'
import { KnowledgeRelationContentSchema, KnowledgeRelationTypeSchema } from './relation.schemas'
import { KnowledgeImportCandidateSchema, KnowledgeCandidatePayloadSchema } from './import-candidates.schemas'

const reference = z.strictObject({ id: KnowledgeIdSchema, expectedRevision: z.number().int().positive() })
export const KnowledgeEntityMergeRequestSchema = z.strictObject({
  operationKey: z.uuid(), target: reference, sources: z.array(reference).min(1).max(19),
  content: KnowledgeEntityContentSchema,
  aliasesPolicy: z.enum(['retain_all', 'curated']).default('retain_all'),
  sourcesPolicy: z.enum(['retain_all', 'curated']).default('retain_all'),
  relations: z.array(reference.extend({ action: z.enum(['migrate', 'archive']) })).max(2000).default([]),
  candidateRelations: z.array(reference.extend({ action: z.enum(['rebind', 'reject']) })).max(2000).default([]),
  reason: z.string().trim().min(1).max(2000),
}).superRefine((value, ctx) => {
  for (const [path, ids] of [['sources', [value.target.id, ...value.sources.map(item => item.id)]], ['relations', value.relations.map(item => item.id)], ['candidateRelations', value.candidateRelations.map(item => item.id)]] as const) {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: [path], message: 'Select each identity only once.' })
  }
})
const entry = z.object({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, version: z.number().int().positive(), revision: z.number().int().positive(), primaryBaseId: KnowledgeIdSchema, baseName: z.string(), kind: KnowledgeEntityKindSchema, content: KnowledgeEntityContentSchema })
const edge = KnowledgeRelationContentSchema.extend({ id: KnowledgeIdSchema, type: KnowledgeRelationTypeSchema, fromEntityId: KnowledgeIdSchema, toEntityId: KnowledgeIdSchema })
export const KnowledgeEntityMergePreviewSchema = z.object({
  operationId: KnowledgeIdSchema, fingerprint: KnowledgeHashSchema, request: KnowledgeEntityMergeRequestSchema,
  target: entry, sources: z.array(entry), proposed: KnowledgeEntityContentSchema, proposedVersionId: KnowledgeIdSchema, graphRevision: z.number().int().nonnegative(),
  evidence: z.array(z.object({ spanId: KnowledgeIdSchema, quote: z.string(), documentId: KnowledgeIdSchema, documentVersionId: KnowledgeIdSchema, documentTitle: z.string() })),
  relations: z.array(z.object({ id: KnowledgeIdSchema, revision: z.number().int().positive(), versionId: KnowledgeIdSchema, fromTitle: z.string(), toTitle: z.string(), before: edge, after: edge.nullable(), action: z.enum(['migrate', 'archive']).nullable() })),
  candidateRelations: z.array(z.object({ before: KnowledgeImportCandidateSchema, after: KnowledgeCandidatePayloadSchema.nullable(), action: z.enum(['rebind', 'reject']).nullable() })),
  lineage: z.array(edge), retainedLineageIds: z.array(KnowledgeIdSchema), dependentEntityIds: z.array(KnowledgeIdSchema), releaseIds: z.array(KnowledgeIdSchema), evaluationCaseIds: z.array(KnowledgeIdSchema),
  graphIssues: z.array(KnowledgeGraphIssueSchema),
  blockers: z.array(z.object({ code: z.enum(['missing_relation_decision', 'missing_candidate_decision', 'candidate_self_relation', 'candidate_duplicate']), id: KnowledgeIdSchema })),
  canApply: z.boolean(),
})
export const KnowledgeApplyEntityMergeSchema = z.strictObject({ request: KnowledgeEntityMergeRequestSchema, fingerprint: KnowledgeHashSchema })
export const KnowledgeEntityMergeResultSchema = z.object({ preview: KnowledgeEntityMergePreviewSchema, entityVersionId: KnowledgeIdSchema, relationIds: z.array(KnowledgeIdSchema), candidateIds: z.array(KnowledgeIdSchema), createdAt: z.iso.datetime(), createdBy: KnowledgeIdSchema })
export type KnowledgeEntityMergeRequest = z.infer<typeof KnowledgeEntityMergeRequestSchema>
export type KnowledgeEntityMergePreview = z.infer<typeof KnowledgeEntityMergePreviewSchema>
export type KnowledgeApplyEntityMerge = z.infer<typeof KnowledgeApplyEntityMergeSchema>
export type KnowledgeEntityMergeResult = z.infer<typeof KnowledgeEntityMergeResultSchema>

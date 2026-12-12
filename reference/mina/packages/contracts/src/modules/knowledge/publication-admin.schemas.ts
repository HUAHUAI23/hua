import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeBuildReportSchema, KnowledgeBuildStateSchema, KnowledgeManifestSchema, KnowledgePolicySchema, KnowledgeReleaseStateSchema, KnowledgeRuntimeSettingsSchema } from './release.schemas'

export const CreateKnowledgeReleaseSchema = z.strictObject({
  baseVersionIds: z.array(KnowledgeIdSchema).min(1).max(100),
  entityVersionIds: z.array(KnowledgeIdSchema).min(1).max(100000),
  relationVersionIds: z.array(KnowledgeIdSchema).max(400000),
  embeddingProfileVersionId: KnowledgeIdSchema.nullable(), policy: KnowledgePolicySchema,
  parentId: KnowledgeIdSchema.nullable().default(null),
})
export const KnowledgeBuildRequestSchema = z.strictObject({ expectedRevision: z.number().int().positive(), mode: z.enum(['incremental', 'full']).default('incremental') })
export const KnowledgeReleaseRevokeSchema = z.strictObject({ expectedRevision: z.number().int().positive(), expectedPointerRevision: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(2000) })
export const KnowledgeRuntimeUpdateSchema = KnowledgeRuntimeSettingsSchema.extend({ expectedRevision: z.number().int().positive() })
export const KnowledgePublicationPageSchema = z.strictObject({ page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) })
export const KnowledgeActivePointerSchema = z.object({ releaseId: KnowledgeIdSchema.nullable(), buildId: KnowledgeIdSchema.nullable(), revision: z.number().int().nonnegative(), activatedAt: z.string().nullable() })
export const KnowledgeBuildSummarySchema = z.object({ id: KnowledgeIdSchema, releaseId: KnowledgeIdSchema, status: KnowledgeBuildStateSchema, jobId: KnowledgeIdSchema.nullable(), jobState: z.string().nullable(), manifestHash: KnowledgeHashSchema, buildSpecHash: KnowledgeHashSchema, embeddingSpaceId: KnowledgeIdSchema.nullable(), report: KnowledgeBuildReportSchema.nullable(), reportHash: KnowledgeHashSchema.nullable(), createdAt: z.string() })
export const KnowledgeReleaseSummarySchema = z.object({ id: KnowledgeIdSchema, sequence: z.number().int().positive(), parentId: KnowledgeIdSchema.nullable(), status: KnowledgeReleaseStateSchema, revision: z.number().int().positive(), manifestHash: KnowledgeHashSchema, createdAt: z.string(), firstActivatedAt: z.string().nullable(), revokedAt: z.string().nullable() })
export const KnowledgeReleaseDetailSchema = KnowledgeReleaseSummarySchema.extend({ sampleEntityId: KnowledgeIdSchema.nullable().default(null), manifest: KnowledgeManifestSchema, policy: KnowledgePolicySchema, builds: z.array(KnowledgeBuildSummarySchema), issues: KnowledgeBuildReportSchema.shape.issues })
export const KnowledgeRuntimeStateSchema = KnowledgeRuntimeSettingsSchema.extend({ revision: z.number().int().positive() })
export type CreateKnowledgeRelease = z.infer<typeof CreateKnowledgeReleaseSchema>
export type KnowledgeReleaseDetail = z.infer<typeof KnowledgeReleaseDetailSchema>
export type KnowledgeReleaseSummary = z.infer<typeof KnowledgeReleaseSummarySchema>
export type KnowledgeBuildSummary = z.infer<typeof KnowledgeBuildSummarySchema>
export type KnowledgeActivePointer = z.infer<typeof KnowledgeActivePointerSchema>
export type KnowledgeRuntimeState = z.infer<typeof KnowledgeRuntimeStateSchema>
export type KnowledgeBuildRequest = z.infer<typeof KnowledgeBuildRequestSchema>
export type KnowledgeReleaseRevoke = z.infer<typeof KnowledgeReleaseRevokeSchema>
export type KnowledgeRuntimeUpdate = z.infer<typeof KnowledgeRuntimeUpdateSchema>
export const KnowledgeHealthSchema = z.object({ checkedAt: z.string(), activeConsistent: z.boolean(), queuedJobs: z.number().int().nonnegative(), oldestQueuedSeconds: z.number().nonnegative(), expiredLeases: z.number().int().nonnegative(), failedBuilds24h: z.number().int().nonnegative(), retrievals24h: z.number().int().nonnegative(), degraded24h: z.number().int().nonnegative(), empty24h: z.number().int().nonnegative(), retrievalP95Ms: z.number().nonnegative().nullable() })
export type KnowledgeHealth = z.infer<typeof KnowledgeHealthSchema>
/** Everything currently publishable, resolved to exact head versions. Items the
 * release gate would reject are left out with the gate's own issue code. */
export const KnowledgeReleaseProposalExclusionSchema = z.object({ kind: z.enum(['entity', 'relation']), id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, title: z.string(), code: z.string().min(1) })
export const KnowledgeReleaseProposalSchema = z.object({
  draft: z.object({
    baseVersionIds: z.array(KnowledgeIdSchema).max(100), entityVersionIds: z.array(KnowledgeIdSchema).max(100000), relationVersionIds: z.array(KnowledgeIdSchema).max(400000),
    embeddingProfileVersionId: KnowledgeIdSchema.nullable(), policy: KnowledgePolicySchema, parentId: KnowledgeIdSchema.nullable(),
  }),
  changes: z.object({ added: z.number().int().nonnegative(), updated: z.number().int().nonnegative(), removed: z.number().int().nonnegative(), relations: z.number().int().nonnegative(), basesChanged: z.boolean(), embeddingChanged: z.boolean() }),
  upToDate: z.boolean(),
  pendingReview: z.number().int().nonnegative(),
  excluded: z.array(KnowledgeReleaseProposalExclusionSchema),
  unresolved: KnowledgeBuildReportSchema.shape.issues,
  serverRuntimeEnabled: z.boolean(),
})
export type KnowledgeReleaseProposal = z.infer<typeof KnowledgeReleaseProposalSchema>
export type KnowledgeReleaseProposalExclusion = z.infer<typeof KnowledgeReleaseProposalExclusionSchema>

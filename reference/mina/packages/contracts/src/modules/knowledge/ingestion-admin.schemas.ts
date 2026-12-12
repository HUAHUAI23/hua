import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema, KnowledgeSourceMetadataSchema } from './entity.schemas'
import { KnowledgeJobKindSchema, KnowledgeJobStateSchema } from './release.schemas'
import { knowledgePageSchema, KnowledgeDocumentSchema, KnowledgeDocumentVersionSchema } from './content-admin.schemas'

export const KnowledgeJobListQuerySchema = z.object({ page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().max(100).default(25), kind: KnowledgeJobKindSchema.optional(), state: KnowledgeJobStateSchema.optional() })

export const KnowledgeUploadMetadataSchema = z.strictObject({
  baseId: KnowledgeIdSchema, title: z.string().trim().min(1).max(240), sourceMetadata: KnowledgeSourceMetadataSchema,
  documentId: KnowledgeIdSchema.nullable().default(null), expectedRevision: z.number().int().positive().nullable().default(null),
}).superRefine((input, ctx) => { if ((input.documentId === null) !== (input.expectedRevision === null)) ctx.addIssue({ code: 'custom', path: ['expectedRevision'], message: 'A source revision is required when uploading a new version.' }) })
export const KnowledgeUploadPreviewQuerySchema = z.strictObject({ page: z.coerce.number().int().positive().max(100000).default(1) })
// One row per document: the most recent version with identical original bytes,
// which may differ from the current head. No raw object keys leave the server.
export const KnowledgeUploadMatchSchema = z.object({
  document: KnowledgeDocumentSchema,
  base: z.object({ id: KnowledgeIdSchema, key: z.string(), name: z.string(), archivedAt: z.iso.datetime().nullable() }),
  version: KnowledgeDocumentVersionSchema.omit({ text: true, spans: true }),
})
export const KnowledgeUploadPreviewSchema = knowledgePageSchema(KnowledgeUploadMatchSchema).extend({ originalHash: KnowledgeHashSchema })
export type KnowledgeUploadMatch = z.infer<typeof KnowledgeUploadMatchSchema>
export type KnowledgeUploadPreview = z.infer<typeof KnowledgeUploadPreviewSchema>
export const KnowledgeJobSummarySchema = z.object({
  id: KnowledgeIdSchema, kind: KnowledgeJobKindSchema, targetId: KnowledgeIdSchema, state: KnowledgeJobStateSchema,
  attempt: z.number().int().nonnegative(), availableAt: z.iso.datetime(), createdAt: z.iso.datetime(), cancelRequestedAt: z.iso.datetime().nullable(), errorCode: z.string().nullable(),
  total: z.number().int().nonnegative(), succeeded: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
})
export const KnowledgeJobItemSchema = z.object({ id: KnowledgeIdSchema, jobId: KnowledgeIdSchema, itemKey: z.string(), inputHash: KnowledgeHashSchema, state: KnowledgeJobStateSchema, attempt: z.number().int().nonnegative(), callGeneration: z.number().int().nonnegative(), resultRef: z.string().nullable(), errorCode: z.string().nullable() })
export const KnowledgeJobDetailSchema = KnowledgeJobSummarySchema.extend({
  items: z.array(KnowledgeJobItemSchema),
  sourceVersions: z.array(z.object({ documentId: KnowledgeIdSchema, versionId: KnowledgeIdSchema, title: z.string() })),
  events: z.array(z.object({ sequence: z.number().int().positive(), type: z.string(), summary: z.record(z.string(), z.union([z.string(), z.number()])), createdAt: z.iso.datetime() })),
})
export const KnowledgeJobListSchema = knowledgePageSchema(KnowledgeJobSummarySchema)
export const KnowledgeRetryPreviewSchema = z.object({
  jobId: KnowledgeIdSchema, fingerprint: KnowledgeHashSchema,
  completedUnitKeys: z.array(z.string()), resumeUnitKeys: z.array(z.string()), newRequestUnitKeys: z.array(z.string()),
  uncertainCalls: z.array(z.object({ id: KnowledgeIdSchema, reservedUsd: z.number().nonnegative(), state: z.enum(['pending', 'unknown']) })),
  previousKnownCostUsd: z.number().nonnegative(), maximumAdditionalUsd: z.number().nonnegative().nullable(), requiresConfirmation: z.boolean(),
})
export const KnowledgeRetryJobSchema = z.strictObject({ previewHash: KnowledgeHashSchema.optional(), acknowledgePossibleDuplicateCost: z.boolean().default(false) })
export type KnowledgeRetryPreview = z.infer<typeof KnowledgeRetryPreviewSchema>
export type KnowledgeRetryJob = z.infer<typeof KnowledgeRetryJobSchema>
export type KnowledgeUploadMetadata = z.infer<typeof KnowledgeUploadMetadataSchema>
export type KnowledgeJobSummary = z.infer<typeof KnowledgeJobSummarySchema>
export type KnowledgeJobDetail = z.infer<typeof KnowledgeJobDetailSchema>
export type KnowledgeJobListQuery = z.infer<typeof KnowledgeJobListQuerySchema>

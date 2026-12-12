import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeCandidateIssueSchema, KnowledgeEntityCandidatePayloadSchema, KnowledgeImportCandidateSchema, KnowledgeRelationCandidatePayloadSchema } from './import-candidates.schemas'

const selection = z.strictObject({ id: KnowledgeIdSchema, expectedRevision: z.number().int().positive() })
export const KnowledgeRestructureOutputSchema = KnowledgeEntityCandidatePayloadSchema.omit({ kind: true, key: true }).extend({ primaryBaseId: KnowledgeIdSchema })
export const KnowledgeRestructureRelationSchema = z.discriminatedUnion('action', [
  selection.extend({ action: z.literal('reject') }),
  selection.extend({ action: z.literal('rewrite'), fromOutput: z.number().int().min(0).max(9).nullable(), toOutput: z.number().int().min(0).max(9).nullable() }),
])
export const KnowledgeRestructureRequestSchema = z.strictObject({
  operationKey: z.uuid(), kind: z.enum(['split', 'merge']), sources: z.array(selection).min(1).max(20),
  outputs: z.array(KnowledgeRestructureOutputSchema).min(1).max(10), relations: z.array(KnowledgeRestructureRelationSchema).max(1000).default([]),
  reason: z.string().trim().min(1).max(2000),
}).superRefine((value, ctx) => {
  if (value.kind === 'split' ? value.sources.length !== 1 || value.outputs.length < 2 : value.sources.length < 2 || value.outputs.length !== 1) ctx.addIssue({ code: 'custom', path: ['outputs'], message: 'Split one candidate into at least two, or merge at least two into one.' })
  for (const key of ['sources', 'relations'] as const) if (new Set(value[key].map(item => item.id)).size !== value[key].length) ctx.addIssue({ code: 'custom', path: [key], message: 'Select each candidate revision once.' })
  value.relations.forEach((relation, index) => { if (relation.action === 'rewrite') for (const key of ['fromOutput', 'toOutput'] as const) if (relation[key] !== null && relation[key] >= value.outputs.length) ctx.addIssue({ code: 'custom', path: ['relations', index, key], message: 'Choose an output in this operation.' }) })
})
export const KnowledgeRestructurePreviewSchema = z.object({
  operationId: KnowledgeIdSchema, importId: KnowledgeIdSchema, fingerprint: KnowledgeHashSchema, request: KnowledgeRestructureRequestSchema,
  sources: z.array(KnowledgeImportCandidateSchema), outputs: z.array(KnowledgeImportCandidateSchema),
  relations: z.array(z.object({ candidateId: KnowledgeIdSchema, expectedRevision: z.number().int().positive(), before: KnowledgeRelationCandidatePayloadSchema, after: KnowledgeRelationCandidatePayloadSchema.nullable(), action: z.enum(['rewrite', 'reject']).nullable(), fromAffected: z.boolean(), toAffected: z.boolean(), issues: z.array(KnowledgeCandidateIssueSchema), duplicateCandidateKeys: z.array(z.string()) })),
  canApply: z.boolean(), blockers: z.array(z.object({ code: z.enum(['missing_assignment', 'invalid_output', 'invalid_relation', 'duplicate_relation']), candidateId: KnowledgeIdSchema.nullable(), outputIndex: z.number().int().nonnegative().nullable() })),
})
export const KnowledgeApplyRestructureSchema = z.strictObject({ request: KnowledgeRestructureRequestSchema, fingerprint: KnowledgeHashSchema })
export const KnowledgeRestructureResultSchema = z.object({ preview: KnowledgeRestructurePreviewSchema, createdAt: z.iso.datetime(), createdBy: KnowledgeIdSchema })
export type KnowledgeRestructureRequest = z.infer<typeof KnowledgeRestructureRequestSchema>
export type KnowledgeRestructurePreview = z.infer<typeof KnowledgeRestructurePreviewSchema>
export type KnowledgeRestructureResult = z.infer<typeof KnowledgeRestructureResultSchema>
export type KnowledgeRestructureOutput = z.infer<typeof KnowledgeRestructureOutputSchema>
export type KnowledgeRestructureRelation = z.infer<typeof KnowledgeRestructureRelationSchema>

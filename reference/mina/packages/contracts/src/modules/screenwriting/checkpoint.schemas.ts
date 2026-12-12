import { z } from 'zod'
import { ScriptDocumentTypeSchema,ScriptIdSchema,ScriptIsoDateTimeSchema } from './base.schemas'
import { scriptCheckpointResultIds } from './step-artifacts'

export const ScriptCheckpointDocumentSchema = z.object({
  ownerStage: z.number().int().positive().optional(),
  ownerStepId: ScriptIdSchema.optional(),
  id: ScriptIdSchema, docType: ScriptDocumentTypeSchema, episodeId: ScriptIdSchema.nullable(),
  title: z.string(), version: z.number().int().positive(), contentHash: z.string().length(64),
  finalizedVersion: z.number().int().positive().nullable(),
  contentFormat: z.literal('freeform').optional(),
  bodySectionId: z.string().nullable().optional(),
  /** The version's basis, attached when a restore needs to bring it back. */
  basisRefs: z.record(ScriptIdSchema, z.number().int().positive()).nullable().optional(),
})
export const ScriptCheckpointResumeSchema = z.object({
  step: z.number().int().positive(), cursorFrom: z.number().int().nonnegative(), cursorTo: z.number().int().nonnegative(),
  status: z.enum(['running', 'stage_done']),
})
/** `amend` adopts an edited manuscript without moving the stage; it sits on
 * the same timeline as step commits. */
export const ScriptCheckpointKindSchema = z.enum(['baseline', 'commit', 'restore', 'amend'])
export type ScriptCheckpointKind = z.infer<typeof ScriptCheckpointKindSchema>
/** References point to immutable document versions and artifact content. A
 * checkpoint's parent, rather than timestamps, defines the active history. */
export const ScriptCheckpointRecordSchema = z.object({
  id: ScriptIdSchema, accountId: ScriptIdSchema, scriptId: ScriptIdSchema, stageRunId: ScriptIdSchema,
  stage: z.number().int().min(1).max(1000), sequence: z.number().int().positive(), kind: ScriptCheckpointKindSchema,
  parentId: ScriptIdSchema.nullable(), stepRunId: ScriptIdSchema.nullable(), restoredFromId: ScriptIdSchema.nullable(),
  cursorFrom: z.number().int().nonnegative(), cursorTo: z.number().int().nonnegative(),
  ownedDocumentIds: z.array(ScriptIdSchema), beforeDocuments: z.array(ScriptCheckpointDocumentSchema), afterDocuments: z.array(ScriptCheckpointDocumentSchema),
  /** The rest of the stage's documents as `[version, finalizedVersion]`. Full
   * entries above cover only owned documents; readers expand the rest from the
   * current document row and its immutable version. Older records omit this and
   * carry every document in full. */
  scopeVersions: z.record(ScriptIdSchema, z.tuple([z.number().int().positive(), z.number().int().positive().nullable()])).optional(),
  /** This step's result, distinct from the whole stage's rollback ownership. */
  outputDocumentIds: z.array(ScriptIdSchema).optional(),
  resumeState: ScriptCheckpointResumeSchema,
  label: z.object({
    stepId: ScriptIdSchema.optional(),
    stageTitle: z.string(), stepTitle: z.string(), step: z.number().int().positive(),
    finalized: z.boolean(),
  }).optional(),
  inputBaseline: z.object({ playbookVersionTag: z.string().nullable(), validationConfigId: ScriptIdSchema.nullable() }),
  createdAt: ScriptIsoDateTimeSchema,
})
export const ScriptCheckpointsResponseSchema = z.object({
  headId: ScriptIdSchema.nullable(), items: z.array(ScriptCheckpointRecordSchema),
})
export type ScriptCheckpointRecord = z.infer<typeof ScriptCheckpointRecordSchema>
export type ScriptCheckpointDocument = z.infer<typeof ScriptCheckpointDocumentSchema>

/** A list item never carries rollback snapshots or stage-wide document ownership. */
export const ScriptCheckpointSummarySchema = ScriptCheckpointRecordSchema.pick({
  id: true, stage: true, stageRunId: true, sequence: true, kind: true, stepRunId: true,
  cursorFrom: true, cursorTo: true, resumeState: true, label: true, createdAt: true,
}).extend({ results: z.array(z.object({
  id: ScriptIdSchema, beforeVersion: z.number().int().positive().nullable(), afterVersion: z.number().int().positive(),
})) })
export type ScriptCheckpointSummary = z.infer<typeof ScriptCheckpointSummarySchema>
export const ScriptCheckpointPageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(1000).optional(),
  search: z.string().trim().max(200).optional(),
  documentId: ScriptIdSchema.optional(), stepRunId: ScriptIdSchema.optional(),
})
export type ScriptCheckpointPageQuery = z.infer<typeof ScriptCheckpointPageQuerySchema>
export const ScriptCheckpointPageSchema = z.object({
  headId: ScriptIdSchema.nullable(), items: z.array(ScriptCheckpointSummarySchema), nextCursor: z.string().optional(),
})
export const ScriptCheckpointDetailSchema = z.object({ item: ScriptCheckpointRecordSchema })
export const ScriptCheckpointParamsSchema = z.object({ id: ScriptIdSchema, checkpointId: ScriptIdSchema })

export function scriptCheckpointSummary(record: ScriptCheckpointRecord): ScriptCheckpointSummary {
  const ids = new Set(scriptCheckpointResultIds(record))
  return ScriptCheckpointSummarySchema.parse({ ...record, results: record.afterDocuments.filter(item => ids.has(item.id)).map(item => ({
    id: item.id, beforeVersion: record.beforeDocuments.find(before => before.id === item.id)?.version ?? null, afterVersion: item.version,
  })) })
}

export const scriptCheckpointSearchText = (item: ScriptCheckpointSummary): string =>
  `${item.label?.stageTitle ?? ''} ${item.label?.stepTitle ?? ''} ${item.label?.step ?? ''} 第 ${item.cursorFrom} 集 第${item.cursorFrom}集 Episode ${item.cursorFrom} ${item.cursorTo}`.toLocaleLowerCase()

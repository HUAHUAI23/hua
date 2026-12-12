import { z } from 'zod'
import { ScriptDocumentContentSchema,ScriptDocumentTypeSchema,ScriptIdSchema,ScriptIsoDateTimeSchema } from './base.schemas'
import { ScriptCheckpointRecordSchema,ScriptCheckpointResumeSchema } from './checkpoint.schemas'
import { ScriptStageRunSchema } from './run.schemas'
import { ScriptDocumentSchema } from './document.schemas'

export const ScriptRollbackPreviewRequestSchema = z.strictObject({
  requestId: ScriptIdSchema, checkpointId: ScriptIdSchema, expectedStateRevision: z.number().int().positive(),
  scope: z.enum(['current', 'history']).optional(),
  mode: z.enum(['continue', 'redo_step']).optional(),
})
export const ScriptRollbackConflictSchema = z.object({
  code: z.enum(['stage_not_active', 'checkpoint_not_current', 'document_missing', 'external_write', 'dependency_changed', 'generation_running']),
  documentId: ScriptIdSchema.optional(), stage: z.number().int().optional(), detail: z.string(),
})
export const ScriptRollbackPreviewSchema = z.object({
  previewToken: ScriptIdSchema, checkpointId: ScriptIdSchema, expectedStateRevision: z.number().int().positive(), expiresAt: ScriptIsoDateTimeSchema,
  resumeState: ScriptCheckpointResumeSchema, canRestore: z.boolean(), conflicts: z.array(ScriptRollbackConflictSchema),
  scope: z.enum(['current', 'history']).optional(),
  mode: z.enum(['continue', 'redo_step']).optional(),
  documents: z.array(z.object({ id: ScriptIdSchema, title: z.string(), docType: ScriptDocumentTypeSchema,
    fromVersion: z.number().int().positive(), toVersion: z.number().int().positive().nullable(),
    manualChanges: z.boolean(), restoreFinalized: z.boolean(), before: ScriptDocumentContentSchema, after: ScriptDocumentContentSchema.nullable() })),
  drafts: z.array(z.object({ id: ScriptIdSchema, documentId: ScriptIdSchema, title: z.string(), manualChanges: z.boolean() })),
  downstreamStages: z.array(z.number().int().min(1).max(1000)),
})
export const ScriptRollbackRequestSchema = z.strictObject({
  requestId: ScriptIdSchema, previewToken: ScriptIdSchema, expectedStateRevision: z.number().int().positive(),
  acknowledgeManualChanges: z.boolean().default(false),
})
export const ScriptRollbackResponseSchema = z.object({ stageRun: ScriptStageRunSchema, checkpoint: ScriptCheckpointRecordSchema,
  documents: z.array(ScriptDocumentSchema) })
export type ScriptRollbackPreviewRequest = z.infer<typeof ScriptRollbackPreviewRequestSchema>
export type ScriptRollbackPreview = z.infer<typeof ScriptRollbackPreviewSchema>
export type ScriptRollbackRequest = z.infer<typeof ScriptRollbackRequestSchema>
export type ScriptRollbackResponse = z.infer<typeof ScriptRollbackResponseSchema>

import { z } from 'zod'
import { AiFailureDetailsSchema } from '../../schemas/model-call'
import { ScriptAttachmentSchema } from './attachment.schemas'

import { ScriptDocumentTypeSchema,ScriptIdSchema,ScriptIsoDateTimeSchema } from './base.schemas'
import { ScriptCheckWhenSchema,ScriptCheckResultSchema,ScriptValidationDecisionSchema,ScriptValidationSettingsSchema,ScriptValidationSnapshotSchema } from './check.schemas'
import { ScriptRoutingDecisionSchema,ScriptStepOutcomeSchema,ScriptStageRunSchema,ScriptStepRoutingSchema } from './run.schemas'
import { ScriptOutputModeSchema } from './playbook.schemas'

/**
 * What a model call was for. `step` is what rounds written before the split recorded for both the
 * creative draft and the author reply.
 */
export const ScriptCallPurposeSchema = z.enum(['creative', 'author_reply', 'router', 'step'])
export type ScriptCallPurpose = z.infer<typeof ScriptCallPurposeSchema>

export const ScriptGenerationCandidateSchema = z.strictObject({
  comparisonBases: z.record(z.string(), z.string()).optional(),
  validationRunId: ScriptIdSchema, checkpoint: z.enum(['required', 'auto_if_ready']),
  revisionBaseStepRunId: ScriptIdSchema.optional(),
  status: z.enum(['pending', 'proposed']), latencyMs: z.number().int().nonnegative(), modelId: z.string().optional(),
  targets: z.array(z.strictObject({ documentId: ScriptIdSchema, docType: ScriptDocumentTypeSchema,
    sectionId: z.string(), mode: ScriptOutputModeSchema, episodeId: ScriptIdSchema.optional(), episodeNumber: z.number().int().positive().optional(),
  })).max(100), inputRefs: z.array(z.strictObject({kind: z.literal('document'), id: ScriptIdSchema, revision: z.number().int().positive(), contentHash: z.string()})).max(100),
  /** Per target document: the upstream versions it was written from. */
  basisRefs: z.record(ScriptIdSchema, z.record(ScriptIdSchema, z.number().int().positive())).optional(),
})

export const ScriptValidationInputSnapshotSchema = z.strictObject({
  /** Bodies live in document versions and drafts; a run keeps only the hash it
   * checked. `content` remains readable on runs recorded before that change. */
  documents: z.array(z.object({ id: ScriptIdSchema, docType: ScriptDocumentTypeSchema, content: z.string().optional(), contentHash: z.string().optional(), revision: z.number().int().positive(), episodeNumber: z.number().int().positive().optional(), contentFormat: z.literal('freeform').optional(), bodySectionId: z.string().optional() })),
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])), step: z.number().int().positive(), when: ScriptCheckWhenSchema,
  targets: z.array(z.strictObject({ documentId: ScriptIdSchema, docType: ScriptDocumentTypeSchema,
    sectionId: z.string() })).max(100),
})
export const ScriptValidationConfigRecordSchema = z.object({
  id: ScriptIdSchema, accountId: ScriptIdSchema, stageRunId: ScriptIdSchema, parentId: ScriptIdSchema.nullable(),
  revision: z.number().int().positive(), snapshot: ScriptValidationSnapshotSchema, fingerprint: z.string(),
  reason: z.string().max(5000), createdAt: ScriptIsoDateTimeSchema,
})
export const ScriptValidationRunRecordSchema = z.object({
  id: ScriptIdSchema, accountId: ScriptIdSchema, stageRunId: ScriptIdSchema, stepRunId: ScriptIdSchema.nullable(), configId: ScriptIdSchema,
  mode: z.enum(['active', 'shadow']), inputSnapshot: ScriptValidationInputSnapshotSchema, inputHash: z.string(),
  results: z.array(ScriptCheckResultSchema).max(2000), decision: ScriptValidationDecisionSchema, createdAt: ScriptIsoDateTimeSchema,
})
/** 平台生成目标的耐久稿件；正文始终按原文存储。 */
export const ScriptGenerationTargetTaskSchema = z.object({
  id: ScriptIdSchema, documentId: ScriptIdSchema, docType: ScriptDocumentTypeSchema, sectionId: z.string(),
  episodeId: ScriptIdSchema.optional(), episodeNumber: z.number().int().positive().optional(),
  sourceVersion: z.number().int().positive().optional(), inputHash: z.string(),
  stepRunId: ScriptIdSchema, status: z.enum(['running', 'complete', 'failed']), content: z.string(),
  modelId: z.string().optional(), errorCode: z.string().optional(), errorDetails: AiFailureDetailsSchema.optional(),
  reusedFromId: ScriptIdSchema.optional(),
  createdAt: ScriptIsoDateTimeSchema, updatedAt: ScriptIsoDateTimeSchema,
})
export type ScriptGenerationTargetTask = z.infer<typeof ScriptGenerationTargetTaskSchema>

export const ScriptGenerationRoundRecordSchema = z.object({
  id: ScriptIdSchema, accountId: ScriptIdSchema, stageRunId: ScriptIdSchema, step: z.number().int().min(1).max(100),
  cursorFrom: z.number().int().nonnegative(), cursorTo: z.number().int().nonnegative(),
  requestId: ScriptIdSchema, requestHash: z.string(), inputHash: z.string(), configId: ScriptIdSchema,
  // Preserve the creative request across an interrupted batch, including page reloads.
  userNotes: z.string().optional(),
  attachments: z.array(ScriptAttachmentSchema).max(6).optional(),
  generationKey: ScriptIdSchema.optional(),
  settings: ScriptValidationSettingsSchema, attemptsUsed: z.number().int().min(0).max(3), tokensUsed: z.number().int().nonnegative(),
  deadline: ScriptIsoDateTimeSchema, status: z.enum(['active', 'paused', 'completed', 'cancelled']),
  lastStepRunId: ScriptIdSchema.nullable(), lastValidationRunId: ScriptIdSchema.nullable(),
  lastGeneration: ScriptStepOutcomeSchema.nullable(), createdAt: ScriptIsoDateTimeSchema, updatedAt: ScriptIsoDateTimeSchema,
  candidate: ScriptGenerationCandidateSchema.nullable().default(null),
  targetCount: z.number().int().min(0).max(160).default(0),
  targetTasks: z.array(ScriptGenerationTargetTaskSchema).max(160).default([]),
  // 每次目标调用单独去重；步骤汇总不会再次计费。
  callUsage: z.array(z.strictObject({ stepRunId: ScriptIdSchema, purpose: ScriptCallPurposeSchema,
    callId: z.string().optional(), promptTokens: z.number().int().nonnegative().optional(),
    completionTokens: z.number().int().nonnegative().optional(), cachedTokens: z.number().int().nonnegative().optional(),
    tokens: z.number().int().nonnegative() })).max(500).default([]),
  routing: z.strictObject({
    moduleKeys: z.array(z.string().min(1).max(120)).max(100), stepRunId: ScriptIdSchema,
    promptTokens: z.number().int().nonnegative(), completionTokens: z.number().int().nonnegative(), cachedTokens: z.number().int().nonnegative(),
    /** Absent on rounds routed before per-episode verdicts existed. */
    status: ScriptStepRoutingSchema.shape.status.optional(),
    decisions: z.array(ScriptRoutingDecisionSchema).max(2_000).optional(),
    failureCode: z.string().max(160).optional(),
    /** What the verdicts were decided from: candidates, conditions and the material digest. */
    fingerprint: z.string().max(128).optional(),
  }).nullable().default(null),
})
export const ScriptRevalidateRequestSchema = z.strictObject({ requestId: ScriptIdSchema, expectedStateRevision: z.number().int().positive() })
// Poll reads omit validation and drafts while generating, then return full
// checks on completion so the same observer can recover without another request.
export const ScriptStageChecksQuerySchema = z.object({ view: z.enum(['full', 'poll']).default('full') })
export const ScriptStageChecksResponseSchema = z.object({
  detail: z.enum(['full', 'progress']).optional(),
  stageRun: ScriptStageRunSchema,
  current: ScriptValidationRunRecordSchema.nullable(), config: ScriptValidationConfigRecordSchema.nullable(),
  round: ScriptGenerationRoundRecordSchema.nullable(), stale: z.boolean(),
}).refine(value => value.detail !== 'progress' || (value.stageRun.status === 'running'
  && value.stageRun.allowedActions?.length === 0 && value.stale
  && value.current === null && value.config === null && value.round === null),
  { message: 'Progress-only checks cannot authorize checkpoint actions or include draft bodies.' })

export type ScriptValidationInputSnapshot = z.infer<typeof ScriptValidationInputSnapshotSchema>
export type ScriptValidationConfigRecord = z.infer<typeof ScriptValidationConfigRecordSchema>
export type ScriptValidationRunRecord = z.infer<typeof ScriptValidationRunRecordSchema>
export type ScriptGenerationRoundRecord = z.infer<typeof ScriptGenerationRoundRecordSchema>
export type ScriptGenerationCandidate = z.infer<typeof ScriptGenerationCandidateSchema>
export type ScriptRevalidateRequest = z.infer<typeof ScriptRevalidateRequestSchema>
export type ScriptStageChecksResponse = z.infer<typeof ScriptStageChecksResponseSchema>

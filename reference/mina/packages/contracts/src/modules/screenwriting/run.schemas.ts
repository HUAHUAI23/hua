import { z } from 'zod'
import { ScriptAttachmentRefSchema } from './attachment.schemas'

import { ModelCallDiagnosticsSchema } from '../../schemas/model-call'

import { CredentialSourceSchema } from '../ai-credentials/credential.schemas'
import {
SCRIPT_EPISODES_MAX,
SCRIPT_TEXT_MAX_CHARS,
ScriptCursorSchema,
ScriptDocumentTypeSchema,
ScriptIdSchema,
ScriptIsoDateTimeSchema,
ScriptPageLimitSchema,
ScriptSectionIdSchema,
ScriptStageSchema,
} from './base.schemas'
import { ScriptModelTierSchema } from './playbook.schemas'
import { PromptSourceSchema } from '../market/prompt-source'

export const ScriptContextUseSchema = z.object({
  stage: z.number().int().positive(), step: z.number().int().positive().optional(),
  checkpointId: z.string(), documentId: z.string(), version: z.number().int().positive(),
  title: z.string(), purpose: z.enum(['reference', 'base']),
})
/** A reference a step asked for that had no adopted text to read (not written or not adopted yet). */
export const ScriptContextMissSchema = z.object({
  stage: z.number().int().positive(), step: z.number().int().positive().optional(),
  title: z.string(), episodeNumber: z.number().int().positive().optional(),
})

export const ScriptStageRunStatusSchema = z.enum([
  'idle',
  'awaiting_gate',
  'running',
  'awaiting_checkpoint',
  'blocked',
  'needs_rebase',
  'stage_done',
])
export const ScriptStepRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'superseded'])
export const ScriptStepRunOutputStatusSchema = z.enum(['pending', 'applied', 'rejected', 'conflict'])

export const ScriptFixOptionSchema = z.object({
  label: z.string().trim().min(1).max(100),
  patch: z.string().trim().min(1).max(10_000),
})
export const ScriptViolationSchema = z.object({
  code: z.string().trim().min(1).max(160),
  severity: z.enum(['block', 'warn']),
  where: z.string().trim().min(1).max(500),
  message: z.string().trim().min(1).max(5_000),
  fixes: z.tuple([ScriptFixOptionSchema, ScriptFixOptionSchema]),
})

/** One on-demand module's routing verdict for a run, or for one episode of a batch. */
export const ScriptRoutingDecisionSchema = z.object({
  key: z.string().min(1).max(120),
  name: z.string().max(200),
  activate: z.boolean(),
  reason: z.string().max(300),
  episodeNumber: z.number().int().positive().optional(),
})
/**
 * How a step's on-demand modules were chosen: `completed` by a router call,
 * `reused` from an earlier identical decision, `failed` when the router could
 * not answer and the step went on with its fixed modules only.
 */
export const ScriptStepRoutingSchema = z.object({
  status: z.enum(['completed', 'reused', 'failed']),
  decisions: z.array(ScriptRoutingDecisionSchema).max(2_000),
  failureCode: z.string().max(160).optional(),
  /** Digest of what the verdicts were decided from; an identical later run reuses them. */
  fingerprint: z.string().max(128).optional(),
})
/**
 * Auto-write: the server writes episode after episode up to `toEpisode`,
 * adopting each one for the author to review later. Transient failures retry
 * with backoff; anything else pauses the run with its reason, and the
 * episodes already written stay adopted (docs/design/script-episode-serial).
 */
export const ScriptAutoWritePauseReasonSchema = z.enum(['failed', 'validation', 'upstream', 'blocked'])
export const ScriptAutoWriteSchema = z.object({
  from: z.number().int().positive(),
  toEpisode: z.number().int().positive(),
  status: z.enum(['running', 'paused']),
  pauseReason: ScriptAutoWritePauseReasonSchema.optional(),
  /** The failure that paused it, or that the current retry answers. */
  failure: z.object({ code: z.string().max(160), episodeNumber: z.number().int().positive().optional() }).optional(),
  /** Episodes this run adopted, in order. */
  written: z.array(z.number().int().positive()).max(10_000),
  /** Consecutive automatic retries of the current step. */
  retries: z.number().int().nonnegative(),
  /** When the next automatic retry starts. */
  retryAt: ScriptIsoDateTimeSchema.optional(),
  /** Liveness of the worker running it; a stale one is taken over after a restart. */
  heartbeatAt: ScriptIsoDateTimeSchema.optional(),
  owner: z.string().max(128).optional(),
})
export type ScriptAutoWrite = z.infer<typeof ScriptAutoWriteSchema>
export const StartScriptAutoWriteSchema = z.object({
  toEpisode: z.number().int().min(1).max(SCRIPT_EPISODES_MAX),
  expectedStateRevision: z.number().int().positive().optional(),
}).strict()
export type StartScriptAutoWriteInput = z.infer<typeof StartScriptAutoWriteSchema>

export const ScriptStageRunSchema = z.object({
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  scriptId: ScriptIdSchema,
  stage: ScriptStageSchema,
  sessionId: ScriptIdSchema.optional(),
  step: z.number().int().min(1).max(100),
  cursorFrom: z.number().int().positive().optional(),
  cursorTo: z.number().int().positive().optional(),
  status: ScriptStageRunStatusSchema,
  attempt: z.number().int().nonnegative(),
  executionVersion: z.literal(2).optional(),
  stateRevision: z.number().int().positive().optional(),
  validationConfigId: ScriptIdSchema.optional(),
  generationRoundId: ScriptIdSchema.optional(),
  pauseReason: z.enum(['human_checkpoint', 'required_validation', 'generation_budget_exhausted', 'configuration_error', 'runtime_error', 'dependency_changed']).optional(),
  allowedActions: z.array(z.enum(['edit', 'revalidate', 'revise', 'rollback', 'confirm'])).optional(),
  pendingStepRunId: ScriptIdSchema.optional(),
  playbookId: ScriptIdSchema.optional(),
  playbookVersionTag: z.string().max(128).optional(),
  upstreamVersionTag: z.string().max(256).optional(),
  reopenedFromVersion: z.number().int().min(1).optional(),
  checkpointHeadId: ScriptIdSchema.optional(),
  /** Steps set to continue on their own are being run one after another by the server. */
  autoContinue: z.boolean().optional(),
  autoWrite: ScriptAutoWriteSchema.optional(),
  startedAt: ScriptIsoDateTimeSchema.optional(),
  completedAt: ScriptIsoDateTimeSchema.optional(),
  updatedAt: ScriptIsoDateTimeSchema,
})
export const ScriptStepRunSchema = z.object({
  detailsVisible: z.boolean().optional(),
  promptSource: PromptSourceSchema.optional(),
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  stageRunId: ScriptIdSchema,
  generationRoundId: ScriptIdSchema.optional(),
  stage: ScriptStageSchema,
  step: z.number().int().min(1).max(100),
  cursorFrom: z.number().int().nonnegative(),
  cursorTo: z.number().int().nonnegative(),
  attempt: z.number().int().nonnegative(),
  status: ScriptStepRunStatusSchema,
  credentialSource: CredentialSourceSchema.optional(),
  moduleKeys: z.array(z.string()),
  /** Display names of `moduleKeys` as they were when the step ran. */
  moduleNames: z.record(z.string(), z.string()).optional(),
  /** How many methods the step ran with, kept when a hidden method withholds the keys and names. */
  moduleCount: z.number().int().nonnegative().optional(),
  moduleFingerprints: z.record(z.string(), z.string()),
  routing: ScriptStepRoutingSchema.optional(),
  /** The compact list left `routing` out; read it with the run's own routing endpoint when it is shown. */
  routingOmitted: z.literal(true).optional(),
  stageInstructionHash: z.string().max(128).optional(),
  violations: z.array(ScriptViolationSchema),
  modelTier: ScriptModelTierSchema.optional(),
  modelId: z.string().max(300).optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  cachedTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  errorCode: z.string().max(160).optional(),
  errorMessage: z.string().max(5_000).optional(),
  startedAt: ScriptIsoDateTimeSchema,
  finishedAt: ScriptIsoDateTimeSchema.optional(),
})
export const ScriptStepRunOutputSchema = z.object({
  id: ScriptIdSchema,
  stepRunId: ScriptIdSchema,
  documentId: ScriptIdSchema,
  episodeId: ScriptIdSchema.optional(),
  sectionId: ScriptSectionIdSchema,
  mode: z.enum(['replace', 'transform']),
  proposalId: ScriptIdSchema.optional(),
  appliedVersion: z.number().int().min(1).optional(),
  status: ScriptStepRunOutputStatusSchema,
})

export const StartScriptStageSchema = z.object({
  input: z.string().max(SCRIPT_TEXT_MAX_CHARS).optional(),
})
export const SubmitScriptStageGateSchema = z.object({
  totalEpisodes: z.number().int().min(1).max(SCRIPT_EPISODES_MAX),
})
export const RunScriptStepSchema = z.object({
  generationKey: ScriptIdSchema.optional(),
  attachments: z.array(ScriptAttachmentRefSchema).max(6).optional(),
  requestId: ScriptIdSchema.optional(),
  expectedStateRevision: z.number().int().positive().optional(),
  note: z.string().trim().min(1).max(20_000).optional(),
  /** The author starts this episode before the stage it follows has adopted it. */
  proceedWithoutUpstream: z.boolean().optional(),
})
export const ScriptStageDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('confirm') }),
  z.object({ decision: z.literal('revise'), notes: z.string().trim().min(1).max(20_000), deferMessage: z.boolean().optional() }),
  z.object({
    decision: z.literal('rollback'),
    documentId: ScriptIdSchema,
    toStep: z.number().int().min(1).max(100),
    toVersion: z.number().int().min(1),
  }),
])
export const ScriptStageOperationGuardSchema = z.object({ requestId: ScriptIdSchema, expectedStateRevision: z.number().int().positive(),
  expectedPendingStepRunId: ScriptIdSchema.nullable() })
export const AdvanceScriptStageSchema = z.discriminatedUnion('decision', [
  ScriptStageDecisionSchema.options[0].extend(ScriptStageOperationGuardSchema.shape).strict(),
  ScriptStageDecisionSchema.options[1].extend(ScriptStageOperationGuardSchema.shape).strict(),
  ScriptStageDecisionSchema.options[2].extend({ ...ScriptStageOperationGuardSchema.shape, expectedDocumentVersion: z.number().int().positive() }).strict(),
])
const ScriptReopenShape = {
  ...ScriptStageOperationGuardSchema.shape,
  documentId: ScriptIdSchema.optional(),
  expectedDocumentVersion: z.number().int().positive().optional(),
  toStep: z.number().int().min(1).max(100),
  toVersion: z.number().int().min(1).optional(),
  episodeNumber: z.number().int().positive().optional(),
  notes: z.string().trim().min(1).max(20_000).optional(),
}
const validateReopenTarget = (input: { documentId?: string | undefined; toVersion?: number | undefined; expectedDocumentVersion?: number | undefined }, context: z.RefinementCtx) => {
  if (Boolean(input.documentId) === Boolean(input.toVersion) && Boolean(input.documentId) === Boolean(input.expectedDocumentVersion)) return
  context.addIssue({
    code: 'custom',
    message: 'documentId, toVersion and expectedDocumentVersion must be provided together.',
    path: input.documentId ? [input.toVersion ? 'expectedDocumentVersion' : 'toVersion'] : ['documentId'],
  })
}
export const PreviewReopenScriptStageSchema = z.strictObject(ScriptReopenShape).superRefine(validateReopenTarget)
export const ReopenScriptStageSchema = z.strictObject({ ...ScriptReopenShape,
  previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).superRefine(validateReopenTarget)
export const ScriptReopenPreviewSchema = z.object({
  fingerprint: z.string(), expectedStateRevision: z.number().int().positive(), expectedPendingStepRunId: ScriptIdSchema.nullable(),
  stage: ScriptStageSchema, toStep: z.number().int().positive(), cursorFrom: z.number().int().nonnegative(), cursorTo: z.number().int().nonnegative(),
  documents: z.array(z.object({ id: ScriptIdSchema, title: z.string(), version: z.number().int().positive(),
    episodeNumber: z.number().int().positive().optional(), toVersion: z.number().int().positive().optional(), before: z.string().optional(), after: z.string().optional() })),
  steps: z.array(z.object({ id: ScriptIdSchema, step: z.number().int(), cursorFrom: z.number().int(), cursorTo: z.number().int() })),
  drafts: z.array(z.object({ id: ScriptIdSchema, title: z.string() })),
  downstreamStages: z.array(z.number().int()),
})
export type PreviewReopenScriptStageInput = z.infer<typeof PreviewReopenScriptStageSchema>
export type ScriptReopenPreview = z.infer<typeof ScriptReopenPreviewSchema>
export const ScriptStageParamsSchema = z.object({
  id: ScriptIdSchema,
  stage: ScriptStageSchema,
})
export const ScriptStepRunParamsSchema = z.object({
  id: ScriptIdSchema,
  stepRunId: ScriptIdSchema,
})
export const ScriptStepsQuerySchema = z.object({
  stage: ScriptStageSchema.optional(),
  cursor: ScriptCursorSchema.optional(),
  limit: ScriptPageLimitSchema,
  /**
   * `compact`: the workbench's status read. Older attempts of a step (a newer
   * run of the same stage and step exists, and they are not running) drop their
   * violations and module fingerprints, which the workbench only reads from the
   * running run, the pending run or the newest run of the current step. They
   * also drop their routing verdicts, marked `routingOmitted`, which an older
   * turn's work process reads on its own when it is expanded.
   */
  view: z.enum(['full', 'compact']).default('full'),
})

/** The compact projection of one page of step runs, ordered newest first (see `ScriptStepsQuerySchema.view`). */
export const compactScriptStepRuns = <T extends { stage: number; step: number; status: string; violations: unknown[]; moduleFingerprints: Record<string, string>; routing?: unknown; routingOmitted?: true | undefined }>(runs: readonly T[]): T[] => {
  const newest = new Set<string>()
  return runs.map(run => {
    const slot = `${run.stage}:${run.step}`
    const isNewest = !newest.has(slot)
    newest.add(slot)
    if (isNewest || run.status === 'running') return run
    return { ...run, violations: [], moduleFingerprints: {}, routing: undefined, ...(run.routing ? { routingOmitted: true as const } : {}) }
  })
}

export const ScriptEventsQuerySchema = z.object({
  sinceSequence: z.coerce.number().int().nonnegative().default(0),
  streamEpoch: z.string().max(100).optional(),
  replayFloor: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
})

export const ScriptRunEventTypeSchema = z.enum([
  'stream.progress',
  'stream.reset',
  'stage.operation_completed',
  'checkpoint.baseline', 'checkpoint.committed', 'checkpoint.rolled_back',
  'stage.started',
  'step.started',
  'step.delta',
  'step.validated',
  'step.proposed',
  'step.blocked',
  'step.interrupted',
  'stage.gate_required',
  'stage.needs_rebase',
  'stage.done',
  'stage.auto_continue',
  'stage.auto_write',
  'document.reviewed',
  'document.adopted',
])
export const ScriptRunEventSchema = z.object({
  id: ScriptIdSchema,
  scriptId: ScriptIdSchema,
  sequence: z.number().int().nonnegative(),
  type: ScriptRunEventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: ScriptIsoDateTimeSchema,
})

/** The `stream.progress` phase that carries manuscript text while it is being written. */
export const SCRIPT_LIVE_TEXT_PHASE = 'model_text'
/**
 * The text one running creative call has written so far, sent as it grows so the author can
 * read along. It is an observation like model progress: never stored, never part of the replay
 * cursor, and replaced by the saved document when the step delivers.
 */
export const ScriptLiveTextSchema = z.object({
  phase: z.literal(SCRIPT_LIVE_TEXT_PHASE),
  stepRunId: ScriptIdSchema,
  modelCallId: z.string().min(1).max(200),
  documentId: ScriptIdSchema,
  episodeNumber: z.number().int().positive().optional(),
  /** How many characters of the call's text come before `text`; 0 means `text` starts the manuscript over. */
  offset: z.number().int().nonnegative(),
  text: z.string(),
  /** The call has stopped writing; what follows is the saved document. */
  done: z.boolean().optional(),
})
export type ScriptLiveText = z.infer<typeof ScriptLiveTextSchema>

export const ScriptLlmTraceCallSchema = z.object({
  id: ScriptIdSchema,
  requestDetailsExpiredAt: ScriptIsoDateTimeSchema.optional(),
  diagnosticDetailsExpiredAt: ScriptIsoDateTimeSchema.optional(),
  stepRunId: ScriptIdSchema.optional(),
  purpose: z.enum(['creative', 'author_reply', 'character_extract', 'step', 'router', 'judge', 'selection', 'revision', 'extract']),
  attempt: z.number().int().nonnegative(),
  credentialSource: CredentialSourceSchema,
  modelTier: ScriptModelTierSchema,
  providerName: z.string().min(1).max(300),
  modelId: z.string().max(300).optional(),
  requestSystem: z.string(),
  requestMessages: z.array(z.object({
    role: z.string().min(1).max(40),
    content: z.string(),
  })),
  responseText: z.string(),
  finishReason: z.string().max(160).optional(),
  diagnostics: ModelCallDiagnosticsSchema.optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  cachedTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative(),
  errorCode: z.string().max(160).optional(),
  errorMessage: z.string().max(5_000).optional(),
  startedAt: ScriptIsoDateTimeSchema,
  finishedAt: ScriptIsoDateTimeSchema,
})

export const ScriptStageRunResponseSchema = z.object({ item: ScriptStageRunSchema })
export const ScriptStepRunResponseSchema = z.object({
  item: ScriptStepRunSchema,
  outputs: z.array(ScriptStepRunOutputSchema),
})
/** One run's routing verdicts; null when the run routed nothing or its method's details are hidden. */
export const ScriptStepRoutingResponseSchema = z.object({ item: ScriptStepRoutingSchema.nullable() })
export const ScriptStepRunListResponseSchema = z.object({
  items: z.array(ScriptStepRunSchema),
  nextCursor: ScriptCursorSchema.optional(),
})
export const ScriptStepRunOutputListResponseSchema = z.object({ items: z.array(ScriptStepRunOutputSchema) })
export const ScriptRunEventListResponseSchema = z.object({ items: z.array(ScriptRunEventSchema),
  observations: z.array(ScriptRunEventSchema).optional(), nextSequence: z.number().int().nonnegative().optional() })
export const ScriptStepTraceResponseSchema = z.object({ items: z.array(ScriptLlmTraceCallSchema) })
export const ScriptUsageResponseSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  callCount: z.number().int().nonnegative(),
  cacheHitRate: z.number().min(0).max(1),
  credits: z.number().nonnegative().optional(),
})

const ScriptStepReportSchema = z.object({
  title: z.string().trim().min(1).max(300),
  sections: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    title: z.string().trim().min(1).max(200),
    content: z.string().max(100_000),
  })).max(100),
})
const scriptStepPatchShape = {
  docType: ScriptDocumentTypeSchema,
  replacement: z.string().max(SCRIPT_TEXT_MAX_CHARS),
  sectionId: ScriptSectionIdSchema,
}

/** Platform-assembled delivery envelope; never sent as a creative model schema. */
export const ScriptStepOutcomeSchema = z.object({
  report: ScriptStepReportSchema,
  patches: z.array(z.object({
    ...scriptStepPatchShape,
    episodeNumber: z.number().int().positive().optional(),
  })).max(160),
})
export const RunScriptStepResponseSchema = z.object({
  stageRun: ScriptStageRunSchema,
  generation: ScriptStepOutcomeSchema,
})

export type ScriptStageRunStatus = z.infer<typeof ScriptStageRunStatusSchema>
export type ScriptRoutingDecision = z.infer<typeof ScriptRoutingDecisionSchema>
export type ScriptStepRouting = z.infer<typeof ScriptStepRoutingSchema>
export type ScriptStageRun = z.infer<typeof ScriptStageRunSchema>
export type ScriptStepRun = z.infer<typeof ScriptStepRunSchema>
export type ScriptStepRunOutput = z.infer<typeof ScriptStepRunOutputSchema>
export type ScriptViolation = z.infer<typeof ScriptViolationSchema>
export type ScriptRunEvent = z.infer<typeof ScriptRunEventSchema>
export type ScriptRunEventType = z.infer<typeof ScriptRunEventTypeSchema>
export type ScriptLlmTraceCall = z.infer<typeof ScriptLlmTraceCallSchema>
export type ScriptStepRunStatus = z.infer<typeof ScriptStepRunStatusSchema>
export type ScriptStepRunOutputStatus = z.infer<typeof ScriptStepRunOutputStatusSchema>
export type AdvanceScriptStageInput = z.infer<typeof AdvanceScriptStageSchema>
export type RunScriptStepInput = z.infer<typeof RunScriptStepSchema>
export type ScriptStageDecision = z.infer<typeof ScriptStageDecisionSchema>
export type ScriptStageOperationGuard = z.infer<typeof ScriptStageOperationGuardSchema>
export type ReopenScriptStageInput = z.infer<typeof ReopenScriptStageSchema>
export type ScriptStepOutcome = z.infer<typeof ScriptStepOutcomeSchema>

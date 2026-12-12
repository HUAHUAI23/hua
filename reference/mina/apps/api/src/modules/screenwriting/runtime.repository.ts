import type { PromptSource } from '@mina/contracts/modules/market'
import type {
ScriptAutoWrite,ScriptModelTier,
ScriptGenerationRoundRecord,ScriptPlaybookSnapshot,
ScriptRunEvent,
ScriptRunEventType,
ScriptSession,
ScriptSessionMessage,
ScriptSessionMessageBody,
ScriptSessionMessageKind,
ScriptSessionMessageRole,
ScriptStageRun,
ScriptStageRunStatus,
ScriptStepRun,
ScriptStepRunOutput,
ScriptStepRouting,
ScriptViolation
} from '@mina/contracts/modules/screenwriting'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { ScreenwritingValidationRuntimeRepository } from './validation-runtime.repository'

/** Durable stream cursor plus the newest progress snapshot time; never event or progress bodies. */
export interface ScriptEventCursorProbe {
  stream?: { lastSequence: number; replayFloor: number; epoch: string }
  progressAt?: string
}
export type ScriptStageRunRecord = ScriptStageRun & { playbookSnapshot?: ScriptPlaybookSnapshot }

export interface CreateScriptStageRunInput {
  accountId: string
  cursorFrom?: number
  cursorTo?: number
  id: string
  playbookId?: string
  playbookSnapshot?: ScriptPlaybookSnapshot
  playbookVersionTag?: string
  scriptId: string
  sessionId: string
  stage: number
  status: ScriptStageRunStatus
  timestamp: string
  upstreamVersionTag?: string
}

export interface UpdateScriptStageRunInput {
  includePlaybookSnapshot?: boolean
  expectedStateRevision?: number
  expectedPendingStepRunId?: string
  expectedGenerationRoundId?: string
  expectedExecutingStepRunId?: string
  generationRoundId?: string | null
  pauseReason?: ScriptStageRun['pauseReason'] | null
  accountId: string
  attempt?: number
  completedAt?: string | null
  cursorFrom?: number | null
  cursorTo?: number | null
  pendingStepRunId?: string | null
  reopenedFromVersion?: number | null
  checkpointHeadId?: string | null
  scriptId: string
  stage: number
  status?: ScriptStageRunStatus
  step?: number
  timestamp: string
}

export interface CreateScriptStepRunInput {
  promptSource?: PromptSource
  generationRoundId?: string
  accountId: string
  attempt: number
  cursorFrom: number
  cursorTo: number
  credentialSource?: CredentialSource
  credentialVersionId?: string
  id: string
  moduleFingerprints: Record<string, string>
  moduleKeys: string[]
  modelTier: ScriptModelTier
  stage: number
  stageInstructionHash: string
  stageRunId: string
  step: number
  timestamp: string
}

export interface ClaimScriptStepRunResult {
  created: boolean
  stepRun: ScriptStepRun
}

export interface ScreenwritingRuntimeRepository {
  readonly validation: ScreenwritingValidationRuntimeRepository
  reconcileInterruptedStepRuns(input: {
    staleBefore: string
    timestamp: string
  }): Promise<Array<{
    accountId: string
    scriptId: string
    sessionId?: string
    stage: number
    step: number
    stepRunId: string
  }>>
  appendEvent(input: {
    accountId: string
    id: string
    payload: Record<string, unknown>
    scriptId: string
    timestamp: string
    type: ScriptRunEventType
  }): Promise<ScriptRunEvent>
  appendMessage(input: {
    accountId: string
    authoredByUserId?: string
    body: ScriptSessionMessageBody
    id: string
    kind: ScriptSessionMessageKind
    role: ScriptSessionMessageRole
    sessionId: string
    stepRunId?: string
    timestamp: string
  }): Promise<ScriptSessionMessage>
  createOrFindStepRun(input: CreateScriptStepRunInput): Promise<ClaimScriptStepRunResult>
  prepareStepRun(input: {
    accountId: string; stageRunId: string; roundId: string; stepRunId: string; timestamp: string
    moduleKeys: string[]; moduleFingerprints: Record<string, string>; modelTier: ScriptModelTier
    routing: NonNullable<ScriptGenerationRoundRecord['routing']>
    /** Display names of `moduleKeys`, kept with the run so its history names them. */
    moduleNames?: Record<string, string>
    /** The on-demand verdicts the author sees on the run; absent when the step has no on-demand modules. */
    stepRouting?: ScriptStepRouting
  }): Promise<void>
  /** An earlier run of this step whose routing was decided from identical material. */
  findStepRouting?(input: { accountId: string; stageRunId: string; step: number; fingerprint: string }): Promise<ScriptStepRouting | undefined>
  /** The author's requests to one step of a stage session, newest first, bounded. */
  listStepNotes(input: { accountId: string; sessionId: string; step: number; limit: number }): Promise<ScriptSessionMessage[]>
  /** Moves a started stage onto another method version; the stage's state and results stay. */
  repinPlaybook(input: { accountId: string; scriptId: string; stage: number; expectedStateRevision: number; playbookSnapshot: ScriptPlaybookSnapshot; playbookVersionTag: string; timestamp: string }): Promise<number>
  /** Clears auto-continue markers whose chain died with its process: no step running and untouched since `staleBefore`. */
  clearStaleAutoContinue(input: { staleBefore: string; timestamp: string }): Promise<number>
  /** Replaces the stage's auto-write state; with `owner`, only while that worker still holds it. Returns whether it was written. */
  writeAutoWrite(input: { accountId: string; scriptId: string; stage: number; value: ScriptAutoWrite | null; owner?: string; timestamp: string }): Promise<boolean>
  /** Takes a running auto-write for `owner` when no live worker holds it (none, itself, or silent since `staleBefore`). */
  claimAutoWrite(input: { accountId: string; scriptId: string; stage: number; owner: string; staleBefore: string; timestamp: string }): Promise<ScriptAutoWrite | undefined>
  /** Running auto-writes whose worker went silent before `staleBefore`: a restart left them behind. */
  listStaleAutoWrites(input: { staleBefore: string; limit: number }): Promise<Array<{ accountId: string; scriptId: string; stage: number }>>
  /** Marks whether the server is running this stage's auto-continuing steps; returns the updated run. */
  setAutoContinue(input: { accountId: string; scriptId: string; stage: number; value: boolean; timestamp: string }): Promise<ScriptStageRunRecord | undefined>
  failStepRun(input: {
    accountId: string; stageRunId: string; roundId: string; stepRunId: string; timestamp: string
    errorCode: string; errorMessage: string; latencyMs: number
  }): Promise<boolean>
  restoreFailedRevision(input: {
    accountId: string; scriptId: string; stage: number; baseStepRunId: string; expectedStartRevision: number; timestamp: string
    owner?: { stepRunId: string; roundId: string }
  }): Promise<boolean>
  heartbeatStepRun(input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string; timestamp: string }): Promise<boolean>
  createStageRun(input: CreateScriptStageRunInput): Promise<ScriptStageRunRecord>
  ensureSession(input: {
    accountId: string
    id: string
    scriptId: string
    stage: number
    timestamp: string
  }): Promise<ScriptSession>
  findStageRun(accountId: string, scriptId: string, stage: number): Promise<ScriptStageRunRecord | undefined>
  findStageRunStatus(accountId: string, scriptId: string, stage: number): Promise<ScriptStageRun | undefined>
  findStepRun(accountId: string, scriptId: string, stepRunId: string): Promise<ScriptStepRun | undefined>
  listStepMessages(accountId: string, scriptId: string, stepRunId: string): Promise<ScriptSessionMessage[]>
  findMessage(accountId: string, scriptId: string, messageId: string): Promise<ScriptSessionMessage | undefined>
  listEvents(accountId: string, scriptId: string, sinceSequence: number, limit?: number, streamEpoch?: string, replayFloor?: number): Promise<ScriptRunEvent[]>
  /** One small read for idle sockets; undefined when the script is gone or not owned. */
  probeEvents(accountId: string, scriptId: string): Promise<ScriptEventCursorProbe | undefined>
  listMessages(input: {
    accountId: string
    cursor?: string
    limit: number
    sessionId: string
  }): Promise<{ items: ScriptSessionMessage[]; nextCursor?: string }>
  listStageRuns(accountId: string, scriptId: string): Promise<ScriptStageRunRecord[]>
  listStepOutputs(accountId: string, stepRunId: string): Promise<ScriptStepRunOutput[]>
  listStepRuns(input: {
    accountId: string
    cursor?: string
    limit: number
    scriptId: string
    stage?: number
  }): Promise<{ items: ScriptStepRun[]; nextCursor?: string }>
  recordStepOutputs(input: {
    accountId: string
    outputs: Array<{
      documentId: string
      episodeId?: string
      id: string
      mode: 'replace' | 'transform'
      proposalId?: string
      sectionId: string
    }>
    stepRunId: string
    timestamp: string
  }): Promise<ScriptStepRunOutput[]>
  supersedeStepRuns(input: {
    accountId: string
    cursorFrom: number
    stageRunId: string
    step: number
    timestamp: string
  }): Promise<number>
  updateStageRun(input: UpdateScriptStageRunInput): Promise<ScriptStageRunRecord | undefined>
  updateStepOutputs(input: {
    accountId: string
    appliedVersions?: Record<string, number>
    status: ScriptStepRunOutput['status']
    stepRunId: string
    timestamp: string
  }): Promise<ScriptStepRunOutput[]>
  updateStepRun(input: {
    accountId: string
    cachedTokens?: number
    completionTokens?: number
    errorCode?: string
    errorMessage?: string
    finishedAt: string
    latencyMs?: number
    modelId?: string
    promptTokens?: number
    status: ScriptStepRun['status']
    stepRunId: string
    violations?: ScriptViolation[]
  }): Promise<ScriptStepRun | undefined>
}

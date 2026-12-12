import type {
ScriptAttachment,ScriptCallPurpose,ScriptGenerationRoundRecord,ScriptGenerationTargetTask,ScriptStageRun,ScriptStepOutcome,ScriptValidationConfigRecord,
ScriptValidationRunRecord,ScriptValidationSnapshot,ScriptValidationSettings
} from '@mina/contracts/modules/screenwriting';

export interface BeginScriptGenerationInput {
  accountId: string; stageRunId: string; requestId: string; requestHash: string; inputHash: string
  snapshot: ScriptValidationSnapshot; settings: ScriptValidationSettings; timestamp: string
  expectedStateRevision?: number
  userNotes?: string
  attachments?: ScriptAttachment[]
  generationKey?: string
}
export interface ScriptValidationRuntimeState {
  config: ScriptValidationConfigRecord | null; round: ScriptGenerationRoundRecord | null
  current: ScriptValidationRunRecord | null
}
export interface ScreenwritingValidationRuntimeRepository {
  claimTarget(input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string;
    task: ScriptGenerationTargetTask; targetCount: number; timestamp: string }): Promise<ScriptGenerationTargetTask>
  saveTarget(input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string;
    taskId: string; content: string; status: ScriptGenerationTargetTask['status']; modelId?: string; errorCode?: string
    errorDetails?: ScriptGenerationTargetTask['errorDetails']; timestamp: string }): Promise<void>
  begin(input: BeginScriptGenerationInput): Promise<ScriptValidationRuntimeState>
  read(accountId: string, stageRunId: string): Promise<ScriptValidationRuntimeState>
  findRun(accountId: string, runId: string): Promise<ScriptValidationRunRecord | undefined>
  completeCandidate(input: { accountId: string; stageRunId: string; roundId: string; validationRunId: string;
    status: 'proposed'; timestamp: string }): Promise<void>
  // Called inside the same stage-lock transaction that inserts a running step.
  claimAttempt(input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string; timestamp: string }): Promise<number>
  // Accounting follows the immutable step owner, including late/failed calls;
  // it must not transition the stage or renew an execution lease.
  recordUsage(input: { accountId: string; stepRunId: string; purpose: ScriptCallPurpose; callId?: string; timestamp: string
    usage: { promptTokens: number; completionTokens: number; cachedTokens: number } }): Promise<void>
  record(input: { run: ScriptValidationRunRecord; roundId: string; generation: ScriptStepOutcome | null; tokens: number; generationAttempt?: boolean
    candidate?: NonNullable<ScriptGenerationRoundRecord['candidate']>
    preflight?: { expectedStateRevision: number; resumeIfReady: boolean } }): Promise<void>
  pause(accountId: string, stageRunId: string, roundId: string, timestamp: string): Promise<void>
  pauseExhausted(accountId: string, stageRunId: string, roundId: string, timestamp: string): Promise<boolean>
}

export const scriptRoundBudgetExhausted = (round: ScriptGenerationRoundRecord, timestamp: string) =>
  round.attemptsUsed >= round.settings.maxAttempts
    || new Date(timestamp).getTime() >= new Date(round.deadline).getTime()

export const assertScriptRoundCanGenerate = (round: ScriptGenerationRoundRecord, stage: Pick<ScriptStageRun, 'step' | 'cursorFrom' | 'cursorTo'>, timestamp: string) => {
  if (round.step !== stage.step || round.cursorFrom !== (stage.cursorFrom ?? 0) || round.cursorTo !== (stage.cursorTo ?? 0)) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
  if (round.status !== 'active') throw new Error('SCRIPT_GENERATION_ROUND_PAUSED')
  if (scriptRoundBudgetExhausted(round, timestamp)) throw new Error('SCRIPT_GENERATION_BUDGET_EXHAUSTED')
}

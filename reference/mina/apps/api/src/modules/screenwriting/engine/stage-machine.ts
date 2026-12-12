import { SCRIPT_EPISODES_MAX } from '@mina/contracts/modules/screenwriting'
import type {
PlaybookStage,
ScriptStageRunStatus,
ScriptViolation,
ScriptValidationDecision,
ScriptStageRun,
} from '@mina/contracts/modules/screenwriting'

export type ScriptStageMachineErrorCode =
  | 'SCRIPT_EPISODE_COUNT_NOT_BATCH_ALIGNED'
  | 'SCRIPT_STAGE_ALREADY_STARTED'
  | 'SCRIPT_STAGE_GATE_UNANSWERED'
  | 'SCRIPT_STAGE_GATE_NOT_REQUIRED'
  | 'SCRIPT_STAGE_INVALID_TRANSITION'
  | 'SCRIPT_STAGE_UPSTREAM_NOT_READY'
  | 'SCRIPT_STAGE_TOTAL_EPISODES_REQUIRED'
  | 'SCRIPT_STAGE_REOPEN_TARGET_INVALID'

export class ScriptStageMachineError extends Error {
  constructor(readonly code: ScriptStageMachineErrorCode, message: string) {
    super(message)
    this.name = 'ScriptStageMachineError'
  }
}

export interface ScriptStageMachineState {
  attempt: number
  cursorFrom?: number
  cursorTo?: number
  pendingStepRunId?: string | undefined
  reopenedFromVersion?: number
  stage: number
  status: ScriptStageRunStatus
  step: number
  totalEpisodes?: number
  userNotes?: string
  violations: ScriptViolation[]
  pauseReason?: ScriptStageRun['pauseReason']
}

const transitionError = (state: ScriptStageMachineState, event: string): never => {
  throw new ScriptStageMachineError(
    'SCRIPT_STAGE_INVALID_TRANSITION',
    `Cannot apply ${event} while stage ${state.stage} is ${state.status}.`,
  )
}

const initialCursor = (stage: PlaybookStage, totalEpisodes?: number) => {
  if (!stage.episodic) return {}
  if (!totalEpisodes) {
    throw new ScriptStageMachineError(
      'SCRIPT_STAGE_TOTAL_EPISODES_REQUIRED',
      `Stage ${stage.stage} requires a total episode count.`,
    )
  }
  // Episodes are written one at a time: each one reads its predecessor as adopted text.
  // `batchSize` is how many episodes an auto-write run takes by default, not a cursor width.
  return { cursorFrom: 1, cursorTo: 1 }
}

export const startScriptStage = (input: {
  current?: ScriptStageMachineState
  stage: PlaybookStage
  totalEpisodes?: number
  upstreamReady: boolean
}): ScriptStageMachineState => {
  if (input.current && input.current.status !== 'idle') {
    throw new ScriptStageMachineError('SCRIPT_STAGE_ALREADY_STARTED', 'The stage has already been started.')
  }
  if (!input.upstreamReady) {
    throw new ScriptStageMachineError('SCRIPT_STAGE_UPSTREAM_NOT_READY', 'The upstream stage is not finalized.')
  }
  if (!Number.isInteger(input.stage.stage) || input.stage.stage < 1) {
    throw new ScriptStageMachineError('SCRIPT_STAGE_INVALID_TRANSITION', 'Stage number is invalid.')
  }
  const base: ScriptStageMachineState = {
    attempt: 0,
    stage: input.stage.stage,
    status: input.stage.episodic && !input.totalEpisodes ? 'awaiting_gate' : 'running',
    step: 1,
    violations: [],
  }
  // The episode count belongs to the work; the first episodic stage asks for it.
  if (input.stage.episodic && !input.totalEpisodes) return base
  return {
    ...base,
    status: 'running',
    ...(input.totalEpisodes ? { totalEpisodes: input.totalEpisodes } : {}),
    ...initialCursor(input.stage, input.totalEpisodes),
  }
}

export const submitScriptStageGate = (input: {
  stage: PlaybookStage
  state: ScriptStageMachineState
  totalEpisodes: number
}): ScriptStageMachineState => {
  if (!input.stage.episodic) {
    throw new ScriptStageMachineError('SCRIPT_STAGE_GATE_NOT_REQUIRED', 'This stage does not advance by episode.')
  }
  if (input.state.status !== 'awaiting_gate') transitionError(input.state, 'gate')
  if (!Number.isInteger(input.totalEpisodes) || input.totalEpisodes < 1 || input.totalEpisodes > SCRIPT_EPISODES_MAX) {
    throw new ScriptStageMachineError(
      'SCRIPT_STAGE_TOTAL_EPISODES_REQUIRED',
      `Episode count must be between 1 and ${SCRIPT_EPISODES_MAX}.`,
    )
  }
  return {
    ...input.state,
    cursorFrom: 1,
    cursorTo: 1,
    status: 'running',
    totalEpisodes: input.totalEpisodes,
  }
}

export const assertScriptStepRunnable = (state: ScriptStageMachineState): void => {
  if (state.status === 'awaiting_gate') {
    throw new ScriptStageMachineError('SCRIPT_STAGE_GATE_UNANSWERED', 'Answer the episode-count gate first.')
  }
  if (state.status !== 'running') transitionError(state, 'run_step')
}

export const finishScriptStep = (input: {
  checkpoint: 'required' | 'auto_if_ready'
  decision?: ScriptValidationDecision
  pendingStepRunId: string
  state: ScriptStageMachineState
  violations: ScriptViolation[]
}): ScriptStageMachineState => {
  assertScriptStepRunnable(input.state)
  if (input.decision) {
    const decision = input.decision
    const ready = decision.action === 'ready'
    const automatic = ready && input.checkpoint === 'auto_if_ready'
    return { ...input.state, pendingStepRunId: input.pendingStepRunId,
      attempt: input.state.attempt,
      status: automatic ? 'running' : 'awaiting_checkpoint',
      pauseReason: ready ? 'human_checkpoint' : decision.reason === 'clean' ? 'human_checkpoint' : decision.reason,
      violations: input.violations }
  }

  return {
    ...input.state,
    pendingStepRunId: input.pendingStepRunId,
    status: input.checkpoint === 'required' || input.violations.length > 0
      ? 'awaiting_checkpoint'
      : 'running',
    violations: input.violations,
  }
}

export const confirmScriptCheckpoint = (
  state: ScriptStageMachineState,
  stage: PlaybookStage,
  options: { automatic?: boolean } = {},
): ScriptStageMachineState => {
  const automaticCheckpoint = options.automatic === true
    && state.status === 'running'
    && Boolean(state.pendingStepRunId)
  const humanCheckpoint = state.status === 'awaiting_checkpoint' || state.status === 'blocked'
  if (!humanCheckpoint && !automaticCheckpoint) transitionError(state, 'confirm')
  const finalStep = stage.steps.at(-1)?.no ?? stage.steps.length
  if (state.step < finalStep) return {
    ...state,
    attempt: 0,
    pendingStepRunId: undefined,
    status: 'running',
    step: state.step + 1,
    violations: [],
  }
  if (!stage.episodic) return {
    ...state,
    attempt: 0,
    pendingStepRunId: undefined,
    status: 'stage_done',
    violations: [],
  }
  if (!state.totalEpisodes || !state.cursorFrom || !state.cursorTo) {
    throw new ScriptStageMachineError(
      'SCRIPT_STAGE_TOTAL_EPISODES_REQUIRED',
      `Stage ${stage.stage} cannot advance a cursor without a total episode count.`,
    )
  }
  if (state.cursorTo >= state.totalEpisodes) return {
    ...state,
    attempt: 0,
    pendingStepRunId: undefined,
    status: 'stage_done',
    violations: [],
  }
  const nextFrom = state.cursorTo + 1
  return {
    ...state,
    attempt: 0,
    cursorFrom: nextFrom,
    cursorTo: nextFrom,
    pendingStepRunId: undefined,
    status: 'running',
    step: stage.episodic.resumeStep,
    violations: [],
  }
}

export const reviseScriptCheckpoint = (
  state: ScriptStageMachineState,
  notes: string,
): ScriptStageMachineState => {
  if (state.status !== 'awaiting_checkpoint' && state.status !== 'blocked') transitionError(state, 'revise')
  const { pauseReason: _pauseReason, ...current } = state
  return {
    ...current,
    attempt: 0,
    status: 'running',
    userNotes: notes,
    violations: [],
  }
}

export const rollbackScriptCheckpoint = (input: {
  state: ScriptStageMachineState
  toStep: number
  toVersion: number
}): ScriptStageMachineState => {
  if (input.state.status !== 'awaiting_checkpoint' && input.state.status !== 'blocked') transitionError(input.state, 'rollback')
  if (input.toStep < 1 || input.toStep > input.state.step || input.toVersion < 1) {
    throw new ScriptStageMachineError('SCRIPT_STAGE_REOPEN_TARGET_INVALID', 'Rollback target is invalid.')
  }
  return {
    ...input.state,
    attempt: 0,
    pendingStepRunId: undefined,
    reopenedFromVersion: input.toVersion,
    status: 'running',
    step: input.toStep,
    violations: [],
  }
}

export const reopenScriptStage = (input: {
  state: ScriptStageMachineState
  toStep: number
  toVersion?: number
  userNotes?: string
}): ScriptStageMachineState => {
  if (input.state.status !== 'stage_done' && input.state.status !== 'needs_rebase') {
    transitionError(input.state, 'reopen')
  }
  if (input.toStep < 1 || (input.toVersion !== undefined && input.toVersion < 1)) {
    throw new ScriptStageMachineError('SCRIPT_STAGE_REOPEN_TARGET_INVALID', 'Reopen target is invalid.')
  }
  const { reopenedFromVersion: previousReopenedFromVersion, ...state } = input.state
  void previousReopenedFromVersion
  return {
    ...state,
    attempt: 0,
    pendingStepRunId: undefined,
    ...(input.toVersion ? { reopenedFromVersion: input.toVersion } : {}),
    status: 'running',
    step: input.toStep,
    ...(input.userNotes ? { userNotes: input.userNotes } : {}),
    violations: [],
  }
}

export const markScriptStageNeedsRebase = (state: ScriptStageMachineState): ScriptStageMachineState =>
  state.status === 'idle' || state.status === 'awaiting_gate'
    ? state
    : { ...state, pendingStepRunId: undefined, status: 'needs_rebase' }

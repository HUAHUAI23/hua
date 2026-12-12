import * as uiMessages from '@mina/i18n/messages'
import type { ScriptStageRun,ScriptValidationRunRecord } from '@mina/contracts/modules/screenwriting';
import { checkPauseExplanation,type CheckLocale } from './check-presentation';

export interface CheckpointConfirmationState {
  detail?: 'full' | 'progress' | undefined
  stageRun: ScriptStageRun; stale: boolean
  current?: ScriptValidationRunRecord | null
}

export function canSubmitCheckpoint(state: CheckpointConfirmationState | undefined): boolean {
  const run = state?.stageRun
  return Boolean(state?.detail !== 'progress' && run?.status === 'awaiting_checkpoint' && run.pendingStepRunId
    && run.allowedActions?.includes(state?.stale ? 'revalidate' : 'confirm'))
}

/** Confirm exactly the draft the author reviewed, after checking its current revision. */
export async function submitCheckpointConfirmation(state: CheckpointConfirmationState | undefined, actions: {
  revalidate(run: ScriptStageRun): Promise<CheckpointConfirmationState>
  confirm(run: ScriptStageRun): Promise<unknown>
}): Promise<boolean> {
  if (!state || !canSubmitCheckpoint(state)) return false
  const checked = state.stale ? await actions.revalidate(state.stageRun) : state
  const sameDraft = !checked.stale && checked.stageRun.id === state.stageRun.id && checked.stageRun.step === state.stageRun.step
    && checked.stageRun.cursorFrom === state.stageRun.cursorFrom && checked.stageRun.cursorTo === state.stageRun.cursorTo
    && checked.stageRun.pendingStepRunId === state.stageRun.pendingStepRunId
  if (!sameDraft || !canSubmitCheckpoint(checked)) return false
  await actions.confirm(checked.stageRun)
  return true
}

export function checkpointConfirmationExplanation(state: CheckpointConfirmationState | undefined, locale: CheckLocale): string {
  if (!state) return uiMessages.ui_loading_draft_state({}, { locale })
  if (state.detail === 'progress') return uiMessages.ui_generating_the_draft({}, { locale })
  if (state.stale) return uiMessages.ui_the_draft_changed_confirmation_will_verify_its_latest_revision({}, { locale })
  if (state.stageRun.pauseReason === 'human_checkpoint') return canSubmitCheckpoint(state) ? ''
    : uiMessages.ui_check_that_the_step_s_documents_are_saved_and({}, { locale })
  return checkPauseExplanation(state.stageRun.pauseReason, locale)
}

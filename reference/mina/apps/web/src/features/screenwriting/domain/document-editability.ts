import type { ScriptStageRunStatus } from '@mina/contracts/modules/screenwriting';

/** Stage `running` also means ready for the next step; actual workers hold the editing lock. */
export function canEditStageDocument(input: { status: ScriptStageRunStatus; working: boolean; transitioning: boolean }) {
  return !input.working && !input.transitioning
    && ['idle', 'awaiting_gate', 'running', 'awaiting_checkpoint', 'blocked', 'stage_done', 'needs_rebase'].includes(input.status)
}

import * as uiMessages from '@mina/i18n/messages'
import { ArrowRight, Check, Download, Loader2, RotateCcw } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ScriptStageRunStatus } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { type CheckLocale } from '../domain/check-presentation'
import { primaryActionFor } from '../domain/session-presentation'
import type { ScriptConfirmTarget } from '../domain/stage-config'

interface StageActionBarProps {
  tools?: ReactNode
  retryAction?: ReactNode
  notice?: string
  canRetry?: boolean
  retryLabel?: string
  /** Secondary when retrying is unlikely to help; the recovery card then carries the real fix. */
  retryEmphasis?: 'primary' | 'secondary'
  canRecoverCandidate?: boolean
  canConfirm?: boolean
  checkBeforeConfirm?: boolean
  pauseExplanation?: string
  rebaseBlocker?: string
  nextRecoveryTitle?: string
  attempt: number
  busy: boolean
  canExport: boolean
  canHandoff: boolean
  /** Opens this script's production with the import ready; pending while the production is prepared. */
  onHandoff(): void
  handingOff?: boolean
  confirmTarget: ScriptConfirmTarget
  currentStepTitle: string
  /** The deliverable is beside the session, so the help can point at it. */
  documentOpen: boolean
  episodeCount: string
  errorText?: string
  hasBlockingViolations: boolean
  onConfirm(): void
  onEpisodeCount(value: string): void
  onExport(): void
  onGate(totalEpisodes: number): void
  onReopen(): void
  /** Episodes this completed stage has not adopted yet, e.g. after episodes were added. */
  pendingEpisodes?: number | undefined
  onExtend?(): void
  onRetry(): void
  onRun(): void
  /** The cursor's episodes wait for the stage this one follows: write them there first, or go ahead without. */
  upstreamWait?: { title: string; episodes: readonly number[]; onOpen(): void; onProceed(): void } | undefined
  /** Confirming moves to episodes the followed stage has not adopted: named so the author is not surprised it waits. */
  nextWaitsFor?: string | undefined
  /** The episode confirming moves to. */
  nextEpisode?: number | undefined
  nextStepTitle: string
  running: boolean
  status: ScriptStageRunStatus
  step: number
  stageTitle: string
  totalSteps: number
}

// One bar at the foot of the stage, the way the production workbench does it:
// what is happening on the left, the single action that moves the stage forward
// on the right. Nothing here floats over the transcript.
const barClassName = 'flex min-h-14 min-w-0 flex-none flex-wrap items-center gap-x-3 gap-y-2 py-2 border-t border-border bg-background px-3 [&>button]:shrink-0 [&>button]:max-w-full [&>button]:whitespace-normal [&>button]:h-auto [&>button]:min-h-9 [&>button]:text-left'

export function StageActionBar({
  tools,
  retryAction,
  notice,
  canRetry = false,
  retryLabel,
  retryEmphasis = 'primary',
  canRecoverCandidate = false,
  canConfirm = true,
  checkBeforeConfirm = false,
  pauseExplanation,
  rebaseBlocker,
  nextRecoveryTitle,
  attempt,
  busy,
  canExport,
  canHandoff,
  onHandoff,
  handingOff = false,
  confirmTarget,
  currentStepTitle,
  documentOpen,
  episodeCount,
  errorText,
  hasBlockingViolations,
  onConfirm,
  onEpisodeCount,
  onExport,
  onGate,
  onReopen,
  onRetry,
  onRun,
  nextStepTitle,
  running,
  status,
  step,
  stageTitle,
  totalSteps,
  pendingEpisodes = 0,
  onExtend,
  upstreamWait,
  nextWaitsFor,
  nextEpisode,
}: StageActionBarProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const action = primaryActionFor(status)
  const count = Number(episodeCount)
  const gateValid = Number.isInteger(count) && count >= 1 && count <= 10_000
  const waiting = action === 'run' && !running && !canRecoverCandidate && !canRetry ? upstreamWait : undefined

  return (
    <footer className={barClassName} role="toolbar" aria-label={uiMessages.ui_stage_toolbar({}, { locale })}>
      {tools ? <div className="flex shrink-0 items-center gap-1">{tools}</div> : null}
      <p className="min-w-32 flex-1 text-xs text-muted-foreground" title={errorText || notice || pauseExplanation}
        role={errorText ? 'alert' : notice ? 'status' : undefined}>
        {errorText
          ? <span className="text-destructive">{errorText}</span>
          : running ? m.script_workbench_running_hint() : status === 'needs_rebase' && rebaseBlocker
            ? uiMessages.ui_finish_first_confirmation_automatically_continues_through_the_affected_stages({ value1: rebaseBlocker }, { locale })
            : waiting ? m.script_upstream_waiting({ episodes: waiting.episodes.join('、'), title: waiting.title })
            : notice || pauseExplanation || (status === 'stage_done' && pendingEpisodes && onExtend ? m.script_stage_continue_new_help()
              : helpText(m, status, step, totalSteps, running, documentOpen, hasBlockingViolations, locale))}
        {attempt && !running ? ` · ${m.script_workbench_attempt({ attempt: attempt + 1 })}` : ''}
      </p>
      {retryAction}

      {action === 'gate' ? (
        <form className="flex items-center gap-2" onSubmit={(event) => {
          event.preventDefault()
          if (gateValid) onGate(count)
        }}>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {m.script_workbench_total_episodes()}
            <Input
              className="h-8 w-20"
              inputMode="numeric"
              max={10_000}
              min={1}
              onChange={(event) => onEpisodeCount(event.target.value)}
              step={1}
              type="number"
              value={episodeCount}
            />
          </label>
          <Button disabled={!gateValid || busy} type="submit">{m.script_workbench_unlock()}</Button>
        </form>
      ) : null}

      {canExport ? (
        <Button disabled={busy} onClick={onExport} size="sm" variant="ghost">
          <Download aria-hidden="true" />
          {m.script_workbench_export()}
        </Button>
      ) : null}
      {action === 'reopen' || status === 'blocked' ? (
        <Button disabled={busy || Boolean(rebaseBlocker)} onClick={onReopen} size="sm" variant={status === 'needs_rebase' ? 'default' : 'ghost'}>
          <RotateCcw aria-hidden="true" />
          {status === 'needs_rebase' ? uiMessages.ui_continue_writing({}, { locale }) : m.script_workbench_reopen()}
        </Button>
      ) : null}

      {status === 'stage_done' && pendingEpisodes && onExtend ? (
        <Button disabled={busy} onClick={onExtend}>{m.script_stage_continue_new({ count: pendingEpisodes })}</Button>
      ) : null}
      {waiting ? <>
        <Button disabled={busy} onClick={waiting.onProceed} size="sm" variant="ghost">{m.script_upstream_proceed()}</Button>
        <Button disabled={busy} onClick={waiting.onOpen}>{m.script_upstream_open({ title: waiting.title })}<ArrowRight aria-hidden="true" /></Button>
      </> : null}
      {action === 'run' && !canRecoverCandidate && !canRetry && !waiting ? (
        <Button disabled={busy} onClick={onRun}>
          {running ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
          {running
            ? m.script_workbench_running_named({ step: currentStepTitle })
            : m.script_workbench_run_named({ step: currentStepTitle })}
        </Button>
      ) : null}
      {canRecoverCandidate ? <Button disabled={busy} onClick={onRun}>
        {uiMessages.ui_recover_generated_draft({}, { locale })}
      </Button> : null}
      {canRetry && !canRecoverCandidate ? <Button disabled={busy} onClick={onRetry} {...(retryEmphasis === 'secondary' ? { variant: 'outline' as const } : {})}>{retryLabel || uiMessages.ui_retry_current_step({}, { locale })}</Button> : null}
      {action === 'confirm' && !canRecoverCandidate && !canRetry ? (
        <Button disabled={busy || !canConfirm} onClick={onConfirm}>
          {checkBeforeConfirm ? uiMessages.ui_check_then({}, { locale }) : null}
          {confirmTarget === 'stage' ? <Check aria-hidden="true" /> : null}
          {confirmTarget === 'stage'
            ? nextRecoveryTitle ? uiMessages.ui_confirm_and_continue({ value1: nextRecoveryTitle }, { locale }) : m.script_workbench_confirm_stage_named({ stage: stageTitle })
            : nextWaitsFor && confirmTarget === 'next_episode'
              ? m.script_workbench_confirm_next_waits({ title: nextWaitsFor })
              : confirmTarget === 'next_episode'
                ? nextEpisode ? m.script_workbench_confirm_write_episode({ episode: nextEpisode }) : m.script_workbench_confirm_next_episode_named({ step: nextStepTitle })
                : m.script_workbench_confirm_and_run_named({ step: nextStepTitle })}
        </Button>
      ) : null}
      {/* A finished script's way forward is production, so it takes the primary place. */}
      {canHandoff ? (
        <Button disabled={busy || handingOff} onClick={onHandoff}>
          {handingOff ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
          {m.script_workbench_handoff()}
          <ArrowRight aria-hidden="true" />
        </Button>
      ) : null}
    </footer>
  )
}

function helpText(
  m: ReturnType<typeof useMessages>,
  status: ScriptStageRunStatus,
  step: number,
  totalSteps: number,
  running: boolean,
  documentOpen: boolean,
  hasBlockingViolations: boolean,
  locale: CheckLocale,
) {
  if (running) return m.script_workbench_running_hint()
  if (status === 'idle') return m.script_workbench_action_start_help()
  if (status === 'awaiting_gate') return m.script_workbench_gate_body()
  if (hasBlockingViolations && status === 'awaiting_checkpoint') {
    return uiMessages.ui_complete_missing_deliverables_or_resolve_version_conflicts_to_continue({}, { locale })
  }
  if (status === 'awaiting_checkpoint') {
    return documentOpen
      ? m.script_workbench_action_review_help({ step, total: totalSteps })
      : m.script_workbench_action_review_closed({ step, total: totalSteps })
  }
  if (status === 'blocked') return uiMessages.ui_execution_paused_review_the_problem_then_revise_or_reopen({}, { locale })
  if (status === 'needs_rebase') return uiMessages.ui_earlier_manuscripts_are_ready_continue_writing_from_step_1({}, { locale })
  if (status === 'stage_done') return m.script_workbench_action_done_help()
  return m.script_workbench_action_run_help({ step })
}

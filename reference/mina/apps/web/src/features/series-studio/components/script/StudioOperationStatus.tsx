import { useEffect, useState } from 'react'
import { Check, Circle, Loader2, Pause, TriangleAlert } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import type { StudioOperation, StudioRun } from '@mina/contracts/modules/series/studio'
import type { AgentRunTimeline } from '../../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { useMessages } from '../../../../app/i18n-provider'
import { StageActionError } from '../StageActionError'
import { stageActionRecovery } from '../../domain/stage-action-error'

/** One timeline combines live step events and durable recovery controls. */
export function StudioOperationStatus({ operation, run: suppliedRun, timeline, batchId, label, pending, onUpdate, onCancel }: {
  operation?: StudioOperation; run?: StudioRun; timeline?: AgentRunTimeline; batchId?: string; label?: string; pending: boolean;
  onUpdate(id: string, action: 'pause' | 'resume' | 'retry' | 'cancel'): void; onCancel(run: StudioRun): void;
}) {
  const m = useMessages()
  const [now, setNow] = useState(Date.now())
  const current = operation?.items.find(item => batchId ? item.batchId === batchId : ['running', 'failed', 'queued'].includes(item.state))
  // Retrying clears the operation's run ID; the last failed run is then history.
  const run = current && current.runId !== suppliedRun?.id && (current.state === 'queued' || current.runId) ? undefined : suppliedRun
  const busy = Boolean(run && ['queued', 'running', 'retry_wait'].includes(run.status))
  const failed = run?.status === 'failed' || current?.state === 'failed'
  const failure = { code: current?.errorCode ?? run?.errorCode, params: current?.errorParams ?? run?.errorParams,
    cause: run ? { code: run.errorCode, params: run.errorParams } : undefined }
  const recovery = stageActionRecovery(failure)
  const waiting = !run || run.status === 'queued' || current?.state === 'queued'
  const paused = operation?.state === 'paused' && waiting
  const overdue = Boolean(busy && run?.deadlineAt && now >= Date.parse(run.deadlineAt))
  useEffect(() => { if (!busy || overdue) return; const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer) }, [busy, overdue])
  if (!operation && !run) return null
  const steps = run ? timeline?.steps ?? [] : []
  const applying = run?.kind === 'breakdown'
  const phase = steps.some(step => step.stepId === 'document.persist') ? 3
    : steps.some(step => step.stepId === 'document.validate' || step.stepId === 'chain.repair' || step.stepId === 'breakdown.apply') ? 2
      : steps.some(step => step.kind === 'llm') || (!waiting && !steps.length) ? 1 : 0
  const phases = [
    [
        m.agent_progress_read_source(),
        m.ui_your_source_is_saved()
    ],
    [
        applying ? m.ui_check_episode_plan() : m.ui_identify_episode_boundaries(), applying ? m.ui_use_the_confirmed_arrangement() : m.ui_find_episode_cuts_using_your_splitting_rules()
    ],
    [
        applying ? m.ui_create_episodes() : m.ui_arrange_episode_text(),
        m.ui_preserve_the_original_dialogue_and_story()
    ],
    [
        applying ? m.ui_save_episodes() : m.agent_progress_save_draft(), applying ? m.ui_continue_to_episode_production() : m.ui_review_adjust_or_confirm_when_ready()
    ]
]
  const title = failed ? (m.ui_processing_interrupted()) : overdue ? (m.ui_processing_timed_out())
    : paused ? (m.ui_queue_paused()) : waiting ? m.studio_waiting() : m.studio_working({ label: current?.label ?? label ?? '' })
  const startedAt = run ? run.startedAt ? Date.parse(run.startedAt) : timeline?.steps[0]?.startedAt : undefined
  const seconds = startedAt === undefined ? undefined : Math.max(0, Math.floor((Math.min(busy ? now : timeline?.updatedAt ?? (run ? Date.parse(run.lastHeartbeatAt) : now), run?.deadlineAt ? Date.parse(run.deadlineAt) : now) - startedAt) / 1000))
  const stopped = failed || overdue || paused
  return <section data-testid="studio-split-progress" aria-label={title} className="overflow-hidden rounded-lg border border-border bg-background">
    <header className="flex items-center gap-3 px-5 pt-4 text-sm">
      <span className="font-medium">{title}</span>
      {seconds !== undefined ? <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{m.studio_elapsed({ seconds })}</span> : null}
    </header>
    <ol aria-label={m.agent_progress_label()} className="px-5 pb-1 pt-5">
      {phases.map(([name, detail], index) => {
        const complete = !waiting && index < phase
        const active = !waiting && index === phase
        const Icon = complete ? Check : active && stopped ? TriangleAlert : active ? Loader2 : paused && index === 0 ? Pause : Circle
        return <li key={name} aria-current={active ? 'step' : undefined} data-step-state={complete ? 'complete' : active ? stopped ? 'interrupted' : 'active' : 'waiting'} className="relative flex min-h-12 gap-3 pb-4 last:min-h-0">
          {index < phases.length - 1 ? <span aria-hidden className={`absolute bottom-0 left-[9px] top-5 w-px ${complete ? 'bg-primary/25' : 'bg-border'}`} /> : null}
          <span className={`relative z-10 flex size-5 shrink-0 items-center justify-center rounded-full ${complete ? 'bg-primary/10 text-primary' : active ? stopped ? 'bg-warning/10 text-warning' : 'bg-primary/10 text-primary' : 'bg-background text-muted-foreground/50'}`}><Icon aria-hidden className={`${active && !stopped ? 'animate-spin' : ''} ${complete || active ? 'size-3' : 'size-2'}`} /></span>
          <div className="min-w-0 pt-px"><p className={`text-xs leading-4 ${active ? 'font-medium text-foreground' : complete ? 'text-foreground/75' : 'text-muted-foreground'}`}>{name}</p>
            {active ? <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{detail}</p> : null}
          </div>
        </li>
      })}
    </ol>
    {failed ? <StageActionError className="px-5 pb-3" error={failure} prominentRecovery /> : null}
    {overdue ? <p role="status" className="px-5 pb-3 text-xs leading-5 text-warning">{m.studio_deadline_wait()}</p> : null}
    {run?.status === 'retry_wait' ? <p role="status" className="px-5 pb-3 text-xs text-muted-foreground">{m.ui_retrying_your_saved_source_is_safe()}</p> : null}
    {operation && operation.items.length > 1 ? <details className="mx-5 mb-3 text-xs">
      <summary className="cursor-pointer py-1 text-muted-foreground">{m.studio_queue_progress({ done: operation.items.filter(item => item.state === 'succeeded').length, total: operation.items.length })}</summary>
      <ul className="mt-2 grid gap-2 border-l border-border pl-3">{operation.items.map(item => <li key={item.index} className="flex gap-3"><span>{item.label}</span><span className="ml-auto text-muted-foreground">{({ queued: m.ui_status_queued(), running: m.ui_status_running(), succeeded: m.ui_status_succeeded(), failed: m.ui_status_failed(), cancelled: m.ui_status_cancelled() })[item.state]}</span></li>)}</ul>
    </details> : null}
    <footer className="flex flex-wrap items-center gap-2 border-t border-border-subtle px-4 py-2">
      <span className="mr-auto text-xs text-muted-foreground">{m.ui_source_saved_return_anytime()}</span>
      {operation?.state === 'failed' ? <Button size="sm" variant={recovery ? 'outline' : 'default'} disabled={pending} onClick={() => onUpdate(operation.id, 'retry')}>{m.studio_retry()}</Button> : null}
      {operation?.state === 'paused' ? <Button size="sm" disabled={pending} onClick={() => onUpdate(operation.id, 'resume')}>{m.studio_resume()}</Button> : null}
      {busy && run ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => onCancel(run)}>{m.studio_cancel_run()}</Button> : null}
      {operation && operation.items.length > 1 && (operation.state === 'queued' || operation.state === 'running') ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => onUpdate(operation.id, 'pause')}>{m.studio_pause()}</Button> : null}
      {operation && operation.state !== 'succeeded' && operation.state !== 'cancelled' && (operation.items.length > 1 || !busy) ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => onUpdate(operation.id, 'cancel')}>{m.studio_cancel_queue()}</Button> : null}
    </footer>
  </section>
}

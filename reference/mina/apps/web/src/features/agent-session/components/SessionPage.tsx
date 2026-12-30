import { useEffect, useRef, useState } from 'react'
import { Navigate, Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Sheet, SheetContent, SheetTitle } from '@mina/ui/components/sheet'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'

import { apiErrorMessageKeyByCode } from '@mina/i18n'
import { useMessages } from '../../../app/i18n-provider'
import { isConnectionConfigurationError } from '../../../lib/connection-configuration-error'
import { messageByKey } from '../../agent-plaza/domain/agent-copy'
import { sessionNotice, workspacePanel } from '../domain/panel-registry'
import { PlanStrip } from './PlanStrip'
import { toolUnavailable } from '../../agent-plaza/domain/tool-policy'
import { DecisionDock } from './DecisionDock'
import { SessionComposer } from './SessionComposer'
import { SessionProvider, useSessionController } from './session-context'
import { SessionHeader, sessionPacks } from './SessionHeader'
import { SessionReceipts } from './SessionReceipts'
import { SessionTranscript } from './SessionTranscript'
import { WorkspacePanel } from './WorkspacePanel'

const isCompact = (): boolean => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches

/** One open session (docs/design/agent-plaza/05 §3): the conversation, and the workspace beside it. */
export function SessionPage({ sessionId }: { sessionId: string }) {
  return <SessionProvider key={sessionId} id={sessionId}><SessionView /></SessionProvider>
}

function SessionView() {
  const m = useMessages()
  const c = useSessionController()
  const [text, setText] = useState('')
  const imageInput = useRef<HTMLInputElement>(null)
  const [unknownResolution, setUnknownResolution] = useState<{ callId: string; outcome: 'succeeded' | 'not_executed' }>()
  const [unknownResolutionNote, setUnknownResolutionNote] = useState('')
  const [compact, setCompact] = useState(isCompact)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)')
    const listener = () => setCompact(query.matches)
    query.addEventListener('change', listener)
    return () => query.removeEventListener('change', listener)
  }, [])
  const session = c.session
  const panels = (session?.artifacts ?? []).filter(artifact => workspacePanel(artifact.panel))
  const editPanel = session?.agentKey === 'editroom' ? panels.find(artifact => artifact.kind === 'edit') : undefined
  const hasWorkspace = Boolean(editPanel) || panels.some(artifact => artifact.exists)
  // The workspace opens by itself the first time there is something in it; after that the person decides.
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (opened || !hasWorkspace || compact) return
    setOpened(true)
    c.openPanel(editPanel?.panel ?? panels.find(artifact => artifact.exists)?.panel)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the first appearance of a workspace opens it.
  }, [hasWorkspace, compact, opened])
  // The tab title carries what is waiting, for a session left in the background.
  useEffect(() => {
    if (!session) return
    const previous = document.title
    document.title = `${session.openGates ? `(${session.openGates}) ` : ''}${session.title ?? m.agent_session_untitled()}`
    return () => { document.title = previous }
  }, [m, session])

  if(session?.agentKey==='editroom')return <Navigate replace to="/editroom/$roomId" params={{roomId:session.id}}/>
  if (c.missing) return <div className="grid h-dvh place-items-center bg-background p-6 text-foreground">
    <div className="grid justify-items-center gap-3 text-center">
      <p className="m-0 text-sm text-muted-foreground">{m.agent_session_missing()}</p>
      <Button asChild size="sm" variant="outline"><Link to="/agents"><ArrowLeft />{m.agent_back_to_plaza()}</Link></Button>
    </div>
  </div>

  const openGates = (session?.gates ?? []).filter(gate => gate.status === 'open')
  const unavailable = toolUnavailable(m, session?.toolPolicy)
  const running = session?.status === 'running' || Boolean(c.generating)
  const runningJobs = (session?.jobs ?? []).filter(job => job.status === 'running')
  const inFlight = (session?.executionPlans ?? []).filter(plan => plan.status === 'committed' && plan.settled < plan.quote.total)
  const activeJobs = session?.activeJobs ?? runningJobs.length
  const nextCheckAt = session?.objective?.waitingFor?.jobs
    .map(job => job.nextCheckAt).filter((value): value is string => Boolean(value)).sort()[0]
    ?? session?.objective?.waitingFor?.nextWakeAt
  const nextCheckTime = nextCheckAt ? new Date(nextCheckAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }) : undefined
  const paused = session?.status === 'paused' || session?.workStatus === 'paused'
  const stopStatus = session?.workMode === 'task' && ['reconciling', 'stalled', 'blocked', 'failed'].includes(session.workStatus)
    ? session.workStatus : undefined
  const unknownModelUsage = session?.objective?.waitingFor?.modelUsage
  const stopCode = session?.objective?.stopDetail?.code ?? (session?.workStopReason && /^[A-Z][A-Z0-9_]+$/.test(session.workStopReason) ? session.workStopReason : undefined)
  const unknownOutcomes = session?.objective?.waitingFor?.unknownOutcomes ?? []
  const selectedUnknown = unknownOutcomes.find(item => item.callId === unknownResolution?.callId)
  const showPanel = Boolean(c.panel) && panels.length > 0

  return <div className="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground">
    <SessionHeader canOpenPanel={panels.length > 0 && hasWorkspace} />
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {c.loading ? <div className="grid flex-1 place-items-center"><Spinner className="size-5 text-muted-foreground" /></div> : <SessionTranscript />}
        <div className="flex-none pb-4">
          {/* The same column as the transcript, so the composer's edges line up with what is said above it. */}
          <div className="mx-auto grid w-full max-w-[680px] gap-1.5 px-4">
            {session ? <SessionReceipts session={session} inFlight={inFlight} paused={paused} stop={() => c.stop(true)} open={c.openPanel} /> : null}
            {c.endedGoal === 'cancelled' ? <p role="status" className="m-0 text-xs text-foreground-secondary">{m.api_error_agent_objective_cancelled()}</p>
              : !c.endedGoal && (paused || stopStatus) ? <div className="flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-1.5 text-xs text-foreground-secondary" role="status">
              <div className="min-w-0">
                <p className="m-0">{paused ? m.agent_status_paused() : stopStatus === 'reconciling' ? m.agent_status_reconciling() : stopStatus === 'blocked' ? m.agent_status_blocked() : stopStatus === 'failed' ? m.agent_status_failed() : m.agent_status_stalled()}</p>
                {stopStatus === 'blocked' && session?.workStopReason
                  ? <p className="m-0 mt-0.5 break-words">{session.workStopReason}</p>
                  : stopStatus === 'reconciling' ? <p className="m-0 mt-0.5">{m.agent_stop_reason_reconciling({ count: session?.objective?.waitingFor?.unknownOutcomes?.length ?? 1 })}</p>
                  : stopStatus === 'stalled' ? <p className="m-0 mt-0.5">{m.agent_stop_reason_no_progress()}</p>
                    : stopStatus === 'failed' ? <p className="m-0 mt-0.5 break-words">{stopCode ? stopCodeText(m, stopCode) : m.agent_stop_reason_failed()}</p> : null}
              </div>
              {stopCode && isConnectionConfigurationError(stopCode) ? <Button asChild size="xs" variant="link" className="h-auto flex-none p-0 text-xs"><Link to="/account/ai-credentials">{m.agent_stop_open_connections()}</Link></Button> : null}
              {stopStatus !== 'reconciling' || paused ? <Button size="xs" variant="link" disabled={c.resuming} className="h-auto flex-none p-0 text-xs" onClick={() => void c.update(paused ? { paused: false } : { resume: true })}>{m.agent_session_resume()}</Button> : null}
            </div> : null}
            {session?.objective?.retryAt && !paused ? <RetryCountdown at={session.objective.retryAt} onCancel={() => c.stop(false)} /> : null}
            {unknownModelUsage?.unknownCalls ? <div className="grid gap-0.5 rounded-md bg-muted px-3 py-2 text-xs text-foreground-secondary" role="status">
              <p className="m-0">{m.agent_model_usage_unknown({ count: unknownModelUsage.unknownCalls, credits: unknownModelUsage.reservedCredits })}</p>
              {unknownModelUsage.unpricedCalls ? <p className="m-0">{m.agent_model_usage_unpriced({ count: unknownModelUsage.unpricedCalls })}</p> : null}
            </div> : null}
            {unknownOutcomes.length ? <section aria-label={m.agent_unknown_reconcile_title({ count: unknownOutcomes.length })} className="grid max-h-56 gap-2 overflow-y-auto rounded-md border border-border p-2">
              <p className="m-0 text-xs font-medium text-foreground">{m.agent_unknown_reconcile_title({ count: unknownOutcomes.length })}</p>
              {unknownOutcomes.map(item => <div key={item.callId} className="grid gap-1 border-t border-border/70 pt-2 first:border-0 first:pt-0">
                <p className="m-0 break-words text-xs text-foreground-secondary">{item.tool}: {item.summary}</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => { setUnknownResolution({ callId: item.callId, outcome: 'succeeded' }); setUnknownResolutionNote('') }}>{m.agent_unknown_confirm_succeeded()}</Button>
                  <Button size="xs" variant="outline" onClick={() => { setUnknownResolution({ callId: item.callId, outcome: 'not_executed' }); setUnknownResolutionNote('') }}>{m.agent_unknown_confirm_not_executed()}</Button>
                </div>
              </div>)}
            </section> : null}
            {session ? sessionPacks(session).map(pack => {
              const Notice = sessionNotice(pack)
              return Notice ? <Notice key={pack} session={session} onEstimate={c.estimate} onAct={c.act} openPanel={panel => c.openPanel(panel)} /> : null
            }) : null}
            {unavailable.length ? <div role="status" className="max-h-20 overflow-y-auto rounded-md bg-muted px-3 py-1.5 text-xs leading-5 text-foreground-secondary">
              {unavailable.map(line => <p className="m-0 break-words" key={line}>{line}</p>)}
            </div> : null}
            <DecisionDock gates={openGates} onAttachImage={() => imageInput.current?.click()} />
            <PlanStrip trailing={!running && activeJobs > 0 ? <span className="flex min-w-0 items-center gap-2" role="status">
              <span className="min-w-0 truncate" title={runningJobs.map(job => `${job.title}: ${job.progress.done} / ${job.progress.total}`).join('\n')}>
                {runningJobs.length === 1
                  ? m.agent_job_progress({ title: runningJobs[0]!.title, done: runningJobs[0]!.progress.done, failed: runningJobs[0]!.progress.failed, total: runningJobs[0]!.progress.total })
                  : m.agent_jobs_running({ count: activeJobs })}
                {nextCheckTime ? ` · ${m.agent_waiting_next_check({ time: `${nextCheckTime} UTC` })}` : ''}
              </span>
              <Button size="xs" variant="link" className="h-auto flex-none p-0 text-xs text-muted-foreground" onClick={() => c.stop(true)}>{m.agent_jobs_cancel()}</Button>
            </span> : undefined} />
            <SessionComposer imageInput={imageInput} threadId={session?.threadId} running={running && !openGates.length} text={text} onTextChange={setText}
              placeholder={openGates.some(gate => gate.kind === 'review') ? m.agent_composer_review_placeholder()
                : openGates.length ? m.agent_composer_decision_placeholder() : m.agent_composer_placeholder()}
              selection={c.selection} onRemoveSelection={c.unpoint} onSubmit={c.send}
              onStop={running ? () => c.stop(false) : undefined} />
          </div>
        </div>
      </div>
      {showPanel && !compact ? <WorkspacePanel className={editPanel ? 'order-first w-[65%] min-w-[24rem] flex-none' : 'w-[46%] max-w-[52rem] min-w-[24rem] flex-none'} /> : null}
    </div>
    <Sheet open={showPanel && compact} onOpenChange={open => { if (!open) c.openPanel(undefined) }}>
      <SheetContent side="bottom" showCloseButton={false} className="h-[85dvh] gap-0 p-0 lg:hidden">
        <SheetTitle className="sr-only">{m.agent_workspace_label()}</SheetTitle>
        <WorkspacePanel className="h-full" />
      </SheetContent>
    </Sheet>
    <AlertDialog open={Boolean(unknownResolution)} onOpenChange={open => { if (!open) setUnknownResolution(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{unknownResolution?.outcome === 'succeeded' ? m.agent_unknown_confirm_succeeded() : m.agent_unknown_confirm_not_executed()}</AlertDialogTitle>
          <AlertDialogDescription>{m.agent_unknown_reconcile_body()}</AlertDialogDescription>
        </AlertDialogHeader>
        {selectedUnknown ? <p className="m-0 break-words text-sm text-foreground-secondary">{selectedUnknown.tool}: {selectedUnknown.summary}</p> : null}
        <Textarea value={unknownResolutionNote} aria-label={m.agent_unknown_reconcile_note()} placeholder={m.agent_unknown_reconcile_note_placeholder()}
          className="min-h-20 resize-y" onChange={event => setUnknownResolutionNote(event.target.value)} />
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={unknownResolutionNote.trim().length < 3 || !unknownResolution} onClick={event => {
            event.preventDefault()
            if (!unknownResolution || unknownResolutionNote.trim().length < 3) return
            void c.reconcileUnknown(unknownResolution.callId, { outcome: unknownResolution.outcome, note: unknownResolutionNote.trim() })
              .then(resolved => { if (resolved) setUnknownResolution(undefined) })
          }}>{unknownResolution?.outcome === 'succeeded' ? m.agent_unknown_confirm_succeeded() : m.agent_unknown_confirm_not_executed()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

/** What a stop code means, in the person's words; an unknown code shows the general failure text. */
const stopCodeText = (m: ReturnType<typeof useMessages>, code: string): string => {
  if (code === 'AI_PROVIDER_UNAVAILABLE') return m.agent_stop_reason_unavailable()
  const key = (apiErrorMessageKeyByCode as Record<string, string | undefined>)[code]
  return key ? messageByKey(m, key) : m.agent_stop_reason_failed()
}

/** A passing model-service fault: the task tries once more at `at`; the person may stop it instead. */
function RetryCountdown({ at, onCancel }: { at: string; onCancel(): void }) {
  const m = useMessages()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const seconds = Math.max(0, Math.ceil((new Date(at).getTime() - now) / 1000))
  // Long past its time, the retry is not coming from here: say nothing rather than "retrying".
  if (now - new Date(at).getTime() > 90_000) return null
  return <div className="flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-1.5 text-xs text-foreground-secondary" role="status">
    <p className="m-0">{seconds ? m.agent_retry_countdown({ seconds }) : m.agent_retry_now()}</p>
    <Button size="xs" variant="link" className="h-auto flex-none p-0 text-xs" onClick={onCancel}>{m.common_cancel()}</Button>
  </div>
}

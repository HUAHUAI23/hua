import * as uiMessages from '@mina/i18n/messages'
/**
 * 剧本步骤的可审计工作过程：只展示真实运行事件，并按需复制持久化模型调用。
 */
import { useEffect,useMemo,useRef,useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ModelCallProgressSchema } from '@mina/contracts/schemas/model-call'
import { ScriptContextMissSchema, ScriptContextUseSchema } from '@mina/contracts/modules/screenwriting'
import { Check,ChevronRight,Copy } from 'lucide-react'
import type {
ScriptLlmTraceCall,
ScriptRunEvent,
ScriptStepRun,
} from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { copyTextToClipboard } from '../../../lib/clipboard'
import { TokenUsage } from '../../../components/usage/TokenUsage'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { ModelCallProgress } from '../../../components/ai/ModelCallProgress'
import { ExpiredDiagnosticsNotice, ExpiredRequestNotice } from '../../../components/ai/ExpiredRequestNotice'
import { getErrorMessage } from '../../../lib/http'

type CopyState = 'idle' | 'copied' | 'failed'

/** Public auxiliary status must terminate even when process details are hidden. */
export function scriptCastPhaseLabel(phase: unknown, zh: boolean): string | undefined {
  const options = { locale: zh ? 'zh-Hans' as const : 'en' as const }
  switch (phase) {
    case 'cast_started': return uiMessages.ui_collecting_characters_2({}, options)
    case 'cast_completed': return uiMessages.script_cast_completed({}, options)
    case 'cast_failed': return uiMessages.ui_character_collection_unavailable_draft_retained({}, options)
    case 'cast_obsolete': return uiMessages.ui_draft_changed_older_character_results_discarded({}, options)
    default: return undefined
  }
}

export function filterScriptRunEvents(
  events: readonly ScriptRunEvent[],
  stepRunId: string,
): ScriptRunEvent[] {
  return events
    .filter((event) => event.payload.stepRunId === stepRunId)
    .sort((left, right) => left.sequence - right.sequence)
}

/** 同一次请求的执行重试使用连续尝试编号，将它们还原为一条工作过程。 */
export function collectScriptStepAttempts(
  stepRuns: readonly ScriptStepRun[],
  terminal: ScriptStepRun,
): ScriptStepRun[] {
  const candidates = stepRuns
    .filter((run) => run.stageRunId === terminal.stageRunId
      && run.stage === terminal.stage
      && run.step === terminal.step
      && run.cursorFrom === terminal.cursorFrom
      && run.cursorTo === terminal.cursorTo)
    .sort((left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime())
  let index = candidates.findIndex((run) => run.id === terminal.id)
  if (index < 0) return [terminal]
  const attempts = [terminal]
  for (let expected = terminal.attempt - 1; expected >= 0; expected -= 1) {
    index -= 1
    const previous = candidates[index]
    if (!previous || previous.attempt !== expected) break
    attempts.unshift(previous)
  }
  return attempts
}

export function scriptWorkProcessCopyText(input: {
  titles?: readonly string[]
  calls: readonly ScriptLlmTraceCall[]
  events: readonly ScriptRunEvent[]
  runs: readonly ScriptStepRun[]
  scriptId: string
}): string {
  if (input.runs.some(run => run.detailsVisible !== true)) return (input.titles ?? input.events.map(event => String(event.payload.stepTitle ?? '')).filter(Boolean)).join('\n')
  return JSON.stringify({
    type: 'mina.script_workbench.work_log',
    version: 1,
    copiedAt: new Date().toISOString(),
    scriptId: input.scriptId,
    stepRuns: input.runs,
    events: input.events,
    llmCalls: input.calls,
  }, null, 2)
}

const formatDuration = (milliseconds: number): string => {
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(milliseconds < 10_000 ? 1 : 0)}s`
  const minutes = Math.floor(milliseconds / 60_000)
  const seconds = Math.round((milliseconds % 60_000) / 1000)
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}


const payloadStrings = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((item): item is string => typeof item === 'string')
  : []
const payloadObjects = (value: unknown): Array<Record<string, unknown>> => Array.isArray(value)
  ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
  : []
const payloadNumber = (value: unknown): number => typeof value === 'number' ? value : 0
const payloadString = (value: unknown): string => typeof value === 'string' ? value : ''

export function ScriptWorkProcess({ events, run, running, scriptId, stepRuns }: {
  events: readonly ScriptRunEvent[]
  run: ScriptStepRun
  running: boolean
  scriptId: string
  stepRuns: readonly ScriptStepRun[]
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const cancel = useMutation({ mutationFn: () => screenwritingClient.stages.cancel(scriptId, run.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: screenwritingKeys.script(scriptId) }) })
  const zh = useI18n().locale === 'zh-Hans'
  const [expanded, setExpanded] = useState(running)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [requestDetailsExpired, setRequestDetailsExpired] = useState(false)
  const [diagnosticDetailsExpired, setDiagnosticDetailsExpired] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const resetTimer = useRef<number | undefined>(undefined)
  const attempts = useMemo(() => collectScriptStepAttempts(stepRuns, run), [run, stepRuns])
  const stepEvents = useMemo(() => attempts
    .flatMap((attempt) => filterScriptRunEvents(events, attempt.id))
    .sort((left, right) => left.sequence - right.sequence), [attempts, events])
  const processEvents = useMemo(() => stepEvents.filter(event => event.payload.phase !== 'model_progress'), [stepEvents])

  const detailsVisible = attempts.every(attempt => attempt.detailsVisible === true)
  const liveProgress = useMemo(() => {
    const calls = new Map<string, Record<string, unknown>>()
    for (const event of stepEvents) {
      if (event.payload.stepRunId !== run.id || event.payload.phase !== 'model_progress') continue
      const parsed = ModelCallProgressSchema.safeParse(event.payload)
      if (!parsed.success || !parsed.data.modelCallId) continue
      if (parsed.data.modelCallFinished) calls.delete(parsed.data.modelCallId)
      else calls.set(parsed.data.modelCallId, parsed.data)
    }
    return [...calls.entries()]
  }, [stepEvents, run.id])
  const castEvent = processEvents.filter(event => String(event.payload.phase ?? '').startsWith('cast_')).at(-1)
  const replyEvent = processEvents.filter(event => String(event.payload.phase ?? '').startsWith('reply_')).at(-1)
  const working = running || (liveProgress.length > 0 && replyEvent?.payload.phase === 'reply_started')
    || (castEvent?.payload.phase === 'cast_started' && now - new Date(castEvent.createdAt).getTime() < 120_000)

  useEffect(() => {
    setExpanded(working)
  }, [run.id, working])

  useEffect(() => {
    setRequestDetailsExpired(false)
    setDiagnosticDetailsExpired(false)
  }, [run.id])

  useEffect(() => {
    if (!expanded || !detailsVisible || working) return
    let active = true
    void Promise.all(attempts.map((attempt) => screenwritingClient.stages.trace(scriptId, attempt.id)))
      .then(traces => {
        if (!active) return
        setRequestDetailsExpired(traces.some(trace => trace.items.some(call => Boolean(call.requestDetailsExpiredAt))))
        setDiagnosticDetailsExpired(traces.some(trace => trace.items.some(call => Boolean(call.diagnosticDetailsExpiredAt))))
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [attempts, detailsVisible, expanded, scriptId, working])

  useEffect(() => {
    if (!working) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [working])

  useEffect(() => () => {
    if (resetTimer.current) window.clearTimeout(resetTimer.current)
  }, [])

  const eventLabel = (event: ScriptRunEvent | undefined): string => {
    const stepTitle = payloadString(event?.payload.stepTitle) || m.script_workbench_step_label({ number: run.step })
    if (!detailsVisible) {
      const phase = event?.payload.phase
      const label = event?.type === 'step.started' ? (uiMessages.ui_started({}, { locale: zh ? "zh-Hans" : "en" }))
        : event?.type === 'step.validated' ? (uiMessages.ui_checked({}, { locale: zh ? "zh-Hans" : "en" }))
        : event?.type === 'step.proposed' ? (uiMessages.ui_completed({}, { locale: zh ? "zh-Hans" : "en" }))
        : event?.type === 'step.blocked' || event?.type === 'step.interrupted' || phase === 'target_failed' ? (uiMessages.ui_interrupted({}, { locale: zh ? "zh-Hans" : "en" }))
        : phase === 'validating' ? (uiMessages.ui_checking({}, { locale: zh ? "zh-Hans" : "en" }))
        : phase === 'reply_started' ? (uiMessages.ui_preparing_reply({}, { locale: zh ? "zh-Hans" : "en" }))
        : phase === 'reply_completed' ? (uiMessages.ui_completed({}, { locale: zh ? "zh-Hans" : "en" }))
        : phase === 'reply_failed' ? (uiMessages.script_reply_unavailable({}, { locale: zh ? "zh-Hans" : "en" }))
        : phase === 'routing_started' ? m.script_work_process_routing_started_hidden()
        : phase === 'routing_completed' ? m.script_work_process_routing_completed_hidden()
        : phase === 'routing_failed' ? m.script_work_process_routing_failed()
        : scriptCastPhaseLabel(phase, zh) ?? uiMessages.ui_generating({}, { locale: zh ? "zh-Hans" : "en" })
      return `${stepTitle} · ${label}`
    }
    const moduleKeys = payloadStrings(event?.payload.moduleKeys)
    const names = event?.payload.moduleNames && typeof event.payload.moduleNames === 'object' ? event.payload.moduleNames as Record<string, unknown> : {}
    // Authors know modules by name; a key is only shown for a run recorded before names were kept.
    const moduleLabels = moduleKeys.map(key => typeof names[key] === 'string' ? names[key] as string : key)
    const outputs = payloadObjects(event?.payload.outputs)
    const targetNames = outputs.map((output) => payloadString(output.title) || payloadString(output.sectionId)).filter(Boolean)
    switch (event?.type) {
      case 'step.started': return m.script_workbench_work_process_started_named({
        modules: moduleLabels.join(m.script_list_separator()) || '—',
        reads: payloadObjects(event.payload.readSections).length,
        step: stepTitle,
      })
      case 'step.delta': return event.payload.phase === 'routing_started'
        ? m.script_work_process_routing_started({ names: payloadStrings(event.payload.candidates).join(m.script_list_separator()) })
        : event.payload.phase === 'routing_completed' || event.payload.phase === 'routing_failed'
        ? routingLabel(m, event.payload)
        : event.payload.phase === 'cast_started' ? (uiMessages.ui_collecting_characters_from_this_draft({}, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'cast_completed' ? (uiMessages.ui_updated_character_profiles({ value1: payloadNumber(event.payload.count) }, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'cast_failed' ? (uiMessages.ui_character_collection_unavailable_draft_retained({}, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'cast_obsolete' ? (uiMessages.ui_draft_changed_older_character_results_discarded({}, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'reply_started' ? (uiMessages.ui_preparing_the_reply({}, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'reply_completed' ? (uiMessages.script_reply_ready({}, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'reply_failed' ? (uiMessages.script_reply_unavailable({}, { locale: zh ? "zh-Hans" : "en" })) : event.payload.phase === 'target_started'
        ? (uiMessages.ui_writing({ value1: event.payload.episodeNumber ? `第 ${event.payload.episodeNumber} 集` : '本步稿件', value2: event.payload.episodeNumber ? `episode ${event.payload.episodeNumber}` : 'this draft' }, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'target_failed' ? (uiMessages.ui_interrupted_completed_drafts_retained({ value1: event.payload.episodeNumber ? `第 ${event.payload.episodeNumber} 集` : '稿件', value2: event.payload.episodeNumber ? `Episode ${event.payload.episodeNumber}` : 'Draft' }, { locale: zh ? "zh-Hans" : "en" }))
        : event.payload.phase === 'target_completed' && event.payload.reused ? (uiMessages.ui_reused({ value1: event.payload.episodeNumber ? `第 ${event.payload.episodeNumber} 集` : '已完成稿件', value2: event.payload.episodeNumber ? `episode ${event.payload.episodeNumber}` : 'completed draft' }, { locale: zh ? "zh-Hans" : "en" }))
        : typeof event.payload.totalTargets === 'number'
        ? m.script_workbench_generation_progress({ completed: payloadNumber(event.payload.completedTargets), total: payloadNumber(event.payload.totalTargets) })
        : event.payload.phase === 'validating'
        ? m.script_workbench_work_process_validating_named({ step: stepTitle })
        : m.script_workbench_work_process_generating_named({ targets: targetNames.join('、') || stepTitle })
      case 'step.validated': return m.script_workbench_work_process_validated_named({
        blocks: payloadNumber(event.payload.blockCount),
        checks: payloadStrings(event.payload.contractKeys).length,
        warnings: payloadNumber(event.payload.warningCount),
      })
      case 'step.blocked': return m.script_workbench_work_process_blocked()
      case 'step.proposed': return targetNames.length
        ? m.script_workbench_work_process_proposed_named({ targets: targetNames.join('、') })
        : m.script_workbench_work_process_proposed()
      case 'step.interrupted': return m.script_workbench_work_process_interrupted()
      default: return m.script_workbench_work_process()
    }
  }
  const latestEvent = processEvents.at(-1)
  const usedSources = stepEvents.flatMap(event => Array.isArray(event.payload.contextSources) ? event.payload.contextSources.flatMap(source => {
    const parsed = ScriptContextUseSchema.safeParse(source)
    return parsed.success ? [parsed.data] : []
  }) : [])
  // What the step asked to read but had nothing adopted for, once per reference across retries.
  const missedSources = [...new Map(stepEvents.flatMap(event => Array.isArray(event.payload.contextMisses) ? event.payload.contextMisses.flatMap(miss => {
    const parsed = ScriptContextMissSchema.safeParse(miss)
    return parsed.success ? [[`${parsed.data.stage}:${parsed.data.step ?? ''}:${parsed.data.episodeNumber ?? ''}`, parsed.data] as const] : []
  }) : [])).values()]
  const configuredStepTitle = payloadString(stepEvents.find((event) => event.type === 'step.started')?.payload.stepTitle)
    || m.script_workbench_step_label({ number: run.step })
  const failed = run.status === 'failed' || latestEvent?.type === 'step.blocked'
  const title = working
    ? eventLabel(latestEvent) === m.script_workbench_work_process()
      ? m.script_workbench_running_step({ step: run.step })
      : eventLabel(latestEvent)
    : run.errorCode === 'SCRIPT_STEP_CANCELLED' ? m.chat_error_run_cancelled() : failed
      ? m.script_workbench_work_process_failed_named({ step: configuredStepTitle })
      : m.script_workbench_work_process_complete_named({ step: configuredStepTitle })
  const startedAt = new Date(attempts[0]?.startedAt ?? run.startedAt).getTime()
  const finishedAt = run.finishedAt ? new Date(run.finishedAt).getTime() : undefined
  const elapsed = Math.max(0, (working ? now : Math.max(finishedAt ?? startedAt, latestEvent ? new Date(latestEvent.createdAt).getTime() : startedAt)) - startedAt)
  const promptTokens = attempts.reduce((sum, attempt) => sum + (attempt.promptTokens ?? 0), 0)
  const completionTokens = attempts.reduce((sum, attempt) => sum + (attempt.completionTokens ?? 0), 0)
  const cachedTokens = attempts.reduce((sum, attempt) => sum + (attempt.cachedTokens ?? 0), 0)
  const totalTokens = promptTokens + completionTokens
  const copyLabel = copyState === 'copied'
    ? m.script_workbench_work_process_copied()
    : copyState === 'failed'
      ? m.script_workbench_work_process_copy_failed()
      : m.script_workbench_work_process_copy()

  const copyProcess = async () => {
    try {
      const traces = detailsVisible ? await Promise.all(attempts.map((attempt) => screenwritingClient.stages.trace(scriptId, attempt.id))) : []
      setRequestDetailsExpired(traces.some(trace => trace.items.some(call => Boolean(call.requestDetailsExpiredAt))))
      setDiagnosticDetailsExpired(traces.some(trace => trace.items.some(call => Boolean(call.diagnosticDetailsExpiredAt))))
      await copyTextToClipboard(scriptWorkProcessCopyText({
        titles: processEvents.length ? processEvents.map(eventLabel) : [title],
        calls: traces.flatMap((trace) => trace.items),
        events: stepEvents,
        runs: attempts,
        scriptId,
      }))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    if (resetTimer.current) window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => setCopyState('idle'), 2000)
  }

  return <section className="grid gap-1 text-xs leading-5 text-muted-foreground" data-script-work-process={run.id}>
    {working ? <div className="grid gap-1" data-script-model-progress>
      {liveProgress.map(([id, data]) => <ModelCallProgress key={id} data={data} now={now} />)}
      {run.status === 'running' ? <Button className="justify-self-start" size="xs" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
        {cancel.isPending ? m.ai_progress_cancelling() : m.ai_progress_cancel()}
      </Button> : null}
      {cancel.error ? <p className="text-destructive" role="alert">{getErrorMessage(cancel.error, m.workflow_canvas_agent_message_failed())}</p> : null}
    </div> : null}
    <div className="group/work-process -mx-1 flex min-w-0 items-center gap-1">
      <Button variant="ghost"
        aria-expanded={expanded}
        className="h-auto min-w-0 flex-1 justify-start gap-1.5 rounded-sm px-1 py-1 text-left text-xs font-normal hover:bg-accent"
        onClick={() => setExpanded((value) => !value)}
        type="button"
      >
        <ChevronRight aria-hidden="true" className={cn('size-3 flex-none transition-transform', expanded && 'rotate-90')} />
        <span aria-hidden="true" className="relative flex size-1.5 flex-none">
          {working ? <span className="absolute inset-0 animate-ping rounded-full bg-foreground/40" /> : null}
          <span className={cn('relative size-1.5 rounded-full', failed ? 'bg-destructive' : working ? 'bg-foreground/70' : 'bg-border')} />
        </span>
        <span className="min-w-0 truncate text-foreground-secondary">{title}</span>
        {detailsVisible ? <span className="min-w-0 truncate text-foreground-quaternary">
          {m.script_workbench_work_process_events({ count: processEvents.length })} · {formatDuration(elapsed)}
        </span> : null}
        {/* The cost is visible to every author; the method details above it may not be. */}
        <TokenUsage total={totalTokens} input={promptTokens} output={completionTokens} cached={cachedTokens} />
      </Button>
      <Button
        aria-label={m.script_workbench_work_process_copy()}
        className="size-6 flex-none px-0 opacity-0 transition-opacity group-hover/work-process:opacity-100 focus-visible:opacity-100 [&_svg]:size-3.5"
        onClick={copyProcess}
        size="icon-sm"
        title={copyLabel}
        type="button"
        variant="ghost"
      >
        {copyState === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
    </div>
    {expanded ? <ol className="ml-2.5 grid gap-1 border-l border-border py-1 pl-3.5">
      {(processEvents.length ? processEvents : [undefined]).map((event, index) => {
        const active = working && index === Math.max(processEvents.length - 1, 0)
        return <li className="flex min-w-0 items-center gap-2" key={event?.id ?? 'pending'}>
          <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', active ? 'animate-pulse bg-foreground/70' : 'bg-border')} />
          <span className="min-w-0 flex-1 whitespace-normal">{event ? eventLabel(event) : working ? m.script_workbench_running_named({ step: configuredStepTitle }) : title}</span>
          {event && detailsVisible ? <time className="ml-auto flex-none tabular-nums text-foreground-quaternary" dateTime={event.createdAt}>
            {new Date(event.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </time> : null}
        </li>
      })}
    </ol> : null}
    {requestDetailsExpired ? <ExpiredRequestNotice m={m} /> : null}
    {diagnosticDetailsExpired ? <ExpiredDiagnosticsNotice m={m} /> : null}
    {expanded ? <ScriptRunMethods runs={attempts} scriptId={scriptId} /> : null}
    {expanded && usedSources.length ? <div className="ml-2.5 border-l border-border py-1 pl-3.5">
      <p className="font-medium">{uiMessages.ui_manuscripts_used({}, { locale: zh ? "zh-Hans" : "en" })}</p>
      <ul className="mt-1 space-y-1">{usedSources.map((source, index) => <li key={`${source.documentId}:${source.version}:${source.purpose}:${index}`} className="break-words">
        {source.title} · v{source.version} · {uiMessages.ui_stage({ value1: source.stage }, { locale: zh ? "zh-Hans" : "en" })}{source.step ? (uiMessages.ui_step_3({ value1: source.step }, { locale: zh ? "zh-Hans" : "en" })) : ''} · {source.purpose === 'base' ? (uiMessages.ui_writing_base({}, { locale: zh ? "zh-Hans" : "en" })) : (uiMessages.ui_reference({}, { locale: zh ? "zh-Hans" : "en" }))}
      </li>)}</ul>
    </div> : null}
    {expanded && missedSources.length ? <div className="ml-2.5 border-l border-border py-1 pl-3.5">
      <p className="font-medium">{m.script_work_process_missing()}</p>
      <ul className="mt-1 space-y-1">{missedSources.map(miss => <li key={`${miss.stage}:${miss.step ?? ''}:${miss.episodeNumber ?? ''}`} className="break-words">
        {miss.title}{miss.episodeNumber ? ` · ${uiMessages.ui_episode({ value1: miss.episodeNumber }, { locale: zh ? 'zh-Hans' : 'en' })}` : ''}
      </li>)}</ul>
    </div> : null}
  </section>
}

type Messages = ReturnType<typeof useMessages>

const decisionLine = (m: Messages, decision: Record<string, unknown>): string => {
  const name = payloadString(decision.name)
  const reason = payloadString(decision.reason)
  const line = decision.activate === true
    ? reason ? m.script_work_process_routing_loaded({ name, reason }) : m.script_work_process_routing_loaded_plain({ name })
    : reason ? m.script_work_process_routing_skipped({ name, reason }) : m.script_work_process_routing_skipped_plain({ name })
  return typeof decision.episodeNumber === 'number' ? m.script_work_process_routing_episode({ episode: decision.episodeNumber, line }) : line
}

/** One line for a routing verdict: which on-demand modules joined, and why. */
export const routingLabel = (m: Messages, payload: Record<string, unknown>): string => {
  if (payload.status === 'failed') return m.script_work_process_routing_failed()
  const decisions = payloadObjects(payload.decisions)
  const loaded = decisions.filter(decision => decision.activate === true)
  const summary = loaded.length ? loaded.map(decision => decisionLine(m, decision)).join(m.script_list_separator()) : m.script_work_process_routing_none()
  return payload.status === 'reused' ? m.script_work_process_routing_reused({ summary }) : m.script_work_process_routing_completed({ summary })
}

/**
 * The modules the step ran with, by name: fixed ones, and on-demand ones with
 * the router's verdict and reason. A method whose details are hidden shows
 * only how many modules it used.
 */
function ScriptRunMethods({ runs, scriptId }: { runs: readonly ScriptStepRun[]; scriptId: string }) {
  const m = useMessages()
  const run = runs.at(-1)
  // An older turn's verdicts are left out of the polled step list and read once, when it is expanded.
  const omitted = Boolean(run?.routingOmitted && run.detailsVisible === true)
  const loaded = useQuery({
    enabled: omitted,
    queryKey: screenwritingKeys.stepRouting(run?.id ?? ''),
    queryFn: ({ signal }) => screenwritingClient.stages.routing(scriptId, run!.id, signal),
    staleTime: Infinity,
  })
  if (!run) return null
  if (run.detailsVisible !== true) {
    const count = run.moduleCount ?? 0
    return count ? <p className="ml-2.5 border-l border-border py-1 pl-3.5">{m.script_work_process_modules_hidden({ count })}</p> : null
  }
  if (omitted && !loaded.data) return loaded.isPending
    ? <p role="status" className="ml-2.5 border-l border-border py-1 pl-3.5 text-muted-foreground">{m.ui_loading()}</p>
    : null
  const routing = omitted ? loaded.data?.item ?? undefined : run.routing
  const routed = new Set((routing?.decisions ?? []).map(decision => decision.key))
  const fixed = run.moduleKeys.filter(key => !routed.has(key))
  if (!fixed.length && !routing) return null
  const nameOf = (key: string) => run.moduleNames?.[key] ?? key
  return <div className="ml-2.5 border-l border-border py-1 pl-3.5" data-script-run-methods>
    <p className="font-medium">{m.script_work_process_methods()}</p>
    <ul className="mt-1 space-y-1">
      {fixed.map(key => <li key={key} className="break-words">{m.script_work_process_method_line({ line: nameOf(key), participation: m.script_step_module_always() })}</li>)}
      {routing?.status === 'failed' ? <li className="text-destructive">{m.script_work_process_routing_failed()}</li> : null}
      {(routing?.decisions ?? []).map((decision, index) => <li key={`${decision.key}:${decision.episodeNumber ?? 0}:${index}`} className={cn('break-words', !decision.activate && 'text-foreground-quaternary')}>
        {m.script_work_process_method_line({ line: decisionLine(m, decision), participation: m.script_step_module_on_demand() })}
      </li>)}
    </ul>
  </div>
}

import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import type { AgentLlmCall, AgentMessageTraceResponse } from '@mina/contracts/modules/agent/llm-trace'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { getChatMessageTrace } from '../api/chat-client'
import { copyTextToClipboard } from '../../../chat-core/domain/clipboard'
import { TokenUsage } from '../../../../components/usage/TokenUsage'
import { ExpiredDiagnosticsNotice, ExpiredRequestNotice } from '../../../../components/ai/ExpiredRequestNotice'
import { timelineTokenUsage } from '../domain/timeline-usage'
import { agentChainTitle, assetOperationLabel } from '../domain/agent-chain-label'
import { stepLabel } from '../plan/step-labels'
import { stepStatusLabel } from '../domain/step-status'
import { isRunFailureStep, type AgentRunStepSnapshot, type AgentRunTimeline as AgentRunTimelineModel } from '../plan/run-timeline-store'

type CopyState = 'idle' | 'copied' | 'failed'
type StepTone = 'apply' | 'chain' | 'compile' | 'failed' | 'llm' | 'persist'

interface BatchProgress {
  active: number
  completed: number
  concurrency?: number
  total: number
}

/** `1.2s` / `0.4s` / `1m05s` for a millisecond span. */
const formatDuration = (ms: number): string => {
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  }
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}

type RunDotState = 'complete' | 'failed' | 'running'

/**
 * The one-line progress affordance: a running step pulses, a finished one is a flat
 * hairline dot. Kept to two 6px layers so the pulse costs nothing on a long thread.
 */
function RunStatusDot({ running, state }: { running?: boolean; state: RunDotState }) {
  if (running || state === 'running') {
    return (
      <span aria-hidden className="relative flex size-1.5 flex-none">
        <span className="absolute inset-0 animate-ping rounded-full bg-foreground/40" />
        <span className="relative size-1.5 rounded-full bg-foreground/70" />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={cn(
        'size-1.5 flex-none rounded-full',
        state === 'failed' ? 'bg-destructive' : 'bg-border',
      )}
    />
  )
}

const compactTokens = (total: number): string =>
  total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total)

const formatStepDataValue = (value: string | number | boolean | null): string =>
  value === null ? 'null' : String(value)

const dataEntries = (data: AgentRunStepSnapshot['data']): Array<[string, string]> =>
  Object.entries(data ?? {})
    .filter(([key, value]) => !['detailsVisible', 'promptSource'].includes(key) && value !== null && value !== undefined)
    .map(([key, value]) => [key, formatStepDataValue(value)])

const callMatchesStep = (call: AgentLlmCall, step: AgentRunStepSnapshot): boolean =>
  call.stepId === step.stepId || call.stepId.startsWith(`${step.stepId}.`)

const formatTraceMessages = (call: AgentLlmCall): string =>
  call.requestMessages
    .map((message) => `[${message.role}]\n${message.parts
      .map((part) => part.text ?? `<${part.type}${part.note ? `: ${part.note}` : ''}>`)
      .join('\n')}`)
    .join('\n\n')


const numericStepData = (step: AgentRunStepSnapshot, key: string): number | undefined => {
  const value = step.data?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const batchProgress = (steps: AgentRunStepSnapshot[]): BatchProgress | undefined => {
  let total = 0
  let concurrency: number | undefined
  const items = new Map<number, { running: boolean; settled: boolean }>()
  for (const step of steps) {
    const index = numericStepData(step, 'index')
    const stepTotal = numericStepData(step, 'total')
    const stepConcurrency = numericStepData(step, 'concurrency')
    if (stepTotal !== undefined) {
      total = Math.max(total, stepTotal)
    }
    if (stepConcurrency !== undefined) {
      concurrency = Math.max(concurrency ?? 0, stepConcurrency)
    }
    if (index === undefined) {
      continue
    }
    const item = items.get(index) ?? { running: false, settled: false }
    item.running = item.running || step.state === 'running'
    item.settled = item.settled || step.state === 'complete' || step.state === 'failed'
    items.set(index, item)
  }
  if (total <= 0) {
    return undefined
  }
  return {
    active: [...items.values()].filter((item) => item.running).length,
    completed: [...items.values()].filter((item) => item.settled && !item.running).length,
    ...(concurrency !== undefined ? { concurrency } : {}),
    total,
  }
}

/** Re-render on an interval while a run is live so durations tick. */
const useTick = (active: boolean, intervalMs = 1000): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [active, intervalMs])
  return now
}

export const timelineCopyText = ({
  labels,
  timeline,
  trace,
}: {
  labels: string[]
  timeline: AgentRunTimelineModel
  trace?: AgentMessageTraceResponse | undefined
}): string =>
  timeline.steps.some(step => step.data?.detailsVisible !== true) ? labels.join('\n') : JSON.stringify({
    type: 'mina.agent_chat.work_log',
    version: 1,
    copiedAt: new Date().toISOString(),
    ...(trace ? { debug: trace.debug } : {}),
    threadId: timeline.threadId,
    messageId: timeline.messageId,
    runId: timeline.runId,
    steps: timeline.steps.map((step, index) => ({
      label: labels[index] ?? step.stepId,
      stepId: step.stepId,
      kind: step.kind,
      state: step.state,
      sequence: step.sequence,
      eventSequence: step.lastEventSequence,
      startedAt: new Date(step.startedAt).toISOString(),
      ...(step.finishedAt ? { finishedAt: new Date(step.finishedAt).toISOString() } : {}),
      ...(step.preview ? { preview: step.preview } : {}),
      ...(step.data ? { data: step.data } : {}),
      ...(trace
        ? { llmCalls: trace.items.filter((call) => callMatchesStep(call, step)) }
        : {}),
    })),
  }, null, 2)

interface AgentRunTimelineProps {
  /** A surface-specific summary; steps, usage and trace behavior stay shared. */
  label?: string
  /** false drops the token breakdown tooltip from the summary row. */
  usageHint?: boolean
  chainKey?: string | undefined
  timeline: AgentRunTimelineModel
}

/**
 * Inline work log for task-oriented agent runs. Pure text chains can
 * keep the transcript clean; structured chains get an expandable,
 * copyable vertical trace attached to the assistant message it belongs to.
 */
export function AgentRunTimeline({ chainKey, timeline, label, usageHint = true }: AgentRunTimelineProps) {
  const m = useMessages()
  const detailsVisible = timeline.steps.every(step => step.data?.detailsVisible === true)
  const running = timeline.steps.some((step) => step.state === 'running')
  const failed = timeline.steps.some(isRunFailureStep)
  const [expanded, setExpanded] = useState(() => running)
  const [expandedStepIds, setExpandedStepIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const now = useTick(running)
  const traceQuery = useQuery({
    enabled: Boolean(detailsVisible && timeline.messageId && expanded && expandedStepIds.size > 0),
    queryFn: () => getChatMessageTrace(timeline.threadId, timeline.messageId ?? ''),
    queryKey: ['agent-chat', 'trace', timeline.threadId, timeline.messageId],
    refetchInterval: running ? 1200 : false,
    staleTime: running ? 0 : 10_000,
  })
  const traceCallsByStepId = useMemo(() => {
    const calls = traceQuery.data?.items ?? []
    return new Map(timeline.steps.map((step) => [
      step.stepId,
      calls.filter((call) => callMatchesStep(call, step)),
    ]))
  }, [timeline.steps, traceQuery.data?.items])

  useEffect(() => {
    if (running) {
      setExpanded(true)
      return
    }
    setExpanded(false)
    setExpandedStepIds(new Set<string>())
  }, [running])

  useEffect(() => {
    setExpandedStepIds((current) => {
      const stepIds = new Set(timeline.steps.map((step) => step.stepId))
      const next = new Set([...current].filter((stepId) => stepIds.has(stepId)))
      return next.size === current.size ? current : next
    })
  }, [timeline.steps])

  const labels = useMemo(() => timeline.steps.map((step) => stepLabel(m, step.stepId)), [m, timeline.steps])
  const activeStep = [...timeline.steps].reverse().find((step) => step.state === 'running')
  const startedAt = timeline.steps[0]?.startedAt ?? now
  const usage = timelineTokenUsage(timeline)
  const headState: RunDotState = running ? 'running' : failed ? 'failed' : 'complete'
  const operation = assetOperationLabel(m, timeline.steps)
  const headLabel = activeStep
    ? stepLabel(m, activeStep.stepId)
    : failed
      ? m.workflow_canvas_agent_timeline_failed()
      : operation ? `${m.workflow_canvas_agent_timeline_complete()} · ${operation}` : m.workflow_canvas_agent_timeline_complete()
  const completedCount = timeline.steps.filter((step) => step.state === 'complete').length
  const activeStepCount = timeline.steps.filter((step) => step.state === 'running').length
  const batch = batchProgress(timeline.steps)
  const progressParts = batch
    ? [
        m.workflow_canvas_agent_timeline_items({
          completed: Math.min(batch.completed, batch.total),
          total: batch.total,
        }),
        ...(batch.concurrency !== undefined
          ? [m.workflow_canvas_agent_timeline_concurrency({ count: batch.concurrency })]
          : []),
        ...(batch.active > 0
          ? [m.workflow_canvas_agent_timeline_active({ count: batch.active })]
          : []),
      ]
    : [
        `${completedCount}/${timeline.steps.length}`,
        ...(activeStepCount > 0 ? [m.workflow_canvas_agent_timeline_active({ count: activeStepCount })] : []),
      ]
  const progressLabel = [
    ...progressParts,
    formatDuration((running ? now : timeline.updatedAt) - startedAt),
  ].join(' · ')
  const copyLabel = copyState === 'copied'
    ? m.workflow_canvas_agent_trace_copied()
    : copyState === 'failed'
      ? m.workflow_canvas_agent_trace_copy_failed()
      : m.workflow_canvas_agent_timeline_copy()

  const copyTimeline = async () => {
    try {
      const trace = detailsVisible && timeline.messageId ? await getChatMessageTrace(timeline.threadId, timeline.messageId) : undefined
      await copyTextToClipboard(timelineCopyText({ labels, timeline, ...(trace ? { trace } : {}) }))
      setCopyState('copied')
      window.setTimeout(() => setCopyState('idle'), 1800)
    } catch {
      setCopyState('failed')
      window.setTimeout(() => setCopyState('idle'), 2400)
    }
  }

  if (timeline.steps.length === 0) {
    return null
  }

  return (
    <section
      className="mt-2 grid w-full gap-1 text-xs leading-5 text-muted-foreground"
      data-agent-chain-key={chainKey}
      data-agent-run-expanded={expanded ? 'true' : 'false'}
    >
      {chainKey && detailsVisible ? (
        <div className="flex min-w-0 items-center gap-1.5 px-1 text-micro text-foreground-quaternary">
          <span className="shrink-0">{m.workflow_canvas_agent_timeline_chain()}</span>
          <span className="min-w-0 truncate font-medium text-foreground-secondary">
            {agentChainTitle(m, chainKey)}
          </span>
          <code className="min-w-0 truncate font-mono text-foreground-quaternary">{chainKey}</code>
        </div>
      ) : null}
      {/* The summary row is the only collapse control: clicking it toggles the section and
          clears any per-step expansion, so a separate collapse-all button is redundant. */}
      <div className="group/run -mx-1 flex min-w-0 items-center gap-1">
        <button
          aria-expanded={expanded}
          aria-label={label}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 py-1 text-left transition-colors hover:bg-accent"
          onClick={() => {
            if (expanded) {
              setExpandedStepIds(new Set<string>())
            }
            setExpanded((value) => !value)
          }}
          type="button"
        >
          <ChevronRight
            aria-hidden
            className={cn('size-3 flex-none transition-transform', expanded && 'rotate-90')}
          />
          <RunStatusDot running={running} state={headState} />
          <span className="min-w-0 truncate">{label ?? headLabel}</span>
          {detailsVisible && progressLabel ? (
            <span className="min-w-0 truncate text-foreground-quaternary">{progressLabel}</span>
          ) : null}
          {/* The cost is visible to every author; the chain details above it may not be. */}
          <TokenUsage total={usage.total} input={usage.input} output={usage.output} hint={usageHint} />
        </button>
        <Button
          aria-label={m.workflow_canvas_agent_timeline_copy()}
          className="size-6 flex-none px-0 opacity-0 transition-opacity group-hover/run:opacity-100 focus-visible:opacity-100 [&_svg]:size-3.5"
          onClick={copyTimeline}
          size="icon-sm"
          title={copyLabel}
          type="button"
          variant="ghost"
        >
          {copyState === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
      {expanded ? (
        <div className="relative min-w-0">
          <ol className="relative mt-1 ml-2.5 grid gap-1.5 border-l border-border pl-3.5">
            {timeline.steps.map((step, index) => (
              <TimelineStep
                expanded={expandedStepIds.has(step.stepId)}
                key={step.stepId}
                label={labels[index] ?? step.stepId}
                now={now}
                onToggle={() => {
                  setExpandedStepIds((current) => {
                    const next = new Set(current)
                    if (next.has(step.stepId)) {
                      next.delete(step.stepId)
                    } else {
                      next.add(step.stepId)
                    }
                    return next
                  })
                }}
                step={step}
                traceCalls={traceCallsByStepId.get(step.stepId) ?? []}
                traceError={traceQuery.error}
                traceLoading={traceQuery.isFetching}
                traceReady={traceQuery.isSuccess}
              />
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  )
}

function stepTone(step: AgentRunStepSnapshot): StepTone {
  if (step.state === 'failed') {
    return 'failed'
  }
  // A tool step reads like any other chain step here.
  return step.kind === 'tool' ? 'chain' : step.kind
}

function TimelineStep({
  expanded,
  label,
  now,
  onToggle,
  step,
  traceCalls,
  traceError,
  traceLoading,
  traceReady,
}: {
  expanded: boolean
  label: string
  now: number
  onToggle: () => void
  step: AgentRunStepSnapshot
  traceCalls: AgentLlmCall[]
  traceError: Error | null
  traceLoading: boolean
  traceReady: boolean
}) {
  const m = useMessages()
  const running = step.state === 'running'
  const elapsed = (step.finishedAt ?? now) - step.startedAt
  const tokens = typeof step.data?.totalTokens === 'number' ? step.data.totalTokens : undefined
  const tone = stepTone(step)
  const details = dataEntries(step.data)
  const hasDetails = step.data?.detailsVisible === true && Boolean(step.preview || details.length > 0 || step.kind === 'llm' || traceCalls.length > 0)
  return (
    <li className="grid min-w-0 gap-1">
      <button
        aria-expanded={expanded}
        className="-mx-1 flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left transition-colors enabled:hover:bg-accent disabled:cursor-default"
        disabled={!hasDetails}
        onClick={onToggle}
        type="button"
      >
        <RunStatusDot state={tone === 'failed' ? 'failed' : running ? 'running' : 'complete'} />
        <span className="shrink-0 truncate text-foreground">{label}</span>
        {step.data?.detailsVisible === true ? <span className="min-w-0 truncate text-foreground-quaternary">{stepStatusLabel(step)}</span> : null}
        <span className="ml-auto flex flex-none items-center gap-2 tabular-nums text-foreground-quaternary">
          {step.data?.detailsVisible === true && tokens !== undefined ? <span>{m.workflow_canvas_agent_timeline_tokens({ count: compactTokens(tokens) })}</span> : null}
          {step.data?.detailsVisible === true ? <span>{formatDuration(elapsed)}</span> : null}
          {hasDetails ? (
            <ChevronDown
              aria-hidden
              className={cn('size-3 flex-none transition-transform', !expanded && '-rotate-90')}
            />
          ) : null}
        </span>
      </button>
      {expanded && hasDetails ? (
        <StepDetails
          details={details}
          elapsed={elapsed}
          step={step}
          traceCalls={traceCalls}
          traceError={traceError}
          traceLoading={traceLoading}
          traceReady={traceReady}
        />
      ) : null}
    </li>
  )
}

function StepDetails({
  details,
  elapsed,
  step,
  traceCalls,
  traceError,
  traceLoading,
  traceReady,
}: {
  details: Array<[string, string]>
  elapsed: number
  step: AgentRunStepSnapshot
  traceCalls: AgentLlmCall[]
  traceError: Error | null
  traceLoading: boolean
  traceReady: boolean
}) {
  const m = useMessages()
  const timingDetails = [
    [m.workflow_canvas_agent_timeline_duration(), formatDuration(elapsed)] as const,
    [m.workflow_canvas_agent_timeline_sequence(), String(step.sequence)] as const,
  ]
  return (
    <div className="grid min-w-0 gap-1.5 text-micro leading-5 text-muted-foreground">
      {step.preview ? (
        <div className="grid min-w-0 gap-0.5">
          <div className="text-micro font-medium uppercase tracking-normal text-foreground-quaternary">
            {m.workflow_canvas_agent_timeline_stream()}
          </div>
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-micro leading-4 text-foreground-secondary">
            {step.preview}
          </pre>
        </div>
      ) : null}
      {step.kind === 'llm' ? (
        <TraceDetails
          error={traceError}
          loading={traceLoading && traceCalls.length === 0}
          ready={traceReady}
          traceCalls={traceCalls}
        />
      ) : null}
      <dl className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
        {[...timingDetails, ...details].map(([key, value]) => (
          <div className="flex min-w-0 max-w-full gap-1" key={key}>
            <dt className="shrink-0 font-mono text-micro uppercase tracking-normal text-foreground-quaternary">
              {key}
            </dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words font-mono text-micro text-foreground-secondary" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function TraceDetails({
  error,
  loading,
  ready,
  traceCalls,
}: {
  error: Error | null
  loading: boolean
  ready: boolean
  traceCalls: AgentLlmCall[]
}) {
  const m = useMessages()
  if (error) {
    return (
      <div className="text-micro text-destructive">
        {getErrorMessage(error, m.workflow_canvas_agent_message_failed())}
      </div>
    )
  }
  if (loading) {
    return (
      <div className="text-micro text-foreground-quaternary">
        {m.workflow_canvas_agent_timeline_trace_loading()}
      </div>
    )
  }
  if (ready && traceCalls.length === 0) {
    return (
      <div className="text-micro text-foreground-quaternary">
        {m.workflow_canvas_agent_timeline_trace_empty()}
      </div>
    )
  }
  if (traceCalls.length === 0) {
    return null
  }
  return (
    <div className="grid min-w-0 gap-2">
      {traceCalls.map((call) => (
        <TraceCallDetails call={call} key={call.id} />
      ))}
    </div>
  )
}

export function TraceCallDetails({ call }: { call: AgentLlmCall }) {
  const m = useMessages()
  const tokenText = call.inputTokens !== undefined || call.outputTokens !== undefined
    ? m.workflow_canvas_agent_trace_tokens({
        input: call.inputTokens ?? 0,
        output: call.outputTokens ?? 0,
      })
    : undefined
  const meta = [
    call.purpose,
    call.modelId,
    call.attempt > 1 ? `attempt ${call.attempt}` : undefined,
    tokenText,
    m.workflow_canvas_agent_trace_duration({ ms: call.durationMs }),
  ].filter(Boolean).join(' / ')
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="min-w-0 whitespace-pre-wrap break-words font-mono text-micro text-foreground-quaternary">
        {call.stepId} / {meta}
      </div>
      {call.errorCode ? (
        <div className="text-micro text-destructive">
          {m.workflow_canvas_agent_trace_failed({ message: call.errorMessage ?? call.errorCode })}
        </div>
      ) : null}
      {call.diagnosticDetailsExpiredAt ? <ExpiredDiagnosticsNotice m={m} /> : null}
      {call.requestDetailsExpiredAt ? <ExpiredRequestNotice m={m} /> : <>
      <TraceTextSection defaultOpen title={m.workflow_canvas_agent_trace_system()}>
        {call.requestSystem}
      </TraceTextSection>
      <TraceTextSection defaultOpen title={m.workflow_canvas_agent_trace_messages()}>
        {formatTraceMessages(call)}
      </TraceTextSection>
      </>}
      <TraceTextSection defaultOpen title={m.workflow_canvas_agent_trace_response()}>
        {call.responseText}
      </TraceTextSection>
    </div>
  )
}

function TraceTextSection({
  children,
  defaultOpen,
  title,
}: {
  children: string
  defaultOpen?: boolean
  title: string
}) {
  return (
    <details className="group grid min-w-0 gap-1" open={defaultOpen}>
      <summary className="flex cursor-pointer select-none items-center gap-1 text-micro font-medium uppercase tracking-normal text-foreground-quaternary">
        <ChevronDown aria-hidden className="size-3 flex-none transition-transform group-open:rotate-180" />
        {title}
      </summary>
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-micro leading-4 text-foreground-secondary">
        {children || '-'}
      </pre>
    </details>
  )
}

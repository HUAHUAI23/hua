import { useEffect, useState } from 'react'
import type { AgentGate, AgentJob } from '@mina/contracts/modules/agent-kernel'
import { ArrowUpRight, Check, CircleHelp, Loader, Minus, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { credits, messageByKey } from '../../agent-plaza/domain/agent-copy'
import { reviewPreview, workspacePanel } from '../domain/panel-registry'
import { useSessionController } from './session-context'

const cardClassName = 'grid min-w-0 gap-2.5 rounded-md border border-border bg-background p-3.5'
const rowClassName = 'flex min-h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground'

/** An event the system states: quiet, one line. */
export function NoticeRow({ text }: { text: string }) {
  return <p className={cn(rowClassName, 'm-0')}><span aria-hidden="true" className="size-1 flex-none rounded-full bg-border" /><span className="min-w-0 truncate">{text}</span></p>
}

/** A produced artifact, as a quiet link that opens its panel. A version that has since been replaced recedes. */
export function ArtifactChip({ pack, artifact, version, label, current }: { pack: string; artifact: string; version?: number | undefined; label?: string | undefined; current: boolean }) {
  const { messages: m } = useI18n()
  const c = useSessionController()
  const summary = c.session?.artifacts.find(entry => entry.pack === pack && entry.kind === artifact)
  const title = label ?? (summary ? messageByKey(m, summary.titleMessageKey) : artifact)
  const hasPanel = Boolean(summary && workspacePanel(summary.panel))
  return <button type="button" disabled={!hasPanel} aria-label={`${m.agent_artifact_open()} ${title}`} onClick={() => summary && c.openPanel(summary.panel)}
    className={cn('group inline-flex h-6 min-w-0 flex-none items-center gap-1 rounded-sm text-xs focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
      current ? 'text-foreground-secondary enabled:hover:text-foreground' : 'text-muted-foreground')}>
    <span className="min-w-0 truncate underline decoration-foreground-faint underline-offset-2 group-enabled:group-hover:decoration-foreground">{title}</span>
    {version !== undefined ? <span className="flex-none text-muted-foreground tabular-nums">v{version}</span> : null}
    {hasPanel ? <ArrowUpRight aria-hidden="true" className="size-3 flex-none text-muted-foreground" /> : null}
  </button>
}

const two = (value: number): string => String(value).padStart(2, '0')
/** `m:ss`, and `h:mm:ss` once it has been an hour. */
export const clock = (seconds: number): string => seconds >= 3600
  ? `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`
  : `${Math.floor(seconds / 60)}:${two(seconds % 60)}`

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [])
  return <span className="flex-none tabular-nums">{clock(Math.max(0, Math.round((now - Date.parse(since)) / 1000)))}</span>
}

/**
 * Background work. Running: one row with how long it has been going, and a count with a thin bar
 * only when it is made of several pieces. Over: a mark and its name; why something failed is
 * the agent's to say, in the reply that follows.
 */
export function JobRow({ jobId }: { jobId: string }) {
  const { messages: m } = useI18n()
  const job = useSessionController().job(jobId)
  if (!job) return null
  const { done, failed, total } = job.progress
  if (job.status !== 'running') return <SettledJob job={job} />
  const several = total > 1
  return <div className="grid min-w-0 gap-1.5 py-0.5" aria-live="polite">
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <Loader aria-hidden="true" className="size-3.5 flex-none animate-spin text-muted-foreground motion-reduce:animate-none" />
      <span className="min-w-0 truncate text-foreground">{job.title}</span>
      <span className="flex min-w-0 flex-none items-center gap-2 text-xs text-muted-foreground">
        {several ? <span className="tabular-nums">{done + failed}/{total}</span> : null}
        <Elapsed since={job.startedAt} />
        {failed ? <span className="text-destructive">{m.agent_job_failed_count({ count: failed })}</span> : null}
      </span>
    </div>
    {several ? <div className="h-0.5 max-w-64 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done + failed} aria-label={job.title}>
      <div className="h-full rounded-full bg-foreground transition-[width] motion-reduce:transition-none" style={{ width: `${Math.round(((done + failed) / total) * 100)}%` }} />
    </div> : null}
  </div>
}

/** Finished work: a mark and its name; when it failed, the reason one click away. */
function SettledJob({ job }: { job: AgentJob }) {
  const { messages: m } = useI18n()
  const [open, setOpen] = useState(false)
  const bad = job.status === 'failed'
  const failed = job.progress.failed
  const reason = (bad || failed) && job.summary ? job.summary : undefined
  return <span className="inline-grid min-w-0 max-w-full gap-1">
    <span className="inline-flex min-w-0 flex-none items-center gap-1.5 text-xs text-muted-foreground">
      {job.status === 'cancelled' ? <Minus aria-hidden="true" className="size-3.5 flex-none" />
        : bad ? <X aria-hidden="true" className="size-3.5 flex-none text-destructive" /> : <Check aria-hidden="true" className="size-3.5 flex-none" />}
      <span className="min-w-0 truncate text-foreground-secondary">{job.title}</span>
      {job.status === 'cancelled' ? <span>{m.agent_job_cancelled()}</span> : bad ? <span>{m.agent_job_failed()}</span>
        : failed ? <span>{m.agent_job_failed_count({ count: failed })}</span> : null}
      {reason ? <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="rounded-sm text-muted-foreground underline decoration-foreground-faint underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        {open ? m.agent_job_reason_hide() : m.agent_job_reason_show()}</button> : null}
    </span>
    {reason && open ? <span className="max-w-[60ch] rounded-md bg-muted px-2.5 py-1.5 text-xs leading-5 break-words whitespace-pre-wrap text-foreground-secondary">{reason}</span> : null}
  </span>
}

const resolvedLine = (m: WebMessages, gate: AgentGate): string => {
  if (gate.status === 'superseded') return gate.resolution?.byMessage
    ? gate.kind === 'question' ? m.agent_gate_question_closed_by_message() : m.agent_gate_closed_by_message() : m.agent_gate_superseded()
  if (gate.kind === 'approval') return gate.status === 'approved' ? m.agent_gate_approved() : m.agent_gate_declined({ note: gate.resolution?.note ?? '' }).trim()
  if (gate.kind === 'review') return gate.status === 'approved' ? m.agent_gate_passed()
    : gate.resolution?.byMessage ? m.agent_gate_revised_by_message() : m.agent_gate_declined({ note: gate.resolution?.note ?? '' }).trim()
  const option = gate.payload.options?.find(entry => entry.id === gate.resolution?.optionId)?.label
  return m.agent_gate_answered({ answer: [option, gate.resolution?.text].filter(Boolean).join(' — ') })
}

/**
 * A decision only the person can take (docs/design/agent-plaza/01 §4). Open: a bordered card
 * whose primary action is the one ink button on screen, kept above the composer (`dock`) so it is
 * in view whatever the conversation scrolled to; where it arose in the conversation it is one line
 * pointing there (docs/design/agent-plaza/14 §4). Resolved: one line saying what was decided.
 */
export function GateCard({ gateId, placement = 'inline' }: { gateId: string; placement?: 'inline' | 'dock' }) {
  const { messages: m, locale } = useI18n()
  const c = useSessionController()
  const gate = c.gate(gateId)
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const [custom, setCustom] = useState('')
  if (!gate) return null
  if (gate.status !== 'open') return <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
    <span className="min-w-0 truncate text-foreground-secondary">{gate.payload.title}</span>
    <span className="min-w-0 truncate">{resolvedLine(m, gate)}</span>
  </span>
  if (placement === 'inline') return <button type="button" onClick={() => document.querySelector(`[data-open-gate="${gate.id}"]`)?.scrollIntoView({ block: 'nearest' })}
    className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm text-xs text-foreground hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
    <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-primary" />
    <span className="min-w-0 truncate">{gate.payload.title}</span>
    <span className="flex-none text-muted-foreground">{m.agent_gate_waiting_below()}</span>
  </button>
  const busy = c.resolving === gate.id
  const { payload } = gate
  const Preview = gate.kind === 'review' && payload.artifact ? reviewPreview(payload.artifact.pack) : undefined
  const estimate = payload.estimate
  const artifact = payload.artifact ? c.session?.artifacts.find(entry => entry.pack === payload.artifact!.pack && entry.kind === payload.artifact!.kind) : undefined

  return <section role="group" aria-label={payload.title} className={cardClassName} data-open-gate={gate.id}>
    <div className="grid gap-1">
      <h3 className="m-0 flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
        {gate.kind === 'question' ? <CircleHelp aria-hidden="true" className="size-4 flex-none text-muted-foreground" /> : null}
        <span className="min-w-0">{payload.title}</span>
      </h3>
      {/* A review shows what changed; its summary is written for the model and stays with it. */}
      {gate.kind === 'review'
        ? Preview && payload.artifact && c.session ? <Preview session={c.session} artifact={payload.artifact} /> : null
        : payload.summary ? <p className="m-0 text-xs leading-5 text-foreground-secondary">{payload.summary}</p> : null}
      {gate.kind === 'approval' ? <p className="m-0 flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
        {estimate?.units?.map(unit => <span key={unit.label}>{unit.count} {unit.label}</span>)}
        {estimate?.credits !== undefined ? <span>{m.agent_gate_estimate({ amount: credits(estimate.credits, locale) })}</span> : null}
        {payload.overBudgetBy ? <span className="text-warning">{m.agent_gate_over_budget({ amount: credits(payload.overBudgetBy, locale) })}</span> : null}
      </p> : null}
      {payload.items?.length ? <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
        {payload.items.slice(0, 12).map(item => <li key={item.label} className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">{item.label}</li>)}
      </ul> : null}
      {payload.basis ? <p className="m-0 text-xs text-muted-foreground">{m.agent_gate_basis({ basis: payload.basis })}</p> : null}
    </div>

    {gate.kind === 'question' ? <div className="grid gap-1.5">
      {payload.options?.map(option => <Button key={option.id} variant="outline" size="sm" disabled={busy} className="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal"
        onClick={() => void c.resolve(gate.id, { decision: 'answer', optionId: option.id })}>
        <span className="grid gap-0.5"><span>{option.label}</span>{option.detail ? <span className="text-xs font-normal text-muted-foreground">{option.detail}</span> : null}</span>
      </Button>)}
      {payload.allowCustom !== false ? <form className="flex gap-1.5" onSubmit={event => { event.preventDefault(); if (custom.trim()) void c.resolve(gate.id, { decision: 'answer', text: custom.trim() }) }}>
        <Input value={custom} disabled={busy} aria-label={m.agent_gate_custom_answer()} placeholder={m.agent_gate_custom_answer()} onChange={event => setCustom(event.target.value)} />
        <Button type="submit" size="sm" variant="outline" disabled={busy || !custom.trim()}>{m.agent_gate_answer()}</Button>
      </form> : null}
    </div> : declining ? <div className="grid gap-1.5">
      <Textarea autoFocus value={note} aria-label={m.agent_gate_decline_reason()} placeholder={m.agent_gate_decline_reason()} className="min-h-16 resize-none text-sm" onChange={event => setNote(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') setDeclining(false) }} />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>{m.common_cancel()}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void c.resolve(gate.id, { decision: 'reject', ...(note.trim() ? { note: note.trim() } : {}) })}>{m.agent_gate_decline()}</Button>
      </div>
    </div> : <div className="flex flex-wrap items-center gap-1.5">
      {gate.kind === 'approval' ? <>
        <Button size="sm" disabled={busy} onClick={() => void c.resolve(gate.id, { decision: 'approve' })}>{m.agent_gate_approve()}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void c.resolve(gate.id, { decision: 'approve', grant: true })}>{m.agent_gate_approve_always()}</Button>
      </> : <>
        <Button size="sm" disabled={busy} onClick={() => void c.resolve(gate.id, { decision: 'pass' })}>{m.agent_gate_pass()}</Button>
        {artifact ? <Button size="sm" variant="outline" onClick={() => c.openPanel(artifact.panel)}>{m.agent_artifact_open()}</Button> : null}
      </>}
      <Button size="sm" variant="ghost" disabled={busy} className="text-muted-foreground" onClick={() => setDeclining(true)}>{m.agent_gate_decline_start()}</Button>
    </div>}
  </section>
}

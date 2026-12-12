import { useEffect, useState } from 'react'
import { Check, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { cn } from '@mina/ui/lib/utils'

import { TokenUsage } from '../../../../components/usage/TokenUsage'
import { timelineTokenUsage } from '../domain/timeline-usage'
import { useMessages } from '../../../../app/i18n-provider'
import type { AgentRunTimeline } from '../plan/run-timeline-store'
import { storyboardRepairProgress } from '../domain/storyboard-repair-progress'

/** Public progress only; model output and prompt traces stay in the work log. */
export function AgentDocumentProgress({ message, timeline }: {
  message: ChatMessage
  timeline: AgentRunTimeline
}) {
  const m = useMessages()
  const styling = timeline.steps.some(step => step.data?.chainKey === 'style.bind')
  const splitDraft = timeline.steps.some(step => step.data?.documentOperation === 'split_draft')
  const normalizing = timeline.steps.some(step => step.data?.documentOperation === 'normalize')
  const retrying = message.status === 'retrying'
  const busy = message.status === 'streaming' || retrying
  const failed = message.status === 'failed'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [busy])
  const started = timeline.steps[0]?.startedAt ?? Date.parse(message.createdAt)
  const seconds = Math.max(0, Math.floor(((busy ? now : Date.parse(message.updatedAt)) - started) / 1_000))
  const repair = busy ? storyboardRepairProgress(timeline) : undefined
  // The cost of the turn is the author's to see, even though the steps behind it stay summarized.
  const usage = timelineTokenUsage(timeline)
  const phase = timeline.steps.some(step => step.stepId === 'style.persist') ? 3 : timeline.steps.some(step => step.stepId === 'document.persist') ? 3
    : timeline.steps.some(step => step.stepId === 'document.validate' || step.stepId === 'chain.repair' || step.stepId.startsWith('storyboard.timing.repair')) ? 2
      : timeline.steps.some(step => step.kind === 'llm') ? 1 : 0
  const phases = styling
    ? [m.agent_progress_read_preferences(), m.agent_progress_refine_style(), m.agent_progress_check_proposal(), m.agent_progress_save_style()]
    : splitDraft ? [m.agent_progress_read_source(), m.agent_progress_identify_cuts(), m.agent_progress_arrange_episodes(), m.agent_progress_save_draft()]
      : normalizing ? [m.agent_progress_read_source(), m.agent_progress_identify_cuts(), m.agent_progress_check_source(), m.agent_progress_save()]
        : [m.agent_progress_read_draft(), m.agent_progress_write_changes(), m.agent_progress_prepare_result(), m.agent_progress_save()]
  const title = failed ? m.agent_progress_failed()
    : repair ? m.agent_progress_repairing(repair)
      : retrying ? m.agent_progress_retrying() : phases[phase]
  // Finished runs no longer have an active phase. In particular, local breakdown
  // has no LLM or document.persist step and must not remain at 'Read draft'.
  if (message.status === 'sent') {
    const breakdown = timeline.steps.some(step => step.stepId === 'breakdown.apply')
    return <div role="status" className="flex w-full items-center gap-2 py-1 text-caption text-muted-foreground">
      <Check aria-hidden className="size-4 shrink-0 text-success" />
      <span>{breakdown ? m.agent_progress_episodes_created() : normalizing ? m.agent_progress_normalized() : m.agent_progress_complete()}</span>
      <span className="ml-auto text-xs tabular-nums">{m.studio_elapsed({ seconds })}</span>
      <TokenUsage className="ml-0 text-xs" total={usage.total} input={usage.input} output={usage.output} />
    </div>
  }
  const Icon = retrying ? RefreshCw : failed ? TriangleAlert : busy ? Loader2 : Check
  return (
    <section aria-live="polite" className="grid w-full gap-3 rounded-md border border-border-subtle bg-muted/30 p-3" role="status">
      <div className="flex items-center gap-2 text-caption font-medium">
        <Icon aria-hidden className={cn('size-4 shrink-0', busy && 'animate-spin', failed ? 'text-destructive' : 'text-primary')} />
        <span>{title}</span>
        <span aria-hidden className="ml-auto font-mono text-xs font-normal tabular-nums text-muted-foreground">{m.studio_elapsed({ seconds })}</span>
        <TokenUsage className="ml-0 text-xs font-normal" total={usage.total} input={usage.input} output={usage.output} />
      </div>
      <ol aria-label={m.agent_progress_label()} className="grid grid-cols-4 gap-2 text-micro text-muted-foreground">
        {phases.map((label, index) => (
          <li aria-current={index === phase ? 'step' : undefined} className="grid gap-1.5" key={label}>
            <span className={cn('h-1 rounded-full bg-border', index < phase && 'bg-primary', index === phase && 'bg-primary/50')} />
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs leading-5 text-muted-foreground">
        {failed ? m.agent_progress_failure_hint() : repair ? m.agent_progress_repair_hint()
          : styling ? m.agent_progress_style_hint() : splitDraft ? m.agent_progress_split_hint()
            : normalizing ? m.agent_progress_normalize_hint() : m.agent_progress_document_hint()}
      </p>
    </section>
  )
}

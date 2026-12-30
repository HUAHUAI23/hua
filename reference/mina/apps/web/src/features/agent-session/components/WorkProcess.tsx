import type { ChatMessage } from '@mina/contracts/modules/chat'

import { useMessages } from '../../../app/i18n-provider'
import { messageByKey } from '../../agent-plaza/domain/agent-copy'
import { timelineFromChatMessage, useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { isGenerating } from '../domain/transcript'

/** Calls that show as something of their own in the conversation: background work has its row, a pending approval its card. */
const SHOWN_ELSEWHERE = new Set(['started', 'awaiting_approval', 'awaiting_review', 'awaiting_answer', 'waiting_dependency', 'needs_assessment'])
/** The agent's own bookkeeping: the plan strip and the brief show it, so a line saying it was updated is noise. */
const BOOKKEEPING = new Set(['update_plan', 'set_brief'])

/**
 * What the agent did on its own in one reply, as one quiet line: "Update the plan · Read the script".
 * Work that takes time and decisions that wait have their own rows and cards, so they are not repeated
 * here. While the reply is still being worked out and nothing else says so, the line says the agent is thinking.
 */
export function WorkProcess({ message, quiet }: { message: ChatMessage; quiet: boolean }) {
  const m = useMessages()
  const live = useAgentRunTimelineStore(state => state.timelineByMessageId[message.id])
  const running = isGenerating(message)
  const steps = (live ?? timelineFromChatMessage(message))?.steps ?? []
  const names: string[] = []
  const counts = new Map<string, number>()
  const failed: string[] = []
  steps.forEach((step, index) => {
    const tool = step.kind === 'tool' && typeof step.data?.tool === 'string' ? step.data.tool : undefined
    if (!tool || BOOKKEEPING.has(tool) || SHOWN_ELSEWHERE.has(String(step.data?.status ?? ''))) return
    const key = `agent_tool_${tool}`
    const label = messageByKey(m, key)
    // A tool this build has no name for is the agent's own business; it is left out, not shown raw.
    if (label === key) return
    if (step.data?.status === 'error') {
      // A call the agent got wrong and then made again successfully is its own business; one it never
      // got through is the person's to know about (the reply says why).
      const recovered = steps.slice(index + 1).some(later => later.kind === 'tool' && later.data?.tool === tool && later.data?.status !== 'error')
      if (!recovered && !failed.includes(label)) failed.push(label)
      return
    }
    if (!counts.has(label)) names.push(label)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  })
  const thinking = running && quiet
  if (!names.length && !failed.length && !thinking) return null
  return <p className="m-0 flex min-h-6 min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground" aria-live={running ? 'polite' : undefined}>
    {thinking ? <span aria-hidden="true" className="size-1.5 flex-none animate-pulse rounded-full bg-foreground-quaternary motion-reduce:animate-none" /> : null}
    <span className="min-w-0 truncate">
      {[...names.map(name => (counts.get(name) ?? 1) > 1 ? `${name} ×${counts.get(name)}` : name), ...(thinking ? [m.agent_process_thinking()] : [])].join(' · ')}
      {failed.length ? <span className="text-destructive">{names.length || thinking ? ' · ' : ''}{failed.map(name => m.agent_process_failed({ name })).join(' · ')}</span> : null}
    </span>
  </p>
}

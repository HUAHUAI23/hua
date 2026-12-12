import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getChatMessageTrace } from '../../workflow-canvas/agent-chat/api/chat-client'
import { AgentRunTimeline, TraceCallDetails } from '../../workflow-canvas/agent-chat/components/AgentRunTimeline'
import { settleTimeline, timelineFromChatMessage, useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { isGenerating } from '../domain/timeline'
import { useConversationController } from './conversation-context'

/** Share the workbench's inline process, including live steps and on-demand call details. */
export function MessageRunDetails({ message }: { message: ChatMessage }) {
  const m = useMessages()
  const live = useAgentRunTimelineStore(state => state.timelineByMessageId[message.id])
  const timeline = live ?? timelineFromChatMessage(message)
  const running = isGenerating(message)
  return timeline?.steps.length ? <AgentRunTimeline label={m.free_chat_run_details()} usageHint={false} timeline={running ? timeline : settleTimeline(timeline)} />
    : <HistoricalRunDetails message={message} />
}

/** Older replies may have model-call records without a persisted step timeline. */
function HistoricalRunDetails({ message }: { message: ChatMessage }) {
  const m = useMessages()
  const c = useConversationController()
  const running = isGenerating(message)
  const failed = message.parts.some(part => part.type === 'error')
  const [expanded, setExpanded] = useState(running)
  useEffect(() => { setExpanded(running) }, [running])
  const trace = useQuery({
    queryKey: ['agent-chat', 'trace', c.id, message.id],
    queryFn: () => getChatMessageTrace(c.id, message.id),
    enabled: expanded,
    staleTime: running ? 0 : 10_000,
    refetchInterval: expanded && running ? 1200 : false,
  })
  return <Collapsible open={expanded} onOpenChange={setExpanded} className="grid min-w-0 gap-1 text-xs leading-5 text-muted-foreground">
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm" className="h-7 w-full justify-start gap-1.5 px-1 text-xs font-normal text-muted-foreground">
        <ChevronRight aria-hidden="true" className={cn('size-3 flex-none transition-transform motion-reduce:transition-none', expanded && 'rotate-90')} />
        <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', running ? 'animate-pulse bg-foreground-quaternary' : failed ? 'bg-destructive' : 'bg-border')} />
        {m.free_chat_run_details()}
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent className="min-w-0">
      <div className="ml-2.5 grid min-w-0 gap-3 border-l border-border py-1 pl-3.5">
        {trace.isLoading ? <Spinner aria-label={m.free_chat_loading()} className="size-3.5" /> : null}
        {trace.error ? <div role="alert" className="grid justify-items-start gap-1"><p>{m.free_chat_action_failed()}</p><Button variant="ghost" size="xs" onClick={() => void trace.refetch()}>{m.free_chat_retry()}</Button></div> : null}
        {trace.data && !trace.data.items.length ? <p>{m.free_chat_trace_empty()}</p> : null}
        {trace.data?.items.map(call => <TraceCallDetails key={call.id} call={call} />)}
      </div>
    </CollapsibleContent>
  </Collapsible>
}

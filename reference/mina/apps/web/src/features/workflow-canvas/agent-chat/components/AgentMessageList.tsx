import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { useMemo, type ReactNode } from 'react'

import { useMessages } from '../../../../app/i18n-provider'
import { ModelFailureDetails } from '../../../../components/ai/ModelCallProgress'
import { agentChainKeyForMessage, filterAgentMessagesByChain } from '../domain/agent-output-policy'
import { timelineFromChatMessage, useAgentRunTimelineStore, type AgentRunTimeline } from '../plan/run-timeline-store'
import { AgentMessageBubble } from './AgentMessageBubble'
import { AgentModelProgress } from './AgentModelProgress'

export type AgentMessageRenderer = (message: ChatMessage, timeline: AgentRunTimeline | undefined) => ReactNode | undefined

interface AgentMessageListProps {
  renderMessage?: AgentMessageRenderer | undefined
  autoProjectPlans?: boolean
  chainFilter?: ChainKey | readonly ChainKey[] | undefined
  highlightedMessageId?: string | undefined
  messages: ChatMessage[]
  onRetryAssistantMessage?: (messageId: string) => void
  planEpisodeId?: string | undefined
  retryingMessageId?: string
  workflowId?: string | undefined
}

export function AgentMessageList({
  renderMessage,
  autoProjectPlans = false,
  chainFilter,
  highlightedMessageId,
  messages,
  onRetryAssistantMessage,
  planEpisodeId,
  retryingMessageId,
  workflowId,
}: AgentMessageListProps) {
  const m = useMessages()
  const timelines = useAgentRunTimelineStore((state) => state.timelineByMessageId)
  const visibleMessages = useMemo(
    () => chainFilter
      ? filterAgentMessagesByChain(
          messages,
          chainFilter,
          (message) => agentChainKeyForMessage(message, timelines[message.id]),
        )
      : messages,
    [chainFilter, messages, timelines],
  )
  if (visibleMessages.length === 0) {
    return (
      <div className="grid min-h-40 place-items-center text-sm text-muted-foreground">
        {chainFilter ? m.workflow_canvas_agent_stage_empty() : m.workflow_canvas_agent_empty()}
      </div>
    )
  }
  return (
    <div className="grid gap-2">
      {visibleMessages.map((message) => {
        const timeline = timelines[message.id] ?? timelineFromChatMessage(message)
        const rendered = renderMessage?.(message, timeline)
        if (rendered !== undefined) return <div key={message.id} data-message-id={message.id}>
          <AgentModelProgress message={message} timeline={timeline} />{rendered}
          {message.parts.map((part, index) => part.type === 'error' ? <ModelFailureDetails key={index} data={part.params} /> : null)}
        </div>
        return (
          <AgentMessageBubble
            autoProjectPlans={autoProjectPlans}
            key={message.id}
            highlighted={message.id === highlightedMessageId}
            message={message}
            {...(workflowId ? { workflowId } : {})}
            {...(planEpisodeId ? { planEpisodeId } : {})}
            {...(onRetryAssistantMessage ? { onRetryAssistantMessage } : {})}
            {...(retryingMessageId ? { retryingMessageId } : {})}
            {...(timeline ? { timeline } : {})}
          />
        )
      })}
    </div>
  )
}

import type { ChatMessage } from '@mina/contracts/modules/chat'

import type { AgentRunTimeline } from '../plan/run-timeline-store'

type TimelineLike = AgentRunTimeline | ChatMessage['runTimeline'] | undefined

export const chainKeyFromTimeline = (timeline: TimelineLike): string | undefined => {
  for (const step of timeline?.steps ?? []) {
    const chainKey = step.data?.chainKey
    if (typeof chainKey === 'string') {
      return chainKey
    }
  }
  return undefined
}

export const chainKeyFromMessageParts = (message: ChatMessage): string | undefined => {
  for (const part of message.parts) {
    if (part.type === 'plan' || part.type === 'run_confirmation') {
      return part.chainKey
    }
    if (part.type === 'document' && part.videoSync) return 'production.storyboard_to_video'
    if (part.type === 'quality_review') return part.subject === 'assets' ? 'assets.extract'
      : part.subject === 'node_form' ? 'production.node_form_revise'
        : part.subject === 'video_prompts' ? 'production.storyboard_to_video' : 'writing.storyboard'
  }
  return undefined
}

export const agentChainKeyForMessage = (
  message: ChatMessage,
  timeline: AgentRunTimeline | undefined,
): string | undefined =>
  chainKeyFromTimeline(timeline) ?? chainKeyFromTimeline(message.runTimeline) ?? chainKeyFromMessageParts(message)

export const filterAgentMessagesByChain = (
  messages: readonly ChatMessage[],
  chainKey: string | readonly string[],
  resolveChainKey: (message: ChatMessage) => string | undefined = (message) =>
    agentChainKeyForMessage(message, undefined),
): ChatMessage[] => {
  const includedIds = new Set<string>()
  const chainKeys = new Set(typeof chainKey === 'string' ? [chainKey] : chainKey)
  let turnStart = 0
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') {
      continue
    }
    const resolvedChainKey = resolveChainKey(message)
    const isPendingCurrentTurn = !resolvedChainKey && (
      message.status === 'streaming' || message.status === 'retrying'
    )
    if ((resolvedChainKey && chainKeys.has(resolvedChainKey)) || isPendingCurrentTurn) {
      includedIds.add(message.id)
      for (let turnIndex = turnStart; turnIndex < index; turnIndex += 1) {
        const turnMessage = messages[turnIndex]
        if (turnMessage?.role === 'user') {
          includedIds.add(turnMessage.id)
        }
      }
    }
    turnStart = index + 1
  }
  // Keep the currently pending user turn visible before its assistant
  // placeholder has received enough run metadata to identify the chain.
  for (let index = turnStart; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role === 'user') {
      includedIds.add(message.id)
    }
  }
  return messages.filter((message) => includedIds.has(message.id))
}

export const isTextAuthoringChain = (chainKey: string | undefined): boolean =>
  chainKey?.startsWith('conversation.') === true || chainKey?.startsWith('writing.') === true

export const isWritingTextOutputChain = (chainKey: string | undefined): boolean =>
  chainKey === 'writing.novel' || chainKey === 'writing.screenplay'

export const shouldShowTextOutputActions = ({
  chainKey,
  text,
}: {
  chainKey: string | undefined
  text: string
}): boolean => isWritingTextOutputChain(chainKey) && text.trim().length > 0

export const shouldShowDocumentOutputActions = (text: string): boolean => text.trim().length > 0

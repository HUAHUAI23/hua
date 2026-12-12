import { chatStreamTail, type ChatMessage, type ChatMessageListResponse, type CreateChatMessageInput, type ChatMessageDeltaEvent, type ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'
import { replaceEqualDeep } from '@tanstack/react-query'

export type AgentChatMessage = ChatMessageListResponse['items'][number]
export type AgentChatMessageListCache = ChatMessageListResponse

const messageIdentityMatches = (left: AgentChatMessage, right: AgentChatMessage): boolean =>
  left.id === right.id ||
  Boolean(left.clientMessageId && right.clientMessageId && left.clientMessageId === right.clientMessageId)

const compareMessages = (left: AgentChatMessage, right: AgentChatMessage): number => {
  const byOrderIndex = left.orderIndex - right.orderIndex
  if (Number.isFinite(byOrderIndex) && byOrderIndex !== 0) {
    return byOrderIndex
  }
  const byCreatedAt = left.createdAt.localeCompare(right.createdAt)
  return byCreatedAt === 0 ? left.id.localeCompare(right.id) : byCreatedAt
}

export const upsertChatMessage = (
  current: AgentChatMessageListCache | undefined,
  message: AgentChatMessage,
): AgentChatMessageListCache => {
  const items = current?.items ?? []
  const index = items.findIndex((item) => messageIdentityMatches(item, message))
  if (index >= 0 && isOlderMessage(items[index]!, message)) return current!
  const nextItems = index >= 0
    ? items.map((item, itemIndex) => itemIndex === index ? replaceEqualDeep(item, message) : item)
    : [...items, message]
  return { ...current, items: [...nextItems].sort(compareMessages) }

}

export const mergeChatHistoryPage = (
  current: AgentChatMessageListCache | undefined,
  page: ChatMessageListResponse,
): AgentChatMessageListCache => {
  const merged = page.items.reduce(
    (result, message) => upsertChatMessage(result, message),
    current ?? { items: [] },
  )
  return {
    items: merged.items,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),

  }
}

const isOlderMessage = (current: ChatMessage, incoming: ChatMessage): boolean => {
  // Browser time is not an ordering authority for an optimistic placeholder.
  if (current.accountId === 'optimistic' && incoming.accountId !== 'optimistic') return false
  if (current.accountId !== 'optimistic' && incoming.accountId === 'optimistic') return true
  if (current.generation && incoming.generation) {
    if (current.generation.runId === incoming.generation.runId) {
      if (current.generation.attempt !== incoming.generation.attempt) return incoming.generation.attempt < current.generation.attempt
      if (!['streaming', 'retrying'].includes(current.status) && ['streaming', 'retrying'].includes(incoming.status)) return true
      if (['streaming', 'retrying'].includes(current.status) && !['streaming', 'retrying'].includes(incoming.status)) return false
    } else if (incoming.updatedAt <= current.updatedAt) return true
  } else if (current.generation && !incoming.generation && incoming.role === 'assistant') return true
  if (current.stream && incoming.stream && current.stream.runId === incoming.stream.runId
    && current.stream.attempt === incoming.stream.attempt && incoming.stream.sequence <= current.stream.sequence) return true
  if (current.stream && !incoming.stream && incoming.status === 'streaming') return true
  return incoming.updatedAt < current.updatedAt
}

/** REST requests started before a live update cannot rewind it or discard loaded history. */
export const shareChatMessageList = (oldData: unknown, newData: unknown): AgentChatMessageListCache => {
  const incoming = newData as AgentChatMessageListCache
  const current = oldData as AgentChatMessageListCache | undefined
  if (!current) return incoming
  let merged = current
  for (const message of incoming.items) merged = upsertChatMessage(merged, message)
  return { ...incoming, ...((current.items.length > incoming.items.length && current.nextCursor) ? { nextCursor: current.nextCursor } : {}), items: merged.items }
}

export const applyChatStreamEvent = (message: ChatMessage | undefined, event: ChatMessageDeltaEvent | ChatMessageSnapshotEvent): { message?: ChatMessage; recover: boolean } => {
  if (!message) return { recover: true }
  const generation = event.type === 'chat.message.snapshot' ? event.stream : event
  if (message.generation) {
    if (message.generation.runId !== generation.runId) return { recover: true }
    if (message.generation.attempt > generation.attempt) return { recover: false }
    if (message.generation.attempt === generation.attempt && !['streaming', 'retrying'].includes(message.status)) return { recover: false }
  }
  const previous = message.stream
  if (previous && previous.runId === generation.runId && previous.attempt === generation.attempt && event.type === 'chat.message.delta'
    && event.sequence <= previous.sequence) return { recover: false }
  let text: string
  let stream: NonNullable<ChatMessage['stream']>
  if (event.type === 'chat.message.snapshot') {
    if (previous && previous.runId === generation.runId && previous.attempt === generation.attempt && event.stream.sequence < previous.sequence) return { recover: false }
    if (event.stream.length - event.stream.offset !== event.text.length) return { recover: true }
    text = event.text; stream = event.stream
  } else {
    const same = previous?.runId === event.runId && previous.attempt === event.attempt
    if (!same && (event.sequence !== 1 || event.offset !== 0)) return { recover: true }
    if (same && (event.sequence !== previous.sequence + 1 || event.offset !== previous.length)) return { recover: true }
    const part = message.parts.find(part => part.type === 'text')
    text = chatStreamTail((same && part?.type === 'text' ? part.text : '') + event.delta)
    const length = event.offset + event.delta.length
    stream = { runId: event.runId, attempt: event.attempt, sequence: event.sequence, length, offset: length - text.length }
  }
  return { recover: false, message: { ...message, generation: { runId: generation.runId, attempt: generation.attempt }, stream,
    ...(message.generation && message.generation.attempt < generation.attempt ? { runTimeline: undefined } : {}),
    status: 'streaming', parts: [{ type: 'text', text }], updatedAt: event.createdAt } }
}

export const applyChatMessageDelta = (current: AgentChatMessageListCache | undefined, event: ChatMessageDeltaEvent): AgentChatMessageListCache | undefined => {
  const next = applyChatStreamEvent(current?.items.find(message => message.id === event.messageId), event)
  return next.message ? upsertChatMessage(current, next.message) : current
}

export const createOptimisticChatMessage = (
  threadId: string,
  input: CreateChatMessageInput,
  orderIndex = Number.MAX_SAFE_INTEGER,
): ChatMessage => {
  const createdAt = new Date().toISOString()
  return {
    accountId: 'optimistic',
    clientMessageId: input.clientMessageId,
    createdAt,
    id: `optimistic_${input.clientMessageId ?? crypto.randomUUID()}`,
    orderIndex,
    parts: input.parts.map((part) => {
      if (part.type === 'text' || part.type === 'image') {
        return part
      }
      return { ...part, name: part.name ?? part.mediaObjectId }
    }),
    role: 'user',
    status: 'sent',
    threadId,
    updatedAt: createdAt,
  }
}

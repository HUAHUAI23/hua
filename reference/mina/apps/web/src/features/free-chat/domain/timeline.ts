import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { FreeChatLane } from '@mina/contracts/modules/free-chat'

/** How a message reaches the active lane's model, if at all. */
export type ContextMark = 'own' | 'turns' | 'reference' | 'summary' | 'compacted' | 'none'

export interface TimelineSegment {
  key: string
  laneId: string
  messages: ChatMessage[]
  /** User questions in this segment, for the collapsed row. */
  turns: number
}

/** Consecutive messages of one lane form a segment; switching lanes starts a new one. */
export const segmentTimeline = (messages: readonly ChatMessage[]): TimelineSegment[] => {
  const segments: TimelineSegment[] = []
  for (const message of messages) {
    const laneId = message.laneId ?? ''
    const last = segments.at(-1)
    if (last && last.laneId === laneId) {
      last.messages.push(message)
      if (message.role === 'user' && !isCompressionMessage(message)) last.turns += 1
      continue
    }
    segments.push({ key: `${laneId}:${message.id}`, laneId, messages: [message], turns: message.role === 'user' && !isCompressionMessage(message) ? 1 : 0 })
  }
  return segments
}

export const isCompressionMessage = (message: ChatMessage): boolean =>
  message.parts[0]?.type === 'compress_request' || message.parts[0]?.type === 'reference_summary'

/**
 * Compression requests and the summaries answering them. A summary still streaming carries plain
 * text parts, so it is known by the request right before it, not by its own parts.
 */
export const compressionIds = (messages: readonly ChatMessage[]): Set<string> => {
  const ids = new Set<string>()
  const byOrder = new Map(messages.map(message => [message.orderIndex, message]))
  for (const message of messages) {
    if (!isCompressionMessage(message)) continue
    ids.add(message.id)
    const answer = message.parts[0]?.type === 'compress_request' ? byOrder.get(message.orderIndex + 1) : undefined
    if (answer?.role === 'assistant' && answer.laneId === message.laneId) ids.add(answer.id)
  }
  return ids
}

/**
 * Where each message stands for the active lane (docs/design/free-chat/01 §3.5): its own turns,
 * turns carried verbatim, turns carried as a reference transcript or summary, turns folded by
 * the rolling compaction, or not visible to the model at all.
 */
export const contextMarks = (messages: readonly ChatMessage[], lane: FreeChatLane | undefined): Map<string, ContextMark> => {
  const marks = new Map<string, ContextMark>()
  if (!lane) return marks
  const references = new Map<number, ContextMark>()
  for (const reference of lane.references) for (const order of reference.sourceUserOrders) references.set(order, reference.kind === 'summary' ? 'summary' : 'reference')
  const seeded = (order: number) => lane.seed.some(range => order >= range.fromOrder && order <= range.toOrder)
  // Turns waiting for (or already in) the lane's starting summary.
  const summarized = (order: number) => (lane.compressSource ?? []).some(range => order >= range.fromOrder && order <= range.toOrder)
  const compactedUpTo = lane.compaction?.status === 'active' ? lane.compaction.upToOrder : -1
  const compression = compressionIds(messages)
  for (const message of messages) {
    if (compression.has(message.id)) { marks.set(message.id, 'none'); continue }
    const questionOrder = message.role === 'assistant' ? message.orderIndex - 1 : message.orderIndex
    const own = message.laneId === lane.id
    const mark: ContextMark = own || seeded(message.orderIndex)
      ? (message.orderIndex <= compactedUpTo ? 'compacted' : own ? 'own' : 'turns')
      : references.get(questionOrder) ?? (summarized(message.orderIndex) ? 'summary' : 'none')
    marks.set(message.id, mark)
  }
  return marks
}

/** How many of a segment's turns the active lane carries, and how. */
export const segmentCarry = (segment: TimelineSegment, marks: ReadonlyMap<string, ContextMark>): { mark: ContextMark; turns: number } => {
  const counts = new Map<ContextMark, number>()
  for (const message of segment.messages) {
    if (message.role !== 'user' || isCompressionMessage(message)) continue
    const mark = marks.get(message.id) ?? 'none'
    counts.set(mark, (counts.get(mark) ?? 0) + 1)
  }
  const [mark, turns] = [...counts.entries()].filter(([key]) => key !== 'none').sort((left, right) => right[1] - left[1])[0] ?? ['none', 0]
  return { mark, turns }
}

/** The latest user/assistant pair of a lane: the only turn that can be regenerated or edited in place. */
export const latestTurnIds = (messages: readonly ChatMessage[], laneId: string): { user?: string; assistant?: string } => {
  const compression = compressionIds(messages)
  const own = messages.filter(message => message.laneId === laneId && !compression.has(message.id))
  const assistant = own.at(-1)
  const user = own.at(-2)
  return assistant?.role === 'assistant' && user?.role === 'user' && assistant.orderIndex === user.orderIndex + 1
    ? { user: user.id, assistant: assistant.id } : {}
}

export const messageText = (message: ChatMessage): string =>
  message.parts.flatMap(part => part.type === 'text' || part.type === 'reference_summary' ? [part.text] : []).join('\n\n').trim()

export const isGenerating = (message: ChatMessage): boolean => ['streaming', 'retrying'].includes(message.status)

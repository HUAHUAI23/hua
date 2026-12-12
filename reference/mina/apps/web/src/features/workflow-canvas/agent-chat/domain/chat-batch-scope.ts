import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { AgentRunTimeline } from '../plan/run-timeline-store'

/** Mirror the server's script-batch turn boundary for the visible transcript. */
export const messagesForDocumentBatch = (
  messages: readonly ChatMessage[],
  batchId: string,
  timelines: Readonly<Record<string, AgentRunTimeline>> = {},
): ChatMessage[] => {
  const included = new Set<string>()
  let turnStart = 0
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') {
      continue
    }
    const artifact = message.parts.find((part) => part.type === 'document')
    const steps = timelines[message.id]?.steps ?? message.runTimeline?.steps ?? []
    const scopedBatchId = artifact?.type === 'document'
      ? artifact.landing?.batchId ?? artifact.batch?.id ?? steps.find(step => step.data?.batchId)?.data?.batchId
      : steps.find(step => step.data?.batchId)?.data?.batchId
    const pendingUnscoped = !scopedBatchId && index === messages.length - 1 &&
      (message.status === 'streaming' || message.status === 'retrying' || message.status === 'failed')
    const planning = message.parts.some(part => part.type === 'split_rules') || steps.some(step => step.data?.chainKey === 'writing.episode_plan')
    if ((planning && !scopedBatchId) || scopedBatchId === batchId || pendingUnscoped) {
      included.add(message.id)
      for (let turnIndex = turnStart; turnIndex < index; turnIndex += 1) {
        const turnMessage = messages[turnIndex]
        if (turnMessage?.role === 'user') {
          included.add(turnMessage.id)
        }
      }
    }
    turnStart = index + 1
  }
  for (let index = turnStart; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role === 'user' || message?.status !== 'sent') {
      included.add(message?.id ?? '')
    }
  }
  return messages.filter((message) => included.has(message.id))
}

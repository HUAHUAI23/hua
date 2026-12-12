import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatMessage } from '@mina/contracts/modules/chat'

/**
 * Which chain produced an assistant message. The run timeline stamps
 * every step with its chain, and a plan part carries it too; a message
 * with neither predates the timeline or was never a chain run.
 */
export const messageChainKey = (message: ChatMessage): string | undefined => {
  for (const step of message.runTimeline?.steps ?? []) {
    const chainKey = step.data?.chainKey
    if (typeof chainKey === 'string') {
      return chainKey
    }
  }
  for (const part of message.parts) {
    if (part.type === 'plan') {
      return part.chainKey
    }
  }
  return undefined
}

/**
 * The turns of this thread that belong to one chain.
 *
 * An episode thread carries every stage of the pipeline — script,
 * assets, storyboard, shot videos — and a chain that reads all of it
 * spends its budget on other stages' transcripts and gets confused by
 * their instructions. What a re-run genuinely needs is what the user
 * said about *this* step last time ("the second asset came out wrong,
 * make it younger") and what the model answered.
 *
 * A turn is the user messages leading up to an assistant reply, so
 * matching a reply's chain pulls its instruction in with it. Trailing
 * user messages with no reply yet are the turn being answered right
 * now and always belong.
 */
export const historyForChain = (
  messages: readonly ChatMessage[],
  chainKey: ChainKey,
): ChatMessage[] => {
  const included = new Set<string>()
  let turnStart = 0
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') {
      continue
    }
    if (messageChainKey(message) === chainKey) {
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
    if (message?.role === 'user') {
      included.add(message.id)
    }
  }
  return messages.filter((message) => included.has(message.id))
}

/** Keep only turns that wrote one durable script batch, plus the pending user turn. */
export const historyForDocumentBatch = (
  messages: readonly ChatMessage[],
  batchId: string,
): ChatMessage[] => {
  const included = new Set<string>()
  let turnStart = 0
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') {
      continue
    }
    const matches = message.parts.some(
      (part) => part.type === 'document' && part.batch?.id === batchId,
    )
    if (matches) {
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
    if (message?.role === 'user') {
      included.add(message.id)
    }
  }
  return messages.filter((message) => included.has(message.id))
}

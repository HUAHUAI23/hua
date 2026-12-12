import type { ModelMessage } from 'ai'

/**
 * Merge neighbouring messages of the same role. Skipped turns, the context block and the first
 * user turn can otherwise sit next to each other, which strict providers reject.
 */
export const mergeAdjacentRoles = (messages: readonly ModelMessage[]): ModelMessage[] => {
  const merged: ModelMessage[] = []
  for (const message of messages) {
    const previous = merged.at(-1)
    if (!previous || previous.role !== message.role || message.role === 'system' || message.role === 'tool') {
      merged.push(message)
      continue
    }
    if (previous.role === 'assistant' && message.role === 'assistant') {
      merged[merged.length - 1] = { role: 'assistant', content: `${textOf(previous.content)}\n\n${textOf(message.content)}` }
      continue
    }
    if (previous.role === 'user' && message.role === 'user') {
      merged[merged.length - 1] = { role: 'user', content: [...asParts(previous.content), ...asParts(message.content)] }
    }
  }
  return merged
}

const textOf = (content: ModelMessage['content']): string => typeof content === 'string'
  ? content
  : content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')

const asParts = (content: string | Exclude<Extract<ModelMessage, { role: 'user' }>['content'], string>) =>
  typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content

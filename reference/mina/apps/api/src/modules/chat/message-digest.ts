import type { ChatMessagePart } from '@mina/contracts/modules/chat'
import { estimateTokens, previewText } from '@mina/contracts/modules/free-chat'

// An image costs roughly this much context on current vision models; files count by their text.
const IMAGE_TOKENS = 1_000

/** Preview and token estimate stored beside a message, so lists and context budgets never read parts. */
export const digestMessageParts = (parts: readonly ChatMessagePart[], extraTokens = 0): { preview: string; tokenEstimate: number } => {
  const texts: string[] = []
  let tokens = extraTokens
  for (const part of parts) {
    if (part.type === 'text' || part.type === 'document' || part.type === 'reference_summary') texts.push(part.text)
    else if (part.type === 'output_ref') texts.push(`@${part.name}`)
    else if (part.type === 'image') tokens += IMAGE_TOKENS
    else if (part.type === 'file') tokens += estimateTokens(part.extracted?.text ?? part.name)
    else if (part.type === 'canvas_nodes') tokens += estimateTokens(part.facts)
  }
  const text = texts.join('\n')
  return { preview: previewText(text), tokenEstimate: tokens + estimateTokens(text) }
}

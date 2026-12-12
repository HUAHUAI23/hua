/**
 * The two marks an answer may carry: `[[source:<sectionId>]]` cites a section
 * the agent saw, `[[go:<destination>]]` offers a place in Mina. A mark that
 * names nothing known stays as the text the model wrote.
 */
import type { HelpAssistantPart, HelpSectionRef } from '@mina/contracts/modules/product-help'

const mark = /\[\[(source|go):([^\]\s]{1,200})\]\]/g

export function answerParts(text: string, known: { section(id: string): HelpSectionRef | undefined; destination(key: string): boolean }): HelpAssistantPart[] {
  const parts: HelpAssistantPart[] = []
  let rest = 0
  const pushText = (value: string) => {
    if (!value) return
    const last = parts[parts.length - 1]
    if (last?.type === 'text') last.text += value
    else parts.push({ type: 'text', text: value })
  }
  for (const match of text.matchAll(mark)) {
    const [whole, kind, id] = match as unknown as [string, 'source' | 'go', string]
    const section = kind === 'source' ? known.section(id) : undefined
    const destination = kind === 'go' && known.destination(id)
    pushText(text.slice(rest, match.index))
    if (section) parts.push({ type: 'source', section })
    else if (destination) parts.push({ type: 'go', destination: id })
    else pushText(whole)
    rest = match.index! + whole.length
  }
  pushText(text.slice(rest))
  return parts
}

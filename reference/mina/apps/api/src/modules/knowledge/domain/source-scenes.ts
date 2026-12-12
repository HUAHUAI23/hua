import type { KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import { textHash } from './content-fingerprint'

/** Only explicit source scene headings form boundaries. Prose is never guessed
 * into scenes, speakers or timing. Offsets address original Unicode code points. */
export function knowledgeSourceScenes(facts: KnowledgeTaskFacts): { facts: KnowledgeTaskFacts; range: { start: number; end: number } }[] {
  if (facts.stage !== 'storyboard' || facts.chainKey !== 'writing.storyboard') return [{ facts, range: { start: 0, end: Array.from(facts.sourceText).length } }]
  const headings = [...facts.sourceText.matchAll(/^[ \t]*(?:#{1,6}[ \t]*)?(?:(?:scene)[ \t]+\d+\b[^\r\n]*|第[\d一二三四五六七八九十百]+场[^\r\n]*|(?:INT\.|EXT\.|INT\.\/EXT\.)[ \t]+[^\r\n]+|\d{1,3}[-－—]\d{1,3}[ \t]+[^\r\n]+)$/gim)]
  const starts = [0, ...headings.slice(1, 8).map(match => match.index!)]
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? facts.sourceText.length, sourceText = facts.sourceText.slice(start, end)
    const range = { start: Array.from(facts.sourceText.slice(0, start)).length, end: Array.from(facts.sourceText.slice(0, end)).length }
    return { facts: starts.length === 1 ? facts : { ...facts, targetKey: `scene:${textHash(`${facts.targetKey}:${range.start}:${sourceText}`).slice(0, 32)}`, sourceText }, range }
  })
}

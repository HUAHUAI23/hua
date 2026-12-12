import { segmentKnowledgeSource } from './segment-source'

/** v1 extractive overview, never generated evidence. Keep this algorithm frozen
 * for extractor-v3 receipt replay. Offsets use the immutable text's code points. */
export function sourceParentContexts<T extends { id: string; charStart: number; charEnd: number }>(text: string, spans: readonly T[]) {
  const paragraphs = segmentKnowledgeSource(text, Math.max(100, Array.from(text).length), 'knowledge-segments-v2')
  const result = new Map<string, { version: 'parent-excerpt-v1'; charStart: number; charEnd: number; excerpts: { charStart: number; charEnd: number; text: string }[]; partial: boolean }>()
  let index = 0
  for (const span of spans) {
    while (paragraphs[index] && paragraphs[index]!.charEnd <= span.charStart) index++
    const parent = paragraphs[index]
    if (!parent || parent.charStart > span.charStart || parent.charEnd < span.charEnd || (parent.charStart === span.charStart && parent.charEnd === span.charEnd)) continue
    const points = Array.from(parent.quote), partial = points.length > 1200
    const ranges = partial ? [[0, 600], [points.length - 600, points.length]] : [[0, points.length]]
    result.set(span.id, { version: 'parent-excerpt-v1', charStart: parent.charStart, charEnd: parent.charEnd, partial, excerpts: ranges.map(([start, end]) => ({ charStart: parent.charStart + start!, charEnd: parent.charStart + end!, text: points.slice(start, end).join('') })) })
  }
  return result
}

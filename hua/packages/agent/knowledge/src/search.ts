/** Select matching excerpts with a conservative UTF-8 byte budget. */
import type { SearchHit } from './types.ts'

const PASSAGE_LENGTH = 512
const PASSAGE_STRIDE = 384

type Source = Pick<SearchHit, 'entryId' | 'name'> & { readonly body: string }
type Candidate = Pick<SearchHit, 'entryId' | 'name' | 'score' | 'text'>

/** @param query - bounded query text.
 * @returns distinct Latin, numeric and Han search terms in query order.
 */
export function keywords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? [])]
}

function scoreSource(source: Source, terms: readonly RegExp[]): Candidate | undefined {
  const titleMatches = terms.filter(term => term.test(source.name)).length
  let best: Candidate | undefined
  for (let offset = 0; offset < source.body.length; offset += PASSAGE_STRIDE) {
    const passage = source.body.slice(offset, offset + PASSAGE_LENGTH).toWellFormed().trim()
    let matches = 0
    let firstMatch = Infinity
    for (const term of terms) {
      const index = passage.search(term)
      if (index < 0) continue
      matches++
      firstMatch = Math.min(firstMatch, index)
    }
    if (!matches && (best || !titleMatches)) continue
    const score = matches * 2 + titleMatches
    if (best && score <= best.score) continue
    const text = passage.slice(Number.isFinite(firstMatch) ? firstMatch : 0)
    if (text) best = { entryId: source.entryId, name: source.name, score, text }
  }
  return best
}

function clip(text: string, budget: number): { text: string; tokenCount: number } {
  let tokenCount = 0
  let end = 0
  for (const point of text) {
    const size = Buffer.byteLength(point)
    if (tokenCount + size > budget) break
    tokenCount += size
    end += point.length
  }
  return { text: text.slice(0, end), tokenCount }
}

/**
 * Rank the best passage per source by distinct keyword matches and consume a shared budget.
 * @param sources - live sources from the requested collection.
 * @param words - bounded keywords.
 * @param topK - maximum number of results.
 * @param maxTokens - shared UTF-8 byte allowance for passage text.
 * @returns ranked excerpts with their conservative token counts.
 */
export function rank(sources: readonly Source[], words: readonly string[], topK: number, maxTokens: number): SearchHit[] {
  const terms = words.map(word => new RegExp(word, 'iu'))
  const ranked = sources.flatMap(source => {
    const best = scoreSource(source, terms)
    return best ? [best] : []
  }).sort((a, b) => b.score - a.score || a.entryId.localeCompare(b.entryId, 'en'))

  const hits: SearchHit[] = []
  let remaining = maxTokens
  for (const candidate of ranked.slice(0, topK)) {
    if (!remaining) break
    const excerpt = clip(candidate.text, remaining)
    if (!excerpt.text) continue
    hits.push({ ...candidate, ...excerpt })
    remaining -= excerpt.tokenCount
  }
  return hits
}

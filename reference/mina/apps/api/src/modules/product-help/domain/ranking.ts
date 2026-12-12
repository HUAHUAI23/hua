/**
 * Ranking over one release's sections, in memory: a release is immutable and
 * small, so its lexical index is built once per process and reused.
 */
import type { HelpArea } from '@mina/contracts/modules/product-help'

import { searchTokenList } from '../../../lib/text/search-tokens'

export interface RankableSection {
  id: string
  title: string
  headingPath: readonly string[]
  body: string
  areas: readonly HelpArea[]
  locale: string
}

export interface LexicalIndex {
  readonly size: number
  score(query: string, locale: string): Map<string, number>
}

const K1 = 1.2
const B = 0.75

export function buildLexicalIndex(sections: readonly RankableSection[]): LexicalIndex {
  const documents = sections.map(section => {
    const tokens = searchTokenList([section.title, ...section.headingPath, section.body].join('\n'))
    const frequencies = new Map<string, number>()
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
    return { section, length: tokens.length, frequencies }
  })
  const byLocale = new Map<string, typeof documents>()
  for (const document of documents) byLocale.set(document.section.locale, [...byLocale.get(document.section.locale) ?? [], document])
  const stats = new Map([...byLocale].map(([locale, docs]) => {
    const frequency = new Map<string, number>()
    for (const doc of docs) for (const token of doc.frequencies.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1)
    const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, docs.length)
    return [locale, { docs, frequency, averageLength }] as const
  }))
  return {
    size: sections.length,
    score(query, locale) {
      const scores = new Map<string, number>()
      const entry = stats.get(locale)
      if (!entry) return scores
      const terms = [...new Set(searchTokenList(query))]
      for (const doc of entry.docs) {
        let score = 0
        for (const term of terms) {
          const tf = doc.frequencies.get(term)
          if (!tf) continue
          const df = entry.frequency.get(term) ?? 0
          const idf = Math.log(1 + (entry.docs.length - df + 0.5) / (df + 0.5))
          score += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * doc.length / Math.max(1, entry.averageLength)))
        }
        if (score > 0) scores.set(doc.section.id, score)
      }
      return scores
    },
  }
}

export const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]! }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** Reciprocal rank fusion: robust to the two scores living on different scales. */
export function fuse(rankings: ReadonlyArray<ReadonlyMap<string, number>>, k = 60): Map<string, number> {
  const fused = new Map<string, number>()
  for (const ranking of rankings) {
    const ordered = [...ranking].sort((a, b) => b[1] - a[1])
    ordered.forEach(([id], rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (k + rank + 1)))
  }
  return fused
}

/** The page the person is on orders the results a little; it never removes one. */
export const AREA_PREFERENCE = 1.15

export function rankWithArea(scores: ReadonlyMap<string, number>, sections: ReadonlyMap<string, RankableSection>, area: HelpArea | undefined): string[] {
  return [...scores]
    .map(([id, score]) => [id, area && sections.get(id)?.areas.includes(area) ? score * AREA_PREFERENCE : score] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
}

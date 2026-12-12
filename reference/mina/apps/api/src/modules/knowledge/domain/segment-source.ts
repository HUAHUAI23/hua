import { textHash } from './content-fingerprint'

export const KNOWLEDGE_SEGMENTER_VERSION = 'knowledge-segments-v2'
export type KnowledgeSegmenterVersion = 'knowledge-segments-v1' | typeof KNOWLEDGE_SEGMENTER_VERSION

function sentenceBoundary(points: readonly string[], end: number, paragraphEnd: number) {
  // Include closing quotations/brackets with their sentence. A decimal point,
  // soft line wrap or semicolon alone does not end a sentence.
  if (end === paragraphEnd) return true
  if (/["'”’」』）)\]]/.test(points[end]!)) return false
  let punctuation = end - 1
  while (punctuation >= 0 && /["'”’」』）)\]]/.test(points[punctuation]!)) punctuation--
  const point = points[punctuation]
  if (point && /[。！？]/.test(point)) return true
  if (!point || !/[.!?]/.test(point) || !/\s/.test(points[end]!)) return false
  if (point === '.') {
    const tail = points.slice(Math.max(0, punctuation - 20), punctuation + 1).join('')
    if (/(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc)|\b(?:e\.g|i\.e))\.$/i.test(tail) || /(?:\b[A-Za-z]\.){2,}$/.test(tail)) return false
  }
  return true
}

export interface KnowledgeSourceSegment {
  ordinal: number
  charStart: number
  charEnd: number
  headingPath: string[]
  quote: string
  quoteHash: string
  pageStart: number | null
  pageEnd: number | null
}
/** Offsets address the immutable extracted text by Unicode code point. Markdown
 * headings annotate evidence; they are never interpreted as links or commands. */
export function segmentKnowledgeSource(text: string, maxCharacters = 4000, version: KnowledgeSegmenterVersion = KNOWLEDGE_SEGMENTER_VERSION): KnowledgeSourceSegment[] {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 100) throw new Error('Invalid source segment budget.')
  const points = Array.from(text), paragraphs: { start: number; end: number; headings: string[] }[] = []
  const headings: string[] = []
  let paragraphStart: number | undefined, paragraphEnd = 0, paragraphHeadings: string[] = []
  const flush = () => {
    if (paragraphStart !== undefined && paragraphEnd > paragraphStart) paragraphs.push({ start: paragraphStart, end: paragraphEnd, headings: [...paragraphHeadings] })
    paragraphStart = undefined
  }
  let lineStart = 0, fence: { character: string; length: number } | undefined
  for (let position = 0; position <= points.length; position++) {
    if (position !== points.length && points[position] !== '\n') continue
    const line = points.slice(lineStart, position).join(''), delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    const insideCode = Boolean(fence)
    const heading = !insideCode && !delimiter ? /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null
    if (delimiter) { if (!fence) fence = { character: delimiter[1]![0]!, length: delimiter[1]!.length }; else if (delimiter[1]![0] === fence.character && delimiter[1]!.length >= fence.length) fence = undefined }
    if (!line.trim() && !insideCode) flush()
    else {
      if (heading) { flush(); headings.length = heading[1]!.length - 1; headings.push(heading[2]!.slice(0, 500)) }
      if (paragraphStart === undefined) { paragraphStart = lineStart; paragraphHeadings = headings.filter(Boolean) }
      paragraphEnd = position
    }
    lineStart = position + 1
  }
  flush()
  const result: KnowledgeSourceSegment[] = []
  for (const paragraph of paragraphs) {
    const paragraphText = points.slice(paragraph.start, paragraph.end).join('')
    // Tables and fenced examples are evidence groups, even when they exceed the
    // preferred span size. Extraction planning enforces the model input budget.
    const atomicBlock = version !== 'knowledge-segments-v1' && (/^ {0,3}(?:`{3,}|~{3,})/m.test(paragraphText) || /^\s*\|.+\|\s*$/m.test(paragraphText) || /^\s*:?-{3,}:?\s*\|/m.test(paragraphText))
    let start = paragraph.start
    while (start < paragraph.end) {
      let end = atomicBlock ? paragraph.end : Math.min(paragraph.end, start + maxCharacters)
      if (end < paragraph.end) {
        if (version === 'knowledge-segments-v1') {
          // Queued legacy parsers retain their original offsets and hashes.
          for (let candidate = end; candidate > start + maxCharacters / 2; candidate--) {
            if (/[。！？.!?;；\n]/.test(points[candidate - 1]!)) { end = candidate; break }
          }
        } else {
          let boundary = end
          while (boundary > start && !sentenceBoundary(points, boundary, paragraph.end)) boundary--
          if (boundary === start) {
            boundary = end + 1
            while (boundary < paragraph.end && !sentenceBoundary(points, boundary, paragraph.end)) boundary++
          }
          end = boundary
        }
      }
      const quote = points.slice(start, end).join('')
      if (quote.trim()) result.push({ ordinal: result.length, charStart: start, charEnd: end, headingPath: [...paragraph.headings], quote, quoteHash: textHash(quote), pageStart: null, pageEnd: null })
      start = end
    }
  }
  return result
}

/** Context overlap supplies exceptions and headings without producing duplicate
 * owned spans. Every paragraph is extracted exactly once within a fixed batch. */
export function extractionWindows<T extends { id: string; quote: string }>(spans: readonly T[], maxOwnedCharacters = 8000) {
  if (!Number.isSafeInteger(maxOwnedCharacters) || maxOwnedCharacters < 100) throw new Error('Invalid extraction window budget.')
  const result: { owned: T[]; before: T | null; after: T | null }[] = []
  let start = 0
  while (start < spans.length) {
    let end = start, characters = 0
    while (end < spans.length) {
      const size = Array.from(spans[end]!.quote).length
      if (end > start && characters + size > maxOwnedCharacters) break
      characters += size; end++
    }
    result.push({ owned: spans.slice(start, end), before: spans[start - 1] ?? null, after: spans[end] ?? null })
    start = end
  }
  return result
}

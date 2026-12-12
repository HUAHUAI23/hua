/**
 * Pure projections used by the shared document diff UI. Canonical source and
 * durable hunk decisions stay outside this module; it only prepares rows.
 */
import type {
  DocumentDiff,
  DocumentDiffHunk,
} from '@mina/contracts/modules/diff/document'

export interface DiffPresentationLine {
  number: number
  text: string
}

export interface DiffAlignedRow {
  after?: DiffPresentationLine
  before?: DiffPresentationLine
}

export interface DiffContextSegment {
  afterLines: DiffPresentationLine[]
  beforeLines: DiffPresentationLine[]
  id: string
  position: 'leading' | 'between' | 'trailing'
}

export type DiffContextWindowItem =
  | { end: number; start: number; type: 'lines' }
  | { count: number; end: number; start: number; type: 'gap' }

export interface DiffInlineRange {
  end: number
  start: number
}

const splitDisplayText = (value: string): string[] => {
  if (!value) return []
  const lines = value.split('\n')
  if (value.endsWith('\n')) lines.pop()
  return lines
}

export const sourceLineCount = (value: string): number => {
  if (!value) return 1
  return value.split('\n').length
}

const lineAtOffset = (value: string, offset: number): number => {
  let line = 1
  for (let index = 0; index < Math.min(offset, value.length); index += 1) {
    if (value.charCodeAt(index) === 10) line += 1
  }
  return line
}

export const diffPresentationLines = (value: string, startLine: number): DiffPresentationLine[] =>
  splitDisplayText(value).map((text, index) => ({ number: startLine + index, text }))

export const alignDiffPresentationLines = (
  beforeText: string,
  beforeStartLine: number,
  afterText: string,
  afterStartLine: number,
): DiffAlignedRow[] => {
  const before = diffPresentationLines(beforeText, beforeStartLine)
  const after = diffPresentationLines(afterText, afterStartLine)
  return Array.from({ length: Math.max(before.length, after.length) }, (_, index) => ({
    ...(after[index] ? { after: after[index] } : {}),
    ...(before[index] ? { before: before[index] } : {}),
  }))
}

const contextSegment = (input: {
  afterContent: string
  afterEnd: number
  afterStart: number
  beforeContent: string
  beforeEnd: number
  beforeStart: number
  id: string
  position: DiffContextSegment['position']
}): DiffContextSegment => ({
  afterLines: diffPresentationLines(
    input.afterContent.slice(input.afterStart, input.afterEnd),
    lineAtOffset(input.afterContent, input.afterStart),
  ),
  beforeLines: diffPresentationLines(
    input.beforeContent.slice(input.beforeStart, input.beforeEnd),
    lineAtOffset(input.beforeContent, input.beforeStart),
  ),
  id: input.id,
  position: input.position,
})

/** One unchanged segment before, between, and after the changed hunks. */
export const buildDiffContextSegments = (
  diff: DocumentDiff,
  beforeContent: string,
  afterContent: string,
): DiffContextSegment[] => {
  if (diff.hunks.length === 0) return []
  const segments: DiffContextSegment[] = []
  for (let index = 0; index <= diff.hunks.length; index += 1) {
    const previous = diff.hunks[index - 1]
    const next = diff.hunks[index]
    segments.push(contextSegment({
      afterContent,
      afterEnd: next?.afterStart ?? afterContent.length,
      afterStart: previous?.afterEnd ?? 0,
      beforeContent,
      beforeEnd: next?.beforeStart ?? beforeContent.length,
      beforeStart: previous?.beforeEnd ?? 0,
      id: index === 0 ? 'context-leading' : index === diff.hunks.length ? 'context-trailing' : `context-${index}`,
      position: index === 0 ? 'leading' : index === diff.hunks.length ? 'trailing' : 'between',
    }))
  }
  return segments
}

const lineWindow = (start: number, end: number): DiffContextWindowItem => ({ end, start, type: 'lines' })
const gapWindow = (start: number, end: number): DiffContextWindowItem => ({
  count: Math.max(0, end - start), end, start, type: 'gap',
})

/**
 * Default context mirrors mature diff tools: the edge nearest a change stays
 * visible. Expanded context is still bounded and can be expanded repeatedly.
 */
export const contextWindowItems = (input: {
  expandedLines?: number
  margin?: number
  position: DiffContextSegment['position']
  totalLines: number
}): DiffContextWindowItem[] => {
  const margin = input.margin ?? 3
  const total = input.totalLines
  if (total === 0) return []
  if (input.expandedLines !== undefined) {
    const visible = Math.min(total, Math.max(margin * 2, input.expandedLines))
    if (visible >= total) return [lineWindow(0, total)]
    const head = Math.ceil(visible / 2)
    const tail = Math.floor(visible / 2)
    return [lineWindow(0, head), gapWindow(head, total - tail), lineWindow(total - tail, total)]
  }
  if (input.position === 'leading') {
    const start = Math.max(0, total - margin)
    return [...(start > 0 ? [gapWindow(0, start)] : []), lineWindow(start, total)]
  }
  if (input.position === 'trailing') {
    const end = Math.min(total, margin)
    return [lineWindow(0, end), ...(end < total ? [gapWindow(end, total)] : [])]
  }
  if (total <= margin * 2) return [lineWindow(0, total)]
  return [lineWindow(0, margin), gapWindow(margin, total - margin), lineWindow(total - margin, total)]
}

export const inlineDiffRanges = (
  tokens: DocumentDiffHunk['tokens'],
  side: 'before' | 'after',
): DiffInlineRange[] => {
  const target = side === 'before' ? 'delete' : 'insert'
  let offset = 0
  const ranges: DiffInlineRange[] = []
  for (const token of tokens) {
    const belongsToSide = token.type === 'equal' || token.type === target
    if (!belongsToSide) continue
    if (token.type === target && token.value) {
      ranges.push({ end: offset + token.value.length, start: offset })
    }
    offset += token.value.length
  }
  return ranges
}

export const diffMinimapMarker = (
  hunk: DocumentDiffHunk,
  totalAfterLines: number,
): { heightPercent: number; topPercent: number } => {
  const total = Math.max(1, totalAfterLines)
  const changedLines = Math.max(1, diffPresentationLines(hunk.afterText || hunk.beforeText, 1).length)
  return {
    heightPercent: Math.min(100, Math.max(1.25, changedLines / total * 100)),
    topPercent: Math.min(100, Math.max(0, (hunk.afterStartLine - 1) / total * 100)),
  }
}

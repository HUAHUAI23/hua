import { computeTextLineDiff, computeTextWordDiff } from './text-diff'

export type DocumentProposalDecision = 'pending' | 'accepted' | 'rejected'

export interface DocumentDiffHunk {
  afterEnd: number
  afterStart: number
  afterStartLine: number
  afterText: string
  beforeEnd: number
  beforeStart: number
  beforeStartLine: number
  beforeText: string
  contextAfter: string
  contextBefore: string
  id: string
  kind: 'insert' | 'delete' | 'replace'
  /**
   * What this hunk sits inside, when the caller knows the document's format.
   * The neutral engine never fills it in; format-aware wrappers layer it on so
   * one viewer can label a change "第 3 集" instead of "change 7 of 12". `type`
   * stays open because each format names its own landmarks (shot, batch,
   * episode); the shared viewer only ever renders the label.
   */
  semantic?: { id: string; label?: string | undefined; type: string } | undefined
  tokens: Array<{ type: 'equal' | 'insert' | 'delete'; value: string }>
}

export interface DocumentDiff {
  algorithmVersion: 1
  fromVersion: number
  hunks: DocumentDiffHunk[]
  limited: boolean
  stats: {
    addedChars: number
    addedLines: number
    deletedChars: number
    deletedLines: number
    hunkCount: number
  }
  toVersion: number
}

export interface DocumentMergeConflict {
  baseEnd: number
  baseStart: number
  baseText: string
  currentText: string
  id: string
  proposedText: string
}

const MAX_INPUT_CHARS = 1_000_000
const MAX_HUNKS = 5_000
const stableHash = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}
const lineAt = (value: string, offset: number) => value.slice(0, offset).split('\n').length
const changedLines = (value: string) => value ? value.split('\n').length - (value.endsWith('\n') ? 1 : 0) : 0
const emptyDiff = (input: Pick<DocumentDiff, 'fromVersion' | 'toVersion'>): DocumentDiff => ({
  algorithmVersion: 1,
  fromVersion: input.fromVersion,
  hunks: [],
  limited: true,
  stats: { addedChars: 0, addedLines: 0, deletedChars: 0, deletedLines: 0, hunkCount: 0 },
  toVersion: input.toVersion,
})

export const computeDocumentDiff = (input: {
  after: string
  before: string
  fromVersion: number
  timeoutMs?: number
  toVersion: number
}): DocumentDiff => {
  if (input.before.length + input.after.length > MAX_INPUT_CHARS) return emptyDiff(input)
  const changes = computeTextLineDiff(input.before, input.after, { timeoutMs: input.timeoutMs ?? 1_000 })
  if (!changes) return emptyDiff(input)
  const hunks: DocumentDiffHunk[] = []
  let beforeOffset = 0
  let afterOffset = 0
  let index = 0
  while (index < changes.length) {
    const change = changes[index]
    if (!change) break
    if (!change.added && !change.removed) {
      beforeOffset += change.value.length
      afterOffset += change.value.length
      index += 1
      continue
    }
    const beforeStart = beforeOffset
    const afterStart = afterOffset
    let beforeText = ''
    let afterText = ''
    while (index < changes.length) {
      const current = changes[index]
      if (!current || (!current.added && !current.removed)) break
      if (current.removed) {
        beforeText += current.value
        beforeOffset += current.value.length
      } else if (current.added) {
        afterText += current.value
        afterOffset += current.value.length
      }
      index += 1
    }
    const tokens = computeTextWordDiff(beforeText, afterText, { maxInputChars: 40_000, timeoutMs: 250 })
    hunks.push({
      afterEnd: afterOffset,
      afterStart,
      afterStartLine: lineAt(input.after, afterStart),
      afterText,
      beforeEnd: beforeOffset,
      beforeStart,
      beforeStartLine: lineAt(input.before, beforeStart),
      beforeText,
      contextAfter: input.after.slice(afterOffset).split('\n').slice(0, 3).join('\n'),
      contextBefore: input.before.slice(0, beforeStart).split('\n').slice(-3).join('\n'),
      id: `h_${stableHash([
        input.fromVersion,
        input.toVersion,
        beforeStart,
        beforeOffset,
        afterStart,
        afterOffset,
        beforeText,
        afterText,
      ].join(':'))}`,
      kind: beforeText && afterText ? 'replace' : beforeText ? 'delete' : 'insert',
      tokens: tokens?.map((token) => ({
        type: token.added ? 'insert' : token.removed ? 'delete' : 'equal',
        value: token.value,
      })) ?? [
        ...(beforeText ? [{ type: 'delete' as const, value: beforeText }] : []),
        ...(afterText ? [{ type: 'insert' as const, value: afterText }] : []),
      ],
    })
    if (hunks.length > MAX_HUNKS) return emptyDiff(input)
  }
  return {
    algorithmVersion: 1,
    fromVersion: input.fromVersion,
    hunks,
    limited: false,
    stats: {
      addedChars: hunks.reduce((sum, hunk) => sum + hunk.afterText.length, 0),
      addedLines: hunks.reduce((sum, hunk) => sum + changedLines(hunk.afterText), 0),
      deletedChars: hunks.reduce((sum, hunk) => sum + hunk.beforeText.length, 0),
      deletedLines: hunks.reduce((sum, hunk) => sum + changedLines(hunk.beforeText), 0),
      hunkCount: hunks.length,
    },
    toVersion: input.toVersion,
  }
}

export const applyDocumentProposalDecisions = (input: {
  baseContent: string
  decisions: Record<string, DocumentProposalDecision>
  diff: DocumentDiff
}): { content?: string; pendingHunkIds: string[] } => {
  const pendingHunkIds = input.diff.hunks
    .filter((hunk) => (input.decisions[hunk.id] ?? 'pending') === 'pending')
    .map((hunk) => hunk.id)
  if (pendingHunkIds.length > 0) return { pendingHunkIds }
  let content = ''
  let cursor = 0
  for (const hunk of input.diff.hunks) {
    content += input.baseContent.slice(cursor, hunk.beforeStart)
    content += input.decisions[hunk.id] === 'accepted'
      ? hunk.afterText
      : input.baseContent.slice(hunk.beforeStart, hunk.beforeEnd)
    cursor = hunk.beforeEnd
  }
  return { content: content + input.baseContent.slice(cursor), pendingHunkIds: [] }
}

interface Edit {
  afterText: string
  beforeEnd: number
  beforeStart: number
  id: string
}
const overlaps = (left: Edit, right: Edit): boolean => {
  const leftInsert = left.beforeStart === left.beforeEnd
  const rightInsert = right.beforeStart === right.beforeEnd
  if (leftInsert && rightInsert) return left.beforeStart === right.beforeStart
  if (leftInsert) return left.beforeStart > right.beforeStart && left.beforeStart < right.beforeEnd
  if (rightInsert) return right.beforeStart > left.beforeStart && right.beforeStart < left.beforeEnd
  return left.beforeStart < right.beforeEnd && right.beforeStart < left.beforeEnd
}

export const mergeDocumentThreeWay = (input: {
  base: string
  current: string
  proposed: string
}): { outcome: 'merged'; content: string } | { outcome: 'conflict'; conflicts: DocumentMergeConflict[] } => {
  if (input.current === input.base) return { content: input.proposed, outcome: 'merged' }
  if (input.proposed === input.base || input.current === input.proposed) return { content: input.current, outcome: 'merged' }
  const current = computeDocumentDiff({ after: input.current, before: input.base, fromVersion: 0, toVersion: 1 })
  const proposed = computeDocumentDiff({ after: input.proposed, before: input.base, fromVersion: 0, toVersion: 1 })
  if (current.limited || proposed.limited) return {
    conflicts: [{ baseEnd: input.base.length, baseStart: 0, baseText: input.base, currentText: input.current, id: 'conflict_limited', proposedText: input.proposed }],
    outcome: 'conflict',
  }
  const currentEdits = current.hunks.map((hunk) => ({ afterText: hunk.afterText, beforeEnd: hunk.beforeEnd, beforeStart: hunk.beforeStart, id: hunk.id }))
  const proposedEdits = proposed.hunks.map((hunk) => ({ afterText: hunk.afterText, beforeEnd: hunk.beforeEnd, beforeStart: hunk.beforeStart, id: hunk.id }))
  const conflicts: DocumentMergeConflict[] = []
  for (const left of currentEdits) for (const right of proposedEdits) {
    if (overlaps(left, right) && !(left.beforeStart === right.beforeStart && left.beforeEnd === right.beforeEnd && left.afterText === right.afterText)) {
      const baseStart = Math.min(left.beforeStart, right.beforeStart)
      const baseEnd = Math.max(left.beforeEnd, right.beforeEnd)
      conflicts.push({ baseEnd, baseStart, baseText: input.base.slice(baseStart, baseEnd), currentText: left.afterText, id: `conflict_${stableHash(`${left.id}:${right.id}`)}`, proposedText: right.afterText })
    }
  }
  if (conflicts.length > 0) return { conflicts, outcome: 'conflict' }
  const edits = [...currentEdits, ...proposedEdits]
    .filter((edit, index, all) => all.findIndex((item) => item.beforeStart === edit.beforeStart && item.beforeEnd === edit.beforeEnd && item.afterText === edit.afterText) === index)
    .sort((left, right) => left.beforeStart - right.beforeStart || left.beforeEnd - right.beforeEnd)
  let content = ''
  let cursor = 0
  for (const edit of edits) {
    content += input.base.slice(cursor, edit.beforeStart) + edit.afterText
    cursor = edit.beforeEnd
  }
  return { content: content + input.base.slice(cursor), outcome: 'merged' }
}

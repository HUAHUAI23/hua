/** Conflict comparison state and line-diff helpers for optimistic document saves. */
import type { DocumentAuthor, DocumentContent, DocumentId } from '@hua/documents/types'

/** Comparison shown after a save or restore encounters a version conflict. */
export interface DocumentConflictState {
  readonly documentId: DocumentId
  readonly expectedVersion: number
  /** Retry with restoreVersion so the Host copies the original basis references. */
  readonly restoreVersion?: number
  readonly localContent: string
  readonly remoteVersion: number
  readonly remoteAuthor: DocumentAuthor
  readonly remoteContent: string
  readonly remoteUpdatedAt: number
}

/** Single line in a conflict diff comparison between remote latest and local draft. */
export interface ConflictDiffLine {
  readonly kind: 'same' | 'remote' | 'local'
  readonly text: string
}

/**
 * Build a conflict state object from a failed save attempt and the freshly fetched latest document.
 * @param expectedVersion - Version the user was editing when saving.
 * @param localContent - User's unsaved draft content.
 * @param latest - Latest remote document content returned by `documents.read`.
 * @returns Structured conflict state for rendering the comparison modal.
 */
export function buildDocumentConflict(
  expectedVersion: number,
  localContent: string,
  latest: DocumentContent,
): DocumentConflictState {
  return {
    documentId: latest.documentId,
    expectedVersion,
    localContent,
    remoteVersion: latest.version,
    remoteAuthor: latest.author,
    remoteContent: latest.content,
    remoteUpdatedAt: latest.document.updatedAt,
  }
}

/**
 * Compute a deterministic line-by-line diff between remote latest content and local unsaved draft.
 * Uses LCS for typical document sizes and falls back to linear prefix/suffix comparison for very large texts.
 * @param remoteContent - Latest persisted content from Host.
 * @param localContent - Local unsaved draft content.
 * @returns Ordered diff entries marked as `same`, `remote` (only in remote), or `local` (only in local).
 */
export function computeLineDiff(remoteContent: string, localContent: string): readonly ConflictDiffLine[] {
  const remoteLines = remoteContent.length === 0 ? [] : remoteContent.split('\n')
  const localLines = localContent.length === 0 ? [] : localContent.split('\n')

  if (remoteLines.length === 0 && localLines.length === 0) return []
  if (remoteContent === localContent) {
    return remoteLines.map(text => ({ kind: 'same', text }))
  }

  // Guard against quadratic memory on huge documents.
  const MAX_LCS_CELLS = 160_000
  if (remoteLines.length * localLines.length > MAX_LCS_CELLS) {
    return linearDiff(remoteLines, localLines)
  }

  const rows = remoteLines.length
  const cols = localLines.length
  const dp: Int32Array[] = Array.from({ length: rows + 1 }, () => new Int32Array(cols + 1))

  const cell = (r: number, c: number): number => dp[r]?.[c] ?? 0

  for (let i = rows - 1; i >= 0; i -= 1) {
    const row = dp[i]
    if (!row) continue
    for (let j = cols - 1; j >= 0; j -= 1) {
      if (remoteLines[i] === localLines[j]) {
        row[j] = cell(i + 1, j + 1) + 1
      } else {
        row[j] = Math.max(cell(i + 1, j), cell(i, j + 1))
      }
    }
  }

  const diff: ConflictDiffLine[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    const remoteLine = remoteLines[i] ?? ''
    const localLine = localLines[j] ?? ''
    if (remoteLine === localLine) {
      diff.push({ kind: 'same', text: remoteLine })
      i += 1
      j += 1
    } else if (cell(i + 1, j) >= cell(i, j + 1)) {
      diff.push({ kind: 'remote', text: remoteLine })
      i += 1
    } else {
      diff.push({ kind: 'local', text: localLine })
      j += 1
    }
  }
  while (i < rows) {
    diff.push({ kind: 'remote', text: remoteLines[i] ?? '' })
    i += 1
  }
  while (j < cols) {
    diff.push({ kind: 'local', text: localLines[j] ?? '' })
    j += 1
  }
  return diff
}

function linearDiff(remoteLines: readonly string[], localLines: readonly string[]): readonly ConflictDiffLine[] {
  let prefix = 0
  while (prefix < remoteLines.length && prefix < localLines.length && remoteLines[prefix] === localLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < remoteLines.length - prefix
    && suffix < localLines.length - prefix
    && remoteLines[remoteLines.length - 1 - suffix] === localLines[localLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const diff: ConflictDiffLine[] = []
  for (let i = 0; i < prefix; i += 1) diff.push({ kind: 'same', text: remoteLines[i] ?? '' })
  for (let i = prefix; i < remoteLines.length - suffix; i += 1) diff.push({ kind: 'remote', text: remoteLines[i] ?? '' })
  for (let j = prefix; j < localLines.length - suffix; j += 1) diff.push({ kind: 'local', text: localLines[j] ?? '' })
  for (let i = remoteLines.length - suffix; i < remoteLines.length; i += 1) diff.push({ kind: 'same', text: remoteLines[i] ?? '' })
  return diff
}

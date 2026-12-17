/** Pure version-diff presentation, context-windowing, and staleness-sync helpers for `@hua/ui-documents`. */
import type { BasisRef, BasisStaleness, DocumentId, DocumentVersionMeta } from '@hua/documents/types'
import { computeLineDiff } from './conflict.ts'

/** Single numbered line on either side of a two-version diff. */
export interface DiffNumberedLine {
  readonly number: number
  readonly text: string
}

/** One row in unified diff layout. */
export interface UnifiedDiffRow {
  readonly kind: 'same' | 'removed' | 'added'
  readonly beforeLine?: number
  readonly afterLine?: number
  readonly text: string
}

/** One aligned row in split (side-by-side) diff layout. */
export interface SplitDiffRow {
  readonly kind: 'same' | 'removed' | 'added' | 'changed'
  readonly before?: DiffNumberedLine
  readonly after?: DiffNumberedLine
}

/** Visible line slice or collapsible unchanged gap within a context segment. */
export type DiffContextWindowItem =
  | { readonly type: 'lines'; readonly start: number; readonly end: number }
  | { readonly type: 'gap'; readonly start: number; readonly end: number; readonly count: number }

/** One contiguous changed hunk or unchanged context block in a version diff. */
export type VersionDiffSegment =
  | {
      readonly type: 'change'
      readonly id: string
      readonly unifiedRows: readonly UnifiedDiffRow[]
      readonly splitRows: readonly SplitDiffRow[]
    }
  | {
      readonly type: 'context'
      readonly id: string
      readonly position: 'leading' | 'between' | 'trailing'
      readonly unifiedRows: readonly UnifiedDiffRow[]
      readonly splitRows: readonly SplitDiffRow[]
    }

/** Summary line counts for a two-version diff. */
export interface VersionDiffStats {
  readonly added: number
  readonly removed: number
  readonly unchanged: number
  readonly hasChanges: boolean
}

/** Complete diff presentation model between an older (`before`) and newer (`after`) version. */
export interface VersionDiffModel {
  readonly unifiedRows: readonly UnifiedDiffRow[]
  readonly splitRows: readonly SplitDiffRow[]
  readonly segments: readonly VersionDiffSegment[]
  readonly stats: VersionDiffStats
}

/** Pair of version numbers selected for comparison (`baseVersion` → `targetVersion`). */
export interface VersionComparePair {
  readonly baseVersion: number
  readonly targetVersion: number
}

const lineWindow = (start: number, end: number): DiffContextWindowItem => ({ type: 'lines', start, end })
const gapWindow = (start: number, end: number): DiffContextWindowItem => ({
  type: 'gap',
  start,
  end,
  count: Math.max(0, end - start),
})

/**
 * Compute visible context line slices and collapsible gaps for an unchanged segment.
 * Ported from `reference/mina/apps/web/src/features/documents/domain/document-diff-presentation.ts`.
 * @param input - Segment position, total unchanged line count, margin around changes, and optional expanded line count.
 * @returns Ordered list of visible line ranges and collapsible gaps.
 */
export function contextWindowItems(input: {
  readonly position: 'leading' | 'between' | 'trailing'
  readonly totalLines: number
  readonly margin?: number
  readonly expandedLines?: number
}): readonly DiffContextWindowItem[] {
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

/**
 * Build aligned side-by-side rows from a contiguous block of removed and added lines.
 * @param removed - Removed lines with original 1-based line numbers.
 * @param added - Added lines with new 1-based line numbers.
 * @returns Aligned split diff rows pairing removals with additions where both exist.
 */
function alignChangedBlock(
  removed: readonly DiffNumberedLine[],
  added: readonly DiffNumberedLine[],
): readonly SplitDiffRow[] {
  const count = Math.max(removed.length, added.length)
  const rows: SplitDiffRow[] = []
  for (let i = 0; i < count; i += 1) {
    const before = removed[i]
    const after = added[i]
    if (before && after) {
      rows.push({ kind: 'changed', before, after })
    } else if (before) {
      rows.push({ kind: 'removed', before })
    } else if (after) {
      rows.push({ kind: 'added', after })
    }
  }
  return rows
}

/**
 * Compute a structured two-version diff model with unified rows, aligned split rows,
 * collapsible context segments, and summary statistics.
 * @param beforeContent - Content of the base (older) version.
 * @param afterContent - Content of the target (newer) version.
 * @returns Complete `VersionDiffModel` ready for unified or split rendering.
 */
export function buildVersionDiff(beforeContent: string, afterContent: string): VersionDiffModel {
  const raw = computeLineDiff(beforeContent, afterContent)
  const unifiedRows: UnifiedDiffRow[] = []
  const splitRows: SplitDiffRow[] = []

  let beforeLine = 1
  let afterLine = 1
  let added = 0
  let removed = 0
  let unchanged = 0

  type RawGroup =
    | { readonly type: 'context'; readonly unifiedRows: UnifiedDiffRow[]; readonly splitRows: SplitDiffRow[] }
    | { readonly type: 'change'; readonly unifiedRows: UnifiedDiffRow[]; readonly splitRows: SplitDiffRow[] }

  const groups: RawGroup[] = []

  let index = 0
  while (index < raw.length) {
    const entry = raw[index]
    if (!entry) break

    if (entry.kind === 'same') {
      const ctxUnified: UnifiedDiffRow[] = []
      const ctxSplit: SplitDiffRow[] = []
      while (index < raw.length && raw[index]?.kind === 'same') {
        const text = raw[index]?.text ?? ''
        const uRow: UnifiedDiffRow = { kind: 'same', beforeLine, afterLine, text }
        const sRow: SplitDiffRow = {
          kind: 'same',
          before: { number: beforeLine, text },
          after: { number: afterLine, text },
        }
        unifiedRows.push(uRow)
        splitRows.push(sRow)
        ctxUnified.push(uRow)
        ctxSplit.push(sRow)
        beforeLine += 1
        afterLine += 1
        unchanged += 1
        index += 1
      }
      groups.push({ type: 'context', unifiedRows: ctxUnified, splitRows: ctxSplit })
    } else {
      const chgUnified: UnifiedDiffRow[] = []
      const removedBlock: DiffNumberedLine[] = []
      const addedBlock: DiffNumberedLine[] = []
      while (index < raw.length && raw[index]?.kind !== 'same') {
        const item = raw[index]
        if (!item) break
        if (item.kind === 'remote') {
          const uRow: UnifiedDiffRow = { kind: 'removed', beforeLine, text: item.text }
          unifiedRows.push(uRow)
          chgUnified.push(uRow)
          removedBlock.push({ number: beforeLine, text: item.text })
          beforeLine += 1
          removed += 1
        } else {
          const uRow: UnifiedDiffRow = { kind: 'added', afterLine, text: item.text }
          unifiedRows.push(uRow)
          chgUnified.push(uRow)
          addedBlock.push({ number: afterLine, text: item.text })
          afterLine += 1
          added += 1
        }
        index += 1
      }
      const chgSplit = alignChangedBlock(removedBlock, addedBlock)
      splitRows.push(...chgSplit)
      groups.push({ type: 'change', unifiedRows: chgUnified, splitRows: [...chgSplit] })
    }
  }

  const hasChanges = added > 0 || removed > 0
  const segments: VersionDiffSegment[] = []
  let changeCounter = 0
  let contextCounter = 0

  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]
    if (!group) continue
    if (group.type === 'change') {
      changeCounter += 1
      segments.push({
        type: 'change',
        id: `change-${changeCounter}`,
        unifiedRows: group.unifiedRows,
        splitRows: group.splitRows,
      })
    } else {
      contextCounter += 1
      const position: 'leading' | 'between' | 'trailing' = i === 0
        ? 'leading'
        : i === groups.length - 1
          ? 'trailing'
          : 'between'
      segments.push({
        type: 'context',
        id: `context-${contextCounter}`,
        position,
        unifiedRows: group.unifiedRows,
        splitRows: group.splitRows,
      })
    }
  }

  return {
    unifiedRows,
    splitRows,
    segments,
    stats: { added, removed, unchanged, hasChanges },
  }
}

/**
 * Pick a sensible default comparison pair from descending version history.
 * Compares the second-newest version to the newest when at least two versions exist.
 * @param history - Version metadata sorted descending by version number.
 * @param fallbackVersion - Current document version when history is empty.
 * @returns Default `{ baseVersion, targetVersion }` pair.
 */
export function pickDefaultComparePair(
  history: readonly DocumentVersionMeta[],
  fallbackVersion: number,
): VersionComparePair {
  const newest = history[0]
  if (!newest) return { baseVersion: fallbackVersion, targetVersion: fallbackVersion }
  const previous = history[1]
  if (!previous) return { baseVersion: newest.version, targetVersion: newest.version }
  return { baseVersion: previous.version, targetVersion: newest.version }
}

/**
 * Format a Unix-millisecond version timestamp into a compact readable string (`YYYY-MM-DD HH:mm`).
 * @param timestampMs - Unix timestamp in milliseconds.
 * @returns Formatted date-time string.
 */
export function formatVersionTimestamp(timestampMs: number): string {
  if (!Number.isFinite(timestampMs)) return ''
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Compute updated `basisRefs` after acknowledging upstream staleness changes.
 * Updates each stale reference to its latest upstream version, and removes references whose upstream is unavailable.
 * @param currentBasisRefs - Basis references recorded on the current document version.
 * @param changes - Stale changes reported by `documents.staleness(id)`.
 * @returns Updated `BasisRef` array to pass to `documents.save`.
 */
export function resolveBasisRefsForSync(
  currentBasisRefs: readonly BasisRef[],
  changes: BasisStaleness['changes'],
): readonly BasisRef[] {
  const changeMap = new Map<string, number | null>()
  for (const change of changes) {
    changeMap.set(change.documentId, change.currentVersion)
  }
  const next: BasisRef[] = []
  for (const ref of currentBasisRefs) {
    if (!changeMap.has(ref.documentId)) {
      next.push(ref)
      continue
    }
    const latest = changeMap.get(ref.documentId)
    if (latest !== null && latest !== undefined) {
      next.push({ documentId: ref.documentId, version: latest })
    }
  }
  return next
}

/**
 * Build a structured prompt asking the Agent to synchronize a downstream document with updated upstream basis documents.
 * @param documentTitle - Title of the stale downstream document.
 * @param documentId - Identifier of the stale downstream document.
 * @param changes - Stale upstream basis changes reported by `documents.staleness`.
 * @param upstreamTitles - Optional map from upstream `DocumentId` to title.
 * @returns Concise instruction string suitable for Agent handoff.
 */
export function buildAgentSyncPrompt(
  documentTitle: string,
  documentId: DocumentId,
  changes: BasisStaleness['changes'],
  upstreamTitles?: Readonly<Record<string, string>>,
): string {
  const summary = changes
    .map(change => {
      const label = upstreamTitles?.[change.documentId] ?? change.documentId
      return change.currentVersion === null
        ? `${label} (v${change.version} -> removed)`
        : `${label} (v${change.version} -> v${change.currentVersion})`
    })
    .join(', ')
  return `Update document "${documentTitle}" (${documentId}) to sync with upstream changes: ${summary}.`
}

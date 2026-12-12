/** Series-specific semantic annotations layered over the neutral document diff engine. */
import {
  applyDocumentProposalDecisions,
  computeDocumentDiff,
  mergeDocumentThreeWay,
} from '../diff/document-diff'
import type {
  StoryDocumentDiff,
  StoryDocumentDiffHunk,
  StoryDocumentFormat,
  StoryDocumentMergeConflict,
  StoryDocumentProposalDecision,
} from './story-document.schemas'

export const STORY_DOCUMENT_DIFF_ALGORITHM_VERSION = 1 as const
export const STORY_DOCUMENT_DIFF_MAX_INPUT_CHARS = 1_000_000

const stableHash = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

interface SemanticRange {
  end: number
  id: string
  label?: string
  start: number
  type: 'heading' | 'shot'
}

const storyboardRanges = (value: string): SemanticRange[] => {
  const matches = [...value.matchAll(/^#shot\s+(\d+)(?:\s+\[(sh_[a-z0-9]{4,8})\])?(?:\s*[-:]\s*(.+))?$/gim)]
  return matches.map((match, index) => ({
    end: matches[index + 1]?.index ?? value.length,
    id: match[2] ?? `shot-${match[1] ?? index + 1}`,
    label: match[3]?.trim() || `#shot ${match[1] ?? index + 1}`,
    start: match.index ?? 0,
    type: 'shot' as const,
  }))
}

const headingRanges = (value: string): SemanticRange[] => {
  const matches = [...value.matchAll(/^(?:#{1,6}\s+.+|(?:INT|EXT|INT\/EXT|I\/E)\.?\s+.+|(?:第\s*\d+\s*[集场]|内景|外景)[^\n]*)$/gim)]
  return matches.map((match, index) => ({
    end: matches[index + 1]?.index ?? value.length,
    id: `heading-${stableHash(match[0])}`,
    label: match[0].replace(/^#+\s*/, '').trim().slice(0, 500),
    start: match.index ?? 0,
    type: 'heading' as const,
  }))
}

const semanticForRange = (
  format: StoryDocumentFormat,
  before: string,
  after: string,
  hunk: Pick<StoryDocumentDiffHunk, 'afterEnd' | 'afterStart' | 'beforeEnd' | 'beforeStart'>,
): StoryDocumentDiffHunk['semantic'] => {
  const candidates = format === 'storyboard'
    ? [...storyboardRanges(after), ...storyboardRanges(before)]
    : [...headingRanges(after), ...headingRanges(before)]
  const current = candidates.find((range) => (
    (hunk.afterStart >= range.start && hunk.afterStart < range.end)
    || (hunk.afterStart === hunk.afterEnd && hunk.afterStart === range.start)
    || (hunk.beforeStart >= range.start && hunk.beforeStart < range.end)
    || (hunk.beforeStart === hunk.beforeEnd && hunk.beforeStart === range.start)
  ))
  return current
    ? { id: current.id, type: current.type, ...(current.label ? { label: current.label } : {}) }
    : undefined
}

export interface ComputeStoryDocumentDiffInput {
  after: string
  before: string
  format: StoryDocumentFormat
  fromVersion: number
  timeoutMs?: number
  toVersion: number
}

export const computeStoryDocumentDiff = (input: ComputeStoryDocumentDiffInput): StoryDocumentDiff => {
  const base = computeDocumentDiff({
    after: input.after,
    before: input.before,
    fromVersion: input.fromVersion,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    toVersion: input.toVersion,
  })
  return {
    ...base,
    format: input.format,
    // The neutral engine leaves `semantic` open; series names its own landmarks.
    hunks: base.hunks.map(({ semantic: _neutral, ...hunk }) => {
      const semantic = semanticForRange(input.format, input.before, input.after, hunk)
      return { ...hunk, ...(semantic ? { semantic } : {}) }
    }),
  }
}

export const applyStoryDocumentProposalDecisions = (input: {
  baseContent: string
  decisions: Record<string, StoryDocumentProposalDecision>
  diff: StoryDocumentDiff
}): { content?: string; pendingHunkIds: string[] } => applyDocumentProposalDecisions(input)

export type StoryDocumentThreeWayMergeResult =
  | { outcome: 'merged'; content: string }
  | { outcome: 'conflict'; conflicts: StoryDocumentMergeConflict[] }

export const mergeStoryDocumentThreeWay = (input: {
  base: string
  current: string
  format: StoryDocumentFormat
  proposed: string
}): StoryDocumentThreeWayMergeResult => mergeDocumentThreeWay(input)

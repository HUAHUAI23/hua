/**
 * What the import is about to do with a script whose episode numbering starts
 * over, and the two edits that resolve it.
 *
 * A short-drama script is often handed over with the same episodes written
 * twice: a rewritten pair in the middle, an alternate ending under a bracketed
 * label. Nothing downstream breaks — imported episodes are numbered by their
 * position, so a second take of 94-98 lands as 99-103 — but only the author
 * knows whether both takes should exist. So this describes the repeat, and the
 * dialog offers the two edits it might want, applied to the text itself.
 */
import { analyzeScriptSource, type EpisodeRestart } from '@mina/contracts/modules/series/script-source'

export interface EpisodeRestartNotice {
  /** Position in the analysis; an action addresses a restart by this. */
  index: number
  /** The episodes the repeated run declares. */
  from: number
  to: number
  /** 1-based source lines the repeated run occupies. */
  startLine: number
  endLine: number
  chars: number
  /**
   * The episode numbers this run will import as, counting from the first
   * episode of the import. Episodes are numbered by position, so a repeat is
   * carried rather than collided.
   */
  importedFrom: number
  importedTo: number
  /** A bracketed line the author put right before the run, when there is one. */
  label?: string
  /** Whether the earlier take covers the same episodes and can be replaced whole. */
  replaceable: boolean
}

export interface ScriptSourceNotice {
  /** Episode headings found in the screenplay body. */
  episodes: number
  restarts: EpisodeRestartNotice[]
  /** Lines of reference material the analysis keeps out of the import. */
  skippedLines: number
  /** Why this source cannot be imported at all, on the rare occasion it cannot. */
  blocked?: 'reference_only' | 'multiple_bodies'
}

const lineAt = (source: string, offset: number): number => {
  let line = 1
  for (let index = 0; index < offset; index += 1) if (source.charCodeAt(index) === 10) line += 1
  return line
}

const LABEL_LINE = /^[【[(（].{0,60}[】\])）]$/

/**
 * The bracketed line introducing a repeated run, with the blank lines between
 * it and the run. Dropping the run drops its label with it; anything else
 * leaves an orphan heading behind.
 */
const labelSpan = (source: string, restart: EpisodeRestart): { start: number; text: string } | undefined => {
  const before = source.slice(0, restart.start).split('\n')
  before.pop()
  let index = before.length - 1
  while (index >= 0 && before[index]!.trim() === '') index -= 1
  const line = before[index]?.trim()
  if (index < 0 || !line || !LABEL_LINE.test(line)) return undefined
  return { start: before.slice(0, index).reduce((offset, entry) => offset + entry.length + 1, 0), text: line }
}

export const describeScriptSource = (source: string): ScriptSourceNotice => {
  const analysis = analyzeScriptSource(source)
  const skipped = source.slice(0, analysis.bodyStart) + source.slice(analysis.bodyEnd)
  return {
    episodes: analysis.markers.length,
    skippedLines: skipped === '' ? 0 : skipped.split('\n').filter((line) => line.trim() !== '').length,
    restarts: analysis.restarts.map((restart, index) => {
      const label = labelSpan(source, restart)
      return {
        chars: restart.end - restart.start,
        endLine: lineAt(source, restart.end),
        from: restart.from,
        importedFrom: restart.markerIndex + 1,
        importedTo: restart.markerIndex + restart.length,
        index,
        ...(label ? { label: label.text } : {}),
        replaceable: restart.previous !== undefined,
        startLine: lineAt(source, restart.start),
        to: restart.to,
      }
    }),
    ...(analysis.issue ? { blocked: analysis.issue } : {}),
  }
}

/** Leave the repeated run out of the import. The author's own file is untouched. */
export const dropRestart = (source: string, index: number): string => {
  const restart = analyzeScriptSource(source).restarts[index]
  if (!restart) return source
  return source.slice(0, labelSpan(source, restart)?.start ?? restart.start) + source.slice(restart.end)
}

/**
 * Keep the repeated run and drop the earlier take it rewrites — along with the
 * label that only made sense while both were there.
 */
export const replaceWithRestart = (source: string, index: number): string => {
  const restart = analyzeScriptSource(source).restarts[index]
  if (!restart?.previous) return source
  return source.slice(0, restart.previous.start) + source.slice(restart.previous.end)
}

import { analyzeScriptSource, splitMarkedScriptForBatches } from '@mina/contracts/modules/series/script-source'

/**
 * Cutting a long paste into batches the AI can normalize well.
 *
 * Normalization degrades on very long sources, but a cut in the wrong
 * place costs more than a long batch: a scene split down the middle
 * normalizes badly on both sides, and the episode numbering either side
 * of it stops lining up. So every cut lands on a boundary the script
 * already has, and only falls back to raw lines when the text offers no
 * boundary at all.
 */

/** What one batch aims for. Batches land near this, not exactly on it. */
export const TARGET_BATCH_CHARS = 15_000
/** A batch may run over target to keep a unit whole, but not past this. */
export const MAX_BATCH_CHARS = 22_000
/** Below this a paste stays one batch: splitting buys nothing. */
export const AUTO_SPLIT_MIN_CHARS = 20_000

const EPISODE_HEADING = /^\s*第[\s0-9０-９一二三四五六七八九十百千零两]+集\s*$/u
const SCENE_HEADING = /^\s*(?:\d+\s*[-–—]\s*\d+|第\s*[0-9０-９一二三四五六七八九十百零]+\s*场)/u

/** Cut points, strongest first: a whole episode beats a whole scene. */
const boundaryTiers: ReadonlyArray<(line: string) => boolean> = [
  (line) => EPISODE_HEADING.test(line),
  (line) => SCENE_HEADING.test(line),
  (line) => line.trim() === '',
]

/**
 * Group lines into units that start at every boundary of `tier`. A unit
 * is the smallest thing this tier is willing to keep whole.
 */
const unitsAtTier = (lines: readonly string[], tier: number): string[] => {
  const matches = boundaryTiers[tier]
  if (!matches) {
    return lines.map((line) => line)
  }
  const units: string[][] = []
  for (const line of lines) {
    // A blank-line boundary opens a unit only once a previous one has
    // content, so runs of blank lines do not produce empty units.
    const starts = matches(line) && (tier < 2 ? true : units.at(-1)?.some((entry) => entry.trim() !== '') === true)
    if (units.length === 0 || starts) {
      units.push([line])
      continue
    }
    units.at(-1)?.push(line)
  }
  return units.map((unit) => unit.join('\n'))
}

/** Split one oversized unit using the next weaker boundary available. */
const splitUnit = (unit: string, tier: number): string[] => {
  if (unit.length <= MAX_BATCH_CHARS) {
    return [unit]
  }
  if (tier >= boundaryTiers.length) {
    // No boundary left. Cut on line ends so a line is never torn in half.
    const lines = unit.split('\n')
    const parts: string[] = []
    let current: string[] = []
    let size = 0
    for (const line of lines) {
      if (size > 0 && size + line.length + 1 > MAX_BATCH_CHARS) {
        parts.push(current.join('\n'))
        current = []
        size = 0
      }
      current.push(line)
      size += line.length + 1
    }
    if (current.length > 0) {
      parts.push(current.join('\n'))
    }
    return parts
  }
  return packUnits(unitsAtTier(unit.split('\n'), tier), tier + 1)
}

/** Fill batches to target without letting one run past the hard cap. */
const packUnits = (units: readonly string[], tier: number): string[] => {
  const batches: string[] = []
  let current = ''
  for (const unit of units) {
    for (const piece of splitUnit(unit, tier)) {
      if (current === '') {
        current = piece
        continue
      }
      const joined = `${current}\n${piece}`
      // Past target, a piece only joins when the batch is still small
      // enough that keeping it together beats starting a new one.
      if (current.length >= TARGET_BATCH_CHARS || joined.length > MAX_BATCH_CHARS) {
        batches.push(current)
        current = piece
        continue
      }
      current = joined
    }
  }
  if (current !== '') {
    batches.push(current)
  }
  return batches
}

/** The strongest tier that actually appears in this text. */
const strongestTier = (lines: readonly string[]): number => {
  for (const [tier, matches] of boundaryTiers.entries()) {
    if (lines.some((line) => matches(line))) {
      return tier
    }
  }
  return boundaryTiers.length
}

/**
 * The batches a paste will be imported as. One entry means the paste
 * stays whole — the common case, and the one the import dialog says
 * nothing about.
 */
export const splitScriptForBatches = (text: string): string[] => {
  const source = text
  if (source.trim() === '') {
    return []
  }
  // Never create extra episodes by splitting a long, explicitly marked episode at scene or line boundaries.
  const analysis = analyzeScriptSource(source)
  if (analysis.markers.length && !analysis.issue) {
    return splitMarkedScriptForBatches(source, source.length <= AUTO_SPLIT_MIN_CHARS ? AUTO_SPLIT_MIN_CHARS : MAX_BATCH_CHARS)
  }
  if (source.length <= AUTO_SPLIT_MIN_CHARS) {
    return [source]
  }
  const lines = source.split('\n')
  const tier = strongestTier(lines)
  const batches = packUnits(unitsAtTier(lines, tier), tier + 1)
  // Keep separators in the source payload itself. The durable queue can then
  // reconstruct the exact import without guessing how batches were separated.
  return batches.length > 0 ? batches.map((batch, index) => index < batches.length - 1 ? `${batch}\n` : batch) : [source]
}

/**
 * Whether two plans cut the text in the same places.
 *
 * The import dialog recomputes its plan from a textarea it does not
 * control, so the recomputation has to be idempotent: handing React a
 * new array holding the same strings would re-render, recompute, and
 * loop. Comparing first means an unstable dependency costs a wasted
 * comparison rather than an update loop.
 */
export const sameSegments = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((segment, index) => segment === right[index])

/** Merge one batch into the one after it, for a hand adjustment. */
export const mergeBatchForward = (batches: readonly string[], index: number): string[] => {
  const next = batches[index + 1]
  const current = batches[index]
  if (current === undefined || next === undefined) {
    return [...batches]
  }
  return [...batches.slice(0, index), `${current}${next}`, ...batches.slice(index + 2)]
}

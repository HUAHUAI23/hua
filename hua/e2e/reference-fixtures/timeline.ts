import { z } from 'zod'
import type { RangeMs } from './samples.ts'

/** Default Host limits from `hua/docs/modules/REF.md` §9. */
export const REF_DEFAULT_LIMITS = {
  maxRangeMs: 120_000,
  maxFrames: 48,
  maxBatchFrames: 8,
  minBatchCapacity: 2,
  fastCutWarnMs: 400,
} as const

export interface RefSamplingLimits {
  readonly maxRangeMs?: number
  readonly maxFrames?: number
  readonly fastCutWarnMs?: number
}

export interface SampleTimelineResult {
  readonly range: RangeMs
  readonly requestedTimesMs: readonly number[]
  readonly frameMs: readonly number[]
  readonly maxSampleGapMs: number
  readonly limitations: readonly string[]
}

export interface FrameBatchPlan {
  readonly batchIndex: number
  readonly frameMs: readonly number[]
  readonly overlapFromPrevMs?: number
}

export interface VisualShotSuggestion {
  readonly framing: string
  readonly camera: string
  readonly action: string
  readonly transition: string
  readonly refs: readonly string[]
  readonly imagePrompt?: string | undefined
  readonly videoPrompt: string
  readonly confidence?: 'high' | 'low' | undefined
}

export interface VisualBatchReplyInput {
  readonly batchIndex: number
  /** Raw JSON text returned by a vision model (may be malformed to test bad-batch handling). */
  readonly rawJson?: string
  /** Structured payload (alternative to `rawJson`). */
  readonly payload?: unknown
  /** Simulated provider/transport failure for this batch. */
  readonly transportError?: string
}

export interface RejectedCut {
  readonly batchIndex: number
  readonly cutMs: number
  readonly reason: 'fabricated-timestamp' | 'out-of-range'
}

export interface BatchFailure {
  readonly batchIndex: number
  readonly reason: 'malformed-json' | 'schema-invalid' | 'transport-error'
  readonly detail: string
  readonly gapRange: RangeMs
}

export interface MergedReferenceShot extends RangeMs {
  readonly shotIndex: number
  readonly frameMs: readonly number[]
  readonly framing: string
  readonly camera: string
  readonly action: string
  readonly transition: string
  readonly refs: readonly string[]
  readonly imagePrompt?: string
  readonly videoPrompt: string
  readonly limitations: readonly string[]
}

export interface MergedVisualAnalysis {
  readonly range: RangeMs
  readonly shots: readonly MergedReferenceShot[]
  readonly acceptedCutsMs: readonly number[]
  readonly deduplicatedCutsMs: readonly number[]
  readonly rejectedCuts: readonly RejectedCut[]
  readonly failedBatches: readonly BatchFailure[]
  readonly gaps: readonly RangeMs[]
  readonly canAdoptWholeRun: boolean
}

const VisualShotSchema = z.strictObject({
  framing: z.string().min(1),
  camera: z.string().min(1),
  action: z.string().min(1),
  transition: z.string().min(1),
  refs: z.array(z.string()),
  imagePrompt: z.string().min(1).optional(),
  videoPrompt: z.string().min(1),
  confidence: z.enum(['high', 'low']).optional(),
})

const VisualBatchReplySchema = z.strictObject({
  cuts: z.array(z.number()),
  shots: z.array(VisualShotSchema).min(1),
})

/** Validate a half-open source timeline range `[startMs, endMs)` against duration and limits. */
export function assertValidRange(
  range: RangeMs,
  durationMs: number,
  maxRangeMs: number = REF_DEFAULT_LIMITS.maxRangeMs,
): void {
  if (!Number.isSafeInteger(range.startMs) || !Number.isSafeInteger(range.endMs) || !Number.isSafeInteger(durationMs)) {
    throw new RangeError('Timeline range and duration must be safe integers in milliseconds')
  }
  if (range.startMs < 0 || range.startMs >= range.endMs || range.endMs > durationMs) {
    throw new RangeError(`Invalid sampling range [${range.startMs}, ${range.endMs}) for duration ${durationMs}`)
  }
  if (range.endMs - range.startMs > maxRangeMs) {
    throw new RangeError(`Sampling range ${range.endMs - range.startMs} ms exceeds limit ${maxRangeMs} ms`)
  }
}

/**
 * Compute equidistant integer-ms sampling timestamps within `[range.startMs, range.endMs)`,
 * always including `range.startMs` and the last decodable frame inside the range (`REF.md` §3.1).
 */
export function planSampleTimesMs(
  range: RangeMs,
  durationMs: number,
  lastDecodablePtsMs: number,
  maxFrames: number,
  limits: RefSamplingLimits = {},
): number[] {
  const maxRangeMs = limits.maxRangeMs ?? REF_DEFAULT_LIMITS.maxRangeMs
  const frameCap = limits.maxFrames ?? REF_DEFAULT_LIMITS.maxFrames
  assertValidRange(range, durationMs, maxRangeMs)
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > frameCap) {
    throw new RangeError(`maxFrames must be an integer in [1, ${frameCap}], got ${maxFrames}`)
  }
  if (!Number.isSafeInteger(lastDecodablePtsMs) || lastDecodablePtsMs < range.startMs || lastDecodablePtsMs >= range.endMs) {
    throw new RangeError(`lastDecodablePtsMs ${lastDecodablePtsMs} must lie inside [${range.startMs}, ${range.endMs})`)
  }
  if (maxFrames === 1 || lastDecodablePtsMs === range.startMs) {
    return [range.startMs]
  }
  const span = lastDecodablePtsMs - range.startMs
  const times: number[] = []
  for (let index = 0; index < maxFrames; index += 1) {
    const timeMs = range.startMs + Math.round((index * span) / (maxFrames - 1))
    if (times[times.length - 1] !== timeMs) {
      times.push(timeMs)
    }
  }
  return times
}

/**
 * Map requested sampling times onto actual displayed frame presentation timestamps (PTS),
 * clamp strictly to `[range.startMs, range.endMs)`, deduplicate and sort ascending, and emit
 * sampling limitations (single-frame no-camera-motion, fast-cut risk).
 */
export function resolveActualSampleTimeline(
  range: RangeMs,
  durationMs: number,
  actualFramePtsMs: readonly number[],
  maxFrames: number,
  limits: RefSamplingLimits = {},
): SampleTimelineResult {
  assertValidRange(range, durationMs, limits.maxRangeMs ?? REF_DEFAULT_LIMITS.maxRangeMs)
  const inRange = [...new Set(actualFramePtsMs)]
    .filter(pts => pts >= range.startMs && pts < range.endMs)
    .sort((a, b) => a - b)

  if (inRange.length === 0) {
    throw new RangeError(`No decodable frames inside [${range.startMs}, ${range.endMs})`)
  }

  const lastDecodablePtsMs = inRange[inRange.length - 1]!
  const requestedTimesMs = planSampleTimesMs(range, durationMs, lastDecodablePtsMs, maxFrames, limits)

  const resolvedSet = new Set<number>()
  for (const requestedMs of requestedTimesMs) {
    let displayed = inRange[0]!
    for (const pts of inRange) {
      if (pts <= requestedMs) {
        displayed = pts
      } else {
        break
      }
    }
    resolvedSet.add(displayed)
  }

  const frameMs = [...resolvedSet].sort((a, b) => a - b)
  let maxSampleGapMs = range.endMs - range.startMs
  if (frameMs.length > 1) {
    maxSampleGapMs = 0
    for (let index = 1; index < frameMs.length; index += 1) {
      const gap = frameMs[index]! - frameMs[index - 1]!
      if (gap > maxSampleGapMs) maxSampleGapMs = gap
    }
  }

  const limitations: string[] = []
  if (frameMs.length === 1) {
    limitations.push('single-frame-no-camera-motion')
  }
  const fastCutWarnMs = limits.fastCutWarnMs ?? REF_DEFAULT_LIMITS.fastCutWarnMs
  if (frameMs.length > 1 && maxSampleGapMs >= fastCutWarnMs) {
    limitations.push('fast-cut-missed-risk')
  }

  return {
    range,
    requestedTimesMs,
    frameMs,
    maxSampleGapMs,
    limitations,
  }
}

/**
 * Split sampled frame timestamps into consecutive batches of at most `maxBatchFrames` frames,
 * where adjacent batches share exactly 1 overlap frame as context (`REF.md` §3.1, §9).
 * `maxBatchFrames` must be at least 2; a 1-frame clip produces a single 1-frame batch.
 */
export function splitFrameBatches(
  frameMs: readonly number[],
  maxBatchFrames: number = REF_DEFAULT_LIMITS.maxBatchFrames,
): FrameBatchPlan[] {
  if (!Number.isSafeInteger(maxBatchFrames) || maxBatchFrames < REF_DEFAULT_LIMITS.minBatchCapacity) {
    throw new RangeError(`maxBatchFrames must be an integer >= ${REF_DEFAULT_LIMITS.minBatchCapacity}, got ${maxBatchFrames}`)
  }
  if (frameMs.length === 0) {
    throw new RangeError('Cannot split an empty frame list into batches')
  }
  if (frameMs.length === 1) {
    return [{ batchIndex: 0, frameMs: [frameMs[0]!] }]
  }

  const batches: FrameBatchPlan[] = []
  const step = maxBatchFrames - 1
  for (let start = 0; start < frameMs.length; start += step) {
    const slice = frameMs.slice(start, start + maxBatchFrames)
    const batchIndex = batches.length
    batches.push({
      batchIndex,
      frameMs: slice,
      ...(batchIndex > 0 && slice[0] !== undefined ? { overlapFromPrevMs: slice[0] } : {}),
    })
    if (start + maxBatchFrames >= frameMs.length) break
  }
  return batches
}

interface ParsedBatchOutcome {
  readonly batch: FrameBatchPlan
  readonly ok: boolean
  readonly validCuts: readonly number[]
  readonly shots: readonly VisualShotSuggestion[]
  readonly failure?: BatchFailure
}

function spanForBatch(
  range: RangeMs,
  batches: readonly FrameBatchPlan[],
  batchIndex: number,
): RangeMs {
  const batch = batches[batchIndex]!
  const startMs = batchIndex === 0 ? range.startMs : batch.frameMs[0]!
  const endMs = batchIndex === batches.length - 1 ? range.endMs : batch.frameMs[batch.frameMs.length - 1]!
  return { startMs, endMs }
}

/**
 * Offline verifier and merger for batched visual-model replies (`REF.md` §3.1, §9, §10):
 * - Rejects fabricated / out-of-batch cut timestamps.
 * - Deduplicates cross-batch overlap cuts and assigns each cut strictly to the later half-open interval.
 * - Closes healthy spans into contiguous half-open `[startMs, endMs)` intervals.
 * - On bad-batch replies, preserves previewable shots from healthy batches, records explicit gap
 *   intervals, and sets `canAdoptWholeRun = false`.
 */
export function mergeVisualBatchReplies(
  range: RangeMs,
  batches: readonly FrameBatchPlan[],
  replies: readonly VisualBatchReplyInput[],
  options: { fastCutWarnMs?: number } = {},
): MergedVisualAnalysis {
  if (batches.length === 0) {
    throw new RangeError('At least one batch is required')
  }

  const fastCutWarnMs = options.fastCutWarnMs ?? REF_DEFAULT_LIMITS.fastCutWarnMs
  const allFrames = [...new Set(batches.flatMap(batch => batch.frameMs))].sort((a, b) => a - b)
  const isSingleFrameClip = allFrames.length === 1
  const replyByBatch = new Map<number, VisualBatchReplyInput>()
  for (const reply of replies) {
    replyByBatch.set(reply.batchIndex, reply)
  }

  const rejectedCuts: RejectedCut[] = []
  const failedBatches: BatchFailure[] = []
  const seenCuts = new Set<number>()
  const deduplicatedCutsSet = new Set<number>()
  const outcomes: ParsedBatchOutcome[] = []

  for (const batch of batches) {
    const reply = replyByBatch.get(batch.batchIndex)
    const batchSpan = spanForBatch(range, batches, batch.batchIndex)
    if (!reply) {
      const failure: BatchFailure = {
        batchIndex: batch.batchIndex,
        reason: 'transport-error',
        detail: `Missing reply for batch ${batch.batchIndex}`,
        gapRange: batchSpan,
      }
      failedBatches.push(failure)
      outcomes.push({ batch, ok: false, validCuts: [], shots: [], failure })
      continue
    }

    if (reply.transportError) {
      const failure: BatchFailure = {
        batchIndex: batch.batchIndex,
        reason: 'transport-error',
        detail: reply.transportError,
        gapRange: batchSpan,
      }
      failedBatches.push(failure)
      outcomes.push({ batch, ok: false, validCuts: [], shots: [], failure })
      continue
    }

    let parsedPayload: unknown = reply.payload
    if (reply.rawJson !== undefined) {
      try {
        parsedPayload = JSON.parse(reply.rawJson)
      } catch (error) {
        const failure: BatchFailure = {
          batchIndex: batch.batchIndex,
          reason: 'malformed-json',
          detail: error instanceof Error ? error.message : 'Invalid JSON',
          gapRange: batchSpan,
        }
        failedBatches.push(failure)
        outcomes.push({ batch, ok: false, validCuts: [], shots: [], failure })
        continue
      }
    }

    const validated = VisualBatchReplySchema.safeParse(parsedPayload)
    if (!validated.success) {
      const failure: BatchFailure = {
        batchIndex: batch.batchIndex,
        reason: 'schema-invalid',
        detail: validated.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '),
        gapRange: batchSpan,
      }
      failedBatches.push(failure)
      outcomes.push({ batch, ok: false, validCuts: [], shots: [], failure })
      continue
    }

    const batchFrameSet = new Set(batch.frameMs)
    const validCutsForBatch: number[] = []
    for (const cutMs of validated.data.cuts) {
      if (!Number.isSafeInteger(cutMs) || cutMs <= range.startMs || cutMs >= range.endMs) {
        rejectedCuts.push({ batchIndex: batch.batchIndex, cutMs, reason: 'out-of-range' })
        continue
      }
      if (!batchFrameSet.has(cutMs)) {
        rejectedCuts.push({ batchIndex: batch.batchIndex, cutMs, reason: 'fabricated-timestamp' })
        continue
      }
      if (seenCuts.has(cutMs)) {
        deduplicatedCutsSet.add(cutMs)
      } else {
        seenCuts.add(cutMs)
      }
      validCutsForBatch.push(cutMs)
    }

    outcomes.push({
      batch,
      ok: true,
      validCuts: [...new Set(validCutsForBatch)].sort((a, b) => a - b),
      shots: validated.data.shots,
    })
  }

  // Group consecutive healthy batches into contiguous previewable spans, and failed batches into merged gaps.
  const shots: MergedReferenceShot[] = []
  const gaps: RangeMs[] = []
  let shotCounter = 0

  let cursor = 0
  while (cursor < outcomes.length) {
    if (!outcomes[cursor]!.ok) {
      const startGap = outcomes[cursor]!.failure!.gapRange.startMs
      let endGap = outcomes[cursor]!.failure!.gapRange.endMs
      while (cursor + 1 < outcomes.length && !outcomes[cursor + 1]!.ok) {
        cursor += 1
        endGap = outcomes[cursor]!.failure!.gapRange.endMs
      }
      gaps.push({ startMs: startGap, endMs: endGap })
      cursor += 1
      continue
    }

    const runStartIdx = cursor
    while (cursor + 1 < outcomes.length && outcomes[cursor + 1]!.ok) {
      cursor += 1
    }
    const runEndIdx = cursor

    const spanStartMs = spanForBatch(range, batches, runStartIdx).startMs
    const spanEndMs = spanForBatch(range, batches, runEndIdx).endMs
    const spanOutcomes = outcomes.slice(runStartIdx, runEndIdx + 1)

    const spanCuts = [...new Set(spanOutcomes.flatMap(outcome => outcome.validCuts))]
      .filter(cutMs => cutMs > spanStartMs && cutMs < spanEndMs)
      .sort((a, b) => a - b)

    const boundaries = [spanStartMs, ...spanCuts, spanEndMs]
    const suggestionPool = spanOutcomes.flatMap(outcome => outcome.shots)

    for (let index = 0; index < boundaries.length - 1; index += 1) {
      const startMs = boundaries[index]!
      const endMs = boundaries[index + 1]!
      const shotFrames = allFrames.filter(t => t >= startMs && t < endMs)
      const suggestion = suggestionPool[Math.min(index, suggestionPool.length - 1)]!
      const limitations: string[] = []
      if (isSingleFrameClip) {
        limitations.push('single-frame-no-camera-motion')
      }
      if (!isSingleFrameClip && (shotFrames.length <= 1 || endMs - startMs < fastCutWarnMs || suggestion.confidence === 'low')) {
        limitations.push('fast-cut-or-low-confidence')
      }
      shotCounter += 1
      shots.push({
        shotIndex: shotCounter,
        startMs,
        endMs,
        frameMs: shotFrames,
        framing: suggestion.framing,
        camera: suggestion.camera,
        action: suggestion.action,
        transition: suggestion.transition,
        refs: [...suggestion.refs],
        ...(suggestion.imagePrompt ? { imagePrompt: suggestion.imagePrompt } : {}),
        videoPrompt: suggestion.videoPrompt,
        limitations,
      })
    }

    cursor += 1
  }

  return {
    range,
    shots,
    acceptedCutsMs: [...seenCuts].sort((a, b) => a - b),
    deduplicatedCutsMs: [...deduplicatedCutsSet].sort((a, b) => a - b),
    rejectedCuts,
    failedBatches,
    gaps,
    canAdoptWholeRun: failedBatches.length === 0,
  }
}

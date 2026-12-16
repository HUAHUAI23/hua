import { createHash } from 'node:crypto'
import { z } from 'zod'

export const VIDEO_REV = '2'
export interface VideoLimits {
  maxFrames: number
  maxFrameDurationMs: number
  maxFrameBytes: number
}

export type VideoRequest =
  | { kind: 'poster' }
  | { kind: 'tail_frame' }
  | { kind: 'frames'; timesMs: readonly number[] }
  | { kind: 'frames'; intervalMs: number; startMs?: number; endMs?: number }

export interface VideoSource {
  width: number
  height: number
  durationMs: number
}

const time = z.int().nonnegative()
const interval = z.strictObject({
  kind: z.literal('frames'), intervalMs: z.int().positive(), startMs: time.default(0), endMs: time.optional(),
})

/** Expand a half-open interval only after checking the count. Preserve explicit request order. */
export function videoRecipe(input: unknown, durationMs: number, limits: VideoLimits) {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) throw new RangeError('Invalid video duration')
  const request = z.union([
    z.strictObject({ kind: z.literal('poster') }),
    z.strictObject({ kind: z.literal('tail_frame') }),
    z.strictObject({ kind: z.literal('frames'), timesMs: z.array(time.lt(durationMs)).min(1).max(limits.maxFrames) }),
    interval,
  ]).parse(input)
  const kind = request.kind
  let timesMs: number[] = []
  if (request.kind === 'frames') {
    if (durationMs > limits.maxFrameDurationMs) throw new RangeError('Video exceeds sampling duration limit')
    if ('timesMs' in request) {
      timesMs = request.timesMs
    } else {
      const { startMs, intervalMs, endMs = durationMs } = request
      const count = Math.ceil((endMs - startMs) / intervalMs)
      if (endMs > durationMs || count < 1 || count > limits.maxFrames) throw new RangeError('Invalid sampling interval')
      timesMs = Array.from({ length: count }, (_, index) => startMs + index * intervalMs)
    }
  }
  const paramsHash = createHash('sha256').update(JSON.stringify(timesMs)).digest('hex')
  return { kind, timesMs, paramsHash, generatorVersion: VIDEO_REV }
}

export type VideoRecipe = ReturnType<typeof videoRecipe>

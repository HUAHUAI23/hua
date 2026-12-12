/**
 * Choosing the frame a continuation starts from (docs/design/agent-plaza/37 §2). The literal last
 * frame of a generated video is often a fade to black, a flash to white or a smear of motion blur;
 * a shot continuing from it would open on that. Within the final second (and after the last cut in
 * it), the latest frame that is neither flat nor blurred is the junction. What was passed over is
 * recorded, so the seam, the review and the cut can be told the fact.
 */

/** Side of the small grey frames measured; distortion of the aspect does not matter for these measures. */
export const TAIL_PROBE_SIZE = 128
export const TAIL_WINDOW_SECONDS = 1

export interface TailFrameStats {
  /** Mean luma, 0–255. */
  mean: number
  /** Luma standard deviation: near zero is a flat (black, white or single-colour) picture. */
  spread: number
  /** Variance of the Laplacian: lower is blurrier. */
  sharpness: number
  /** Mean absolute difference from the previous frame (0 for the first). */
  change: number
}

export type TailSkipReason = 'fade_dark' | 'flash_bright' | 'flat' | 'blur'

export interface TailFrameChoice {
  /** Index into the measured frames. */
  index: number
  /** Frames after the chosen one, up to the video's end. */
  framesFromEnd: number
  /** Why the frames after it were passed over, in the order met walking back from the end. */
  skipped: TailSkipReason[]
  /** Every frame after the last cut is flat: the shot itself ends on black, white or a single colour. */
  endsFlat?: 'fade_dark' | 'flash_bright' | 'flat'
}

const FLAT_SPREAD = 6
const DARK_MEAN = 40
const BRIGHT_MEAN = 215
const CUT_CHANGE = 28
const RAMP_STEP = 1.5
const BLUR_RATIO = 0.35

const flatKind = (frame: TailFrameStats): 'fade_dark' | 'flash_bright' | 'flat' | undefined => {
  if (frame.spread >= FLAT_SPREAD) return undefined
  return frame.mean < DARK_MEAN ? 'fade_dark' : frame.mean > BRIGHT_MEAN ? 'flash_bright' : 'flat'
}

const median = (values: readonly number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]!
}

/** Measures `count` grey frames of `size`×`size` bytes laid end to end. */
export const measureTailFrames = (grey: Uint8Array, size: number, count: number): TailFrameStats[] => {
  const area = size * size
  const frames: TailFrameStats[] = []
  for (let frame = 0; frame < count; frame++) {
    const base = frame * area
    let sum = 0, squares = 0, change = 0
    for (let pixel = 0; pixel < area; pixel++) {
      const value = grey[base + pixel]!
      sum += value
      squares += value * value
      if (frame > 0) change += Math.abs(value - grey[base - area + pixel]!)
    }
    const mean = sum / area
    let lapSum = 0, lapSquares = 0, lapCount = 0
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const at = base + y * size + x
        const laplacian = 4 * grey[at]! - grey[at - 1]! - grey[at + 1]! - grey[at - size]! - grey[at + size]!
        lapSum += laplacian
        lapSquares += laplacian * laplacian
        lapCount++
      }
    }
    const lapMean = lapCount ? lapSum / lapCount : 0
    frames.push({
      mean,
      spread: Math.sqrt(Math.max(0, squares / area - mean * mean)),
      sharpness: lapCount ? lapSquares / lapCount - lapMean * lapMean : 0,
      change: frame > 0 ? change / area : 0,
    })
  }
  return frames
}

/** The junction frame among the measured tail frames (oldest first, the last one is the video's last frame). */
export const selectTailFrame = (frames: readonly TailFrameStats[]): TailFrameChoice => {
  const last = frames.length - 1
  if (last < 0) throw new Error('No frames to choose a tail frame from.')
  // The last cut between two pictures (not a cut into black or white): frames before it are another composition.
  const typicalChange = median(frames.slice(1).map(frame => frame.change))
  let start = 0
  for (let index = last; index > 0; index--) {
    const frame = frames[index]!
    if (frame.change > Math.max(CUT_CHANGE, 4 * typicalChange) && !flatKind(frame) && !flatKind(frames[index - 1]!)) { start = index; break }
  }
  const skipped: TailSkipReason[] = []
  const skip = (reason: TailSkipReason) => { if (!skipped.includes(reason)) skipped.push(reason) }
  let chosen = last
  let tailFlat: ReturnType<typeof flatKind>
  while (chosen >= start && flatKind(frames[chosen]!)) {
    tailFlat ??= flatKind(frames[chosen]!)
    skip(flatKind(frames[chosen]!)!)
    chosen--
  }
  if (chosen < start) return { index: last, framesFromEnd: 0, skipped: [], endsFlat: tailFlat ?? 'flat' }
  // A fade or a flash ramps into its flat frames: walk back to where the ramp began.
  if (tailFlat === 'fade_dark' || tailFlat === 'flash_bright') {
    const ramping = (index: number) => tailFlat === 'fade_dark'
      ? frames[index - 1]!.mean > frames[index]!.mean + RAMP_STEP
      : frames[index - 1]!.mean < frames[index]!.mean - RAMP_STEP
    while (chosen > start && ramping(chosen)) chosen--
  }
  const sharpest = Math.max(...frames.slice(start, chosen + 1).filter(frame => !flatKind(frame)).map(frame => frame.sharpness))
  const blurred = (index: number) => frames[index]!.sharpness < BLUR_RATIO * sharpest
  if (blurred(chosen)) {
    skip('blur')
    while (chosen > start && blurred(chosen)) chosen--
  }
  return { index: chosen, framesFromEnd: last - chosen, skipped: chosen === last ? [] : skipped }
}

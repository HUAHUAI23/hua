export const edge = 128
const pixels = edge * edge
// Bound the analysis buffer even if a container declares a misleading frame rate.
export const maxTailFrames = 240

/** Compare luma on small full-range grayscale samples, never on compressed PNG bytes. */
function measure(frame: Buffer) {
  let sum = 0
  let dark = 0
  let bright = 0
  for (const value of frame) {
    sum += value
    if (value <= 12) dark++
    if (value >= 243) bright++
  }
  return { mean: sum / pixels, blank: Math.max(dark, bright) >= pixels * 0.98 }
}

/** Return a decode index relative to the same one-second seek used to render the PNG. */
export function selectTail(samples: Buffer) {
  const count = samples.length / pixels
  if (!Number.isInteger(count) || !count || count > maxTailFrames) throw new RangeError('Invalid tail sample count')
  const frames = Array.from({ length: count }, (_, i) => measure(samples.subarray(i * pixels, (i + 1) * pixels)))
  const last = frames.findLastIndex(frame => !frame.blank)
  if (last < 0) return { index: count - 1, tailEndsFlat: true }
  let index = last
  // A gradual fade can leave several nonblank frames nearly black or white.
  const end = frames.at(-1)?.mean
  if (end === undefined) throw new RangeError('Missing final sample')
  if (end < 32 || end > 223) {
    const direction = end < 32 ? -1 : 1
    while (index > 0) {
      const current = frames[index]
      const prior = frames[index - 1]
      if (!current || !prior || prior.blank) break
      const delta = direction * (current.mean - prior.mean)
      if (delta < 1 || delta > 64) break
      index--
    }
    if (last - index < 2) index = last
  }
  return { index, tailEndsFlat: false }
}

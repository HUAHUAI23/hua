/** A short video's shots (up to 8) are all written at once; the step waits for its slowest shot, not for a second round. */
export const MIN_STORYBOARD_FAN_OUT_LIMIT = 8
export const MAX_STORYBOARD_FAN_OUT_LIMIT = 16

export const storyboardFanOutLimit = (shotCount: number): number => {
  if (shotCount <= 0) {
    return 0
  }
  return Math.min(
    MAX_STORYBOARD_FAN_OUT_LIMIT,
    Math.max(MIN_STORYBOARD_FAN_OUT_LIMIT, Math.ceil(shotCount / 5)),
  )
}

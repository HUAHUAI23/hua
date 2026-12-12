/** A short video's asset states (up to 8) are all planned at once. */
export const MIN_IMAGE_PROMPT_FAN_OUT_LIMIT = 8
export const MAX_IMAGE_PROMPT_FAN_OUT_LIMIT = 16

export const imagePromptFanOutLimit = (targetCount: number): number => {
  if (targetCount <= 0) {
    return 0
  }
  return Math.min(
    MAX_IMAGE_PROMPT_FAN_OUT_LIMIT,
    Math.max(MIN_IMAGE_PROMPT_FAN_OUT_LIMIT, Math.ceil(targetCount / 5)),
  )
}

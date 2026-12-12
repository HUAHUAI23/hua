/**
 * Screen time from the page, not from the model's guess. The rates are
 * the ones the screenplay prompt already teaches: ordinary Chinese
 * dialogue runs about 4.5 characters per second, and every action beat
 * carries about two seconds of screen time on top.
 *
 * This is an estimate for the episode's duration target, not a promise
 * about the cut; a user-stated per-episode duration always wins.
 */
const CHARS_PER_SECOND = 4.5
const SECONDS_PER_ACTION_BEAT = 2
const MIN_SECONDS = 15
const MAX_SECONDS = 3_600

/** Lines that are action/description rather than spoken text. */
const isActionLine = (line: string): boolean =>
  /^[△▲]/.test(line) || /^\s*[（(【[]/.test(line)

/** "角色（语气）：台词" — the spoken part is what takes screen time. */
const spokenText = (line: string): string | undefined => {
  const match = /^[^：:]{1,30}[：:](.*)$/.exec(line)
  return match?.[1]?.trim() || undefined
}

export const estimateEpisodeSeconds = (scriptText: string): number => {
  let dialogueChars = 0
  let actionBeats = 0
  for (const rawLine of scriptText.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    if (isActionLine(line)) {
      actionBeats += 1
      continue
    }
    const spoken = spokenText(line)
    if (spoken) {
      dialogueChars += spoken.length
      continue
    }
    // Scene headings and stray prose read as staging time, not speech.
    actionBeats += 1
  }
  const seconds = Math.round(dialogueChars / CHARS_PER_SECOND + actionBeats * SECONDS_PER_ACTION_BEAT)
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, seconds))
}

/**
 * The duration target for one episode: what the user asked for when
 * they stated one, otherwise what the page suggests.
 */
export const episodeDurationTarget = (input: {
  requestedSeconds?: number | undefined
  scriptText: string
}): number =>
  input.requestedSeconds
    ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(input.requestedSeconds)))
    : estimateEpisodeSeconds(input.scriptText)

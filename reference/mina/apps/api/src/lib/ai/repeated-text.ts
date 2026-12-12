/** A passage shorter than this repeating is left alone: short phrases legitimately recur. */
export const MIN_REPEATED_PASSAGE = 24

/**
 * When a reply opens with a passage that is then sent again at once, word for word (only
 * whitespace between the two), keeps it once. Some relays join a model's opening message and its
 * final message into one reply; the second copy carries nothing new. Anything that is not an
 * exact repeat of the opening is kept as written.
 */
export const collapseRepeatedLead = (text: string): string => {
  const probe = text.slice(0, MIN_REPEATED_PASSAGE)
  if (probe.length < MIN_REPEATED_PASSAGE || !probe.trim()) return text
  for (let at = text.indexOf(probe, 1); at > 0 && at * 2 <= text.length + MIN_REPEATED_PASSAGE; at = text.indexOf(probe, at + 1)) {
    const passage = text.slice(0, at).trimEnd()
    if (passage.length < MIN_REPEATED_PASSAGE) continue
    if (text.startsWith(passage, at)) return passage + text.slice(at + passage.length)
  }
  return text
}

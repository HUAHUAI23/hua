import type { ParsedStoryboardShot } from '../../compiler/compiler-types'

/**
 * The shots on either side of the one being generated, for continuity
 * of staging and motion.
 *
 * The current shot is deliberately absent: it follows immediately as
 * the call's source text, and sending it twice under two different
 * headings makes the model treat the repetition as emphasis or as two
 * separate beats.
 */
export const buildNeighborWindow = (
  shots: ParsedStoryboardShot[],
  index: number,
): string => {
  const previous = shots[index - 1]
  const next = shots[index + 1]
  if (!previous && !next) return ''
  const reference = (shot: ParsedStoryboardShot) => {
    return {
      shotIndex: shot.index,
      shotId: shot.shotId,
      // Preserve the authored context. The prompt scopes generation to the
      // current shot; prose parsing must not silently remove reference lines.
      continuity: shot.body,
    }
  }
  return ['## Continuity references — do not generate these shots or replay their actions',
    JSON.stringify({ previous: previous ? reference(previous) : null, next: next ? reference(next) : null }),
  ].join('\n')
}

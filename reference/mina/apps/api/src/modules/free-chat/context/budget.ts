import { MIN_OUTPUT_ROOM } from '../../../lib/ai/request-budget'

/** Message framing overhead, shared by admission and context assembly. */
export const CONTEXT_OVERHEAD_TOKENS = 512
const HISTORY_TARGET_TOKENS = 64_000
const PREFERRED_OUTPUT_ROOM = 16_000

/** Unknown means no configured/learned hard ceiling, just as in the routed model. */
export const fitsFreeChatInput = (inputTokens: number, windowTokens: number | undefined): boolean =>
  windowTokens === undefined || inputTokens + MIN_OUTPUT_ROOM <= windowTokens

/** Keep history bounded without treating the history target as the model's capacity.
 * On known windows, shrink the preferred output reservation before rejecting input. */
export const freeChatHistoryBudget = (fixedTokens: number, windowTokens: number | undefined): number => {
  // An unknown model must not lose all conversation memory just because its fixed system
  // prompt is longer than our history target. Bound history separately from mandatory input.
  if (windowTokens === undefined) return HISTORY_TARGET_TOKENS - PREFERRED_OUTPUT_ROOM
  const room = windowTokens - fixedTokens
  const output = Math.min(PREFERRED_OUTPUT_ROOM, Math.max(MIN_OUTPUT_ROOM, room))
  return Math.max(0, room - output)
}

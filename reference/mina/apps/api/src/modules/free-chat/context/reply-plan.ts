import type { AutoCompaction } from '@mina/contracts/modules/free-chat'
import { COMPACTION_DETAIL_TOKENS } from '@mina/contracts/modules/free-chat'

import { sumTokens, type Turn } from './turns'

/** Once trimming starts it drops this many turns at a time, so the cached prompt prefix survives several turns. */
export const TRIM_STEP_TURNS = 8

export interface WindowPlan { kept: Turn[]; omitted: number }

export interface ReplyPlan extends WindowPlan {
  /** Older turns to fold into a new rolling summary before replying. */
  fold?: Turn[]
  trigger?: 'auto' | 'overflow'
  /** Verbatim history to use instead if folding fails. */
  fallback?: WindowPlan
}

/** Newest turns that fit the budget; whole turns only, oldest dropped first in steps. */
export const slidingWindow = (turns: readonly Turn[], budget: number): WindowPlan => {
  if (sumTokens(turns) <= budget) return { kept: [...turns], omitted: 0 }
  let drop = 0
  let total = sumTokens(turns)
  while (drop < turns.length && total > budget) { total -= turns[drop]!.tokens; drop += 1 }
  const omitted = Math.min(turns.length, Math.ceil(drop / TRIM_STEP_TURNS) * TRIM_STEP_TURNS)
  return { kept: turns.slice(omitted), omitted }
}

/**
 * Decide what a reply sees (docs/design/free-chat/01 §3.7): with auto compaction on, a lane past
 * its threshold — or past the model's budget — folds all but its recent turns into the summary;
 * otherwise the newest turns that fit are kept verbatim.
 */
export const planReply = (turns: readonly Turn[], budget: number, settings: AutoCompaction): ReplyPlan => {
  const window = slidingWindow(turns, budget)
  if (!settings.enabled) return window
  const overThreshold = turns.length > settings.afterTurns
  const overBudget = window.omitted > 0
  if (!overThreshold && !overBudget) return window
  // Leave room for the summary the fold will produce.
  const room = budget - COMPACTION_DETAIL_TOKENS[settings.detail]
  let keep = Math.min(settings.keepRecentTurns, turns.length)
  while (keep > 0 && sumTokens(turns.slice(turns.length - keep)) > room) keep -= 1
  const fold = turns.slice(0, turns.length - keep)
  if (!fold.length) return window
  return { kept: turns.slice(turns.length - keep), omitted: 0, fold, trigger: overThreshold ? 'auto' : 'overflow', fallback: window }
}

import { describe, expect, test } from 'bun:test'
import { DEFAULT_AUTO_COMPACTION } from '@mina/contracts/modules/free-chat'

import type { Turn } from './turns'
import { planReply, slidingWindow, TRIM_STEP_TURNS } from './reply-plan'

const turns = (count: number, tokens = 100): Turn[] => Array.from({ length: count }, (_, index) => ({
  laneId: 'L', userOrder: index * 2, tokens,
  user: { id: `u${index}`, role: 'user', status: 'sent', orderIndex: index * 2, tokenEstimate: tokens / 2, preview: '' },
  assistant: { id: `a${index}`, role: 'assistant', status: 'sent', orderIndex: index * 2 + 1, tokenEstimate: tokens / 2, preview: '' },
}))

describe('free chat reply planning', () => {
  test('keeps everything that fits', () => {
    expect(slidingWindow(turns(5), 1_000)).toMatchObject({ omitted: 0 })
  })

  test('drops whole turns from the oldest end, in steps that keep the prefix stable', () => {
    const plan = slidingWindow(turns(30), 2_000)
    expect(plan.omitted % TRIM_STEP_TURNS).toBe(0)
    expect(plan.kept.length).toBe(30 - plan.omitted)
    expect(plan.kept.reduce((total, turn) => total + turn.tokens, 0)).toBeLessThanOrEqual(2_000)
  })

  test('auto compaction folds all but the recent turns once past the threshold', () => {
    const plan = planReply(turns(21), 100_000, { ...DEFAULT_AUTO_COMPACTION, enabled: true, afterTurns: 20, keepRecentTurns: 6 })
    expect(plan.fold?.length).toBe(15)
    expect(plan.kept.length).toBe(6)
    expect(plan.trigger).toBe('auto')
    expect(plan.fallback?.omitted).toBe(0)
  })

  test('auto compaction also replaces trimming when the window overflows', () => {
    const plan = planReply(turns(10, 1_000), 8_000, { ...DEFAULT_AUTO_COMPACTION, enabled: true, afterTurns: 50, keepRecentTurns: 3, detail: 'brief' })
    expect(plan.trigger).toBe('overflow')
    expect(plan.fold?.length).toBe(7)
  })

  test('below the threshold nothing is folded', () => {
    expect(planReply(turns(5), 100_000, { ...DEFAULT_AUTO_COMPACTION, enabled: true }).fold).toBeUndefined()
  })
})

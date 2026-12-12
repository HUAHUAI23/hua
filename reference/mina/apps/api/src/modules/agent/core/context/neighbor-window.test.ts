import { describe, expect, test } from 'bun:test'
import type { ParsedStoryboardShot } from '../../compiler/compiler-types'

import { buildNeighborWindow } from './neighbor-window'

const shot = (index: number): ParsedStoryboardShot => ({
  body: `Shot ${index} body.`,
  index,
  raw: `#shot ${index}\n---\nShot ${index} body.`,
})

describe('buildNeighborWindow', () => {
  test('carries the shots on either side and never the current one', () => {
    const window = buildNeighborWindow([shot(1), shot(2), shot(3)], 1)
    expect(JSON.parse(window.split('\n')[1]!)).toEqual({
      previous: { shotIndex: 1, continuity: 'Shot 1 body.' },
      next: { shotIndex: 3, continuity: 'Shot 3 body.' },
    })
    // The current shot follows as the call's source text; repeating it
    // here reads to the model as emphasis or as a second beat.
    expect(window).not.toContain('Shot 2 body.')
  })

  test('the ends of a storyboard carry one neighbour', () => {
    expect(JSON.parse(buildNeighborWindow([shot(1), shot(2)], 0).split('\n')[1]!).previous).toBeNull()
    expect(JSON.parse(buildNeighborWindow([shot(1), shot(2)], 1).split('\n')[1]!).next).toBeNull()
    expect(buildNeighborWindow([shot(1)], 0)).toBe('')
  })

  test('preserves adjacent prose and identity as explicitly labelled reference context', () => {
    const next = { ...shot(2), shotId: 'sh_next', body: '酒店，人物站在桌边。\n父亲（OS）：“你哪里也去不了。”\n收尾：青年走向门口。' }
    const window = buildNeighborWindow([shot(1), next], 0)
    expect(window).toContain('do not generate')
    expect(window).toContain('sh_next')
    expect(window).toContain('青年走向门口')
    expect(window).toContain('你哪里也去不了')
  })
})

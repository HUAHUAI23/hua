import { describe, expect, test } from 'bun:test'

import { inOrder } from './chain'

describe('watching several materials', () => {
  test('a few at a time, each result in the order asked', async () => {
    let running = 0, peak = 0
    const results = await inOrder([30, 5, 20, 1, 10], 3, async delay => {
      running += 1; peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, delay))
      running -= 1
      return `done ${delay}`
    })
    expect(results).toEqual(['done 30', 'done 5', 'done 20', 'done 1', 'done 10'])
    expect(peak).toBe(3)
  })
})

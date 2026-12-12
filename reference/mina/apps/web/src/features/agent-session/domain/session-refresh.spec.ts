import { describe, expect, test } from 'bun:test'
import type { QueryKey } from '@tanstack/react-query'

import { createRefreshCoalescer } from './session-refresh'

const manualTimer = () => {
  const pending = new Map<number, () => void>()
  let next = 0
  return {
    set: (run: () => void) => { pending.set(++next, run); return next },
    clear: (handle: unknown) => { pending.delete(handle as number) },
    elapse: () => { const runs = [...pending.values()]; pending.clear(); for (const run of runs) run() },
    size: () => pending.size,
  }
}

describe('session refresh coalescing', () => {
  test('a single signal re-reads at once and nothing more', () => {
    const timer = manualTimer(), reads: QueryKey[] = []
    const coalescer = createRefreshCoalescer(key => reads.push(key), 1_500, timer)
    coalescer.request(['agents', 'session', 's1'])
    expect(reads).toEqual([['agents', 'session', 's1']])
    timer.elapse()
    expect(reads).toHaveLength(1)
    expect(timer.size()).toBe(0)
  })

  test('a burst inside the window re-reads once at once and once when the window closes', () => {
    const timer = manualTimer(), reads: QueryKey[] = []
    const coalescer = createRefreshCoalescer(key => reads.push(key), 1_500, timer)
    for (let index = 0; index < 5; index += 1) coalescer.request(['agents', 'session', 's1'])
    expect(reads).toHaveLength(1)
    timer.elapse()
    expect(reads).toHaveLength(2)
    timer.elapse()
    expect(reads).toHaveLength(2)
  })

  test('each query has its own window', () => {
    const timer = manualTimer(), reads: string[] = []
    const coalescer = createRefreshCoalescer(key => reads.push(JSON.stringify(key)), 1_500, timer)
    coalescer.request(['session']); coalescer.request(['workspace']); coalescer.request(['session'])
    expect(reads).toEqual(['["session"]', '["workspace"]'])
    timer.elapse()
    expect(reads).toEqual(['["session"]', '["workspace"]', '["session"]'])
  })

  test('disposing drops the trailing re-read', () => {
    const timer = manualTimer(), reads: QueryKey[] = []
    const coalescer = createRefreshCoalescer(key => reads.push(key), 1_500, timer)
    coalescer.request(['session']); coalescer.request(['session'])
    coalescer.dispose()
    timer.elapse()
    expect(reads).toHaveLength(1)
  })
})

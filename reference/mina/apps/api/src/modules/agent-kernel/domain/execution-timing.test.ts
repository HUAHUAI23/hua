import { expect, test } from 'bun:test'
import { executionTiming } from './execution-timing'

const span = (a: number, b: number) => ({ at: new Date(a), end: new Date(b) })
test('overlapping child calls, background jobs and reviews are unioned and only successful calls contribute latency', () => {
  const child = { chain: 'production.watch', purpose: 'generate', failed: false, queueWaitMs: 2, firstChunkMs: 4, outputMs: 6 }
  const result = executionTiming([
    { ...child, ...span(20, 32), ms: 12 },
    { ...child, ...span(1, 13), ms: 12, queueWaitMs: null },
    { ...child, ...span(23, 45), ms: 22, failed: true },
  ], [span(0, 50), span(10, 20), { at: new Date(80), end: null }], [span(40, 60), span(55, 70)], 3)
  expect(result).toMatchObject({
    limited: true, open: 1, workMs: 50, coveredMs: 70, decisionMs: 30, decisionOnlyMs: 20, modelMs: 37,
    calls: [{ failed: 1, durationMs: { samples: 2, p95: 12 }, queueWaitMs: { samples: 1, p50: 2 } }],
  })
})

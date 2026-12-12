import { expect, test } from 'bun:test'
import { ApiClientError } from '../../../lib/http'
import { ScriptChecksPolling } from './checks-polling'
import { canSubmitCheckpoint } from './checkpoint-confirmation'

const failure = (errorUpdateCount: number, error: unknown = new Error('offline'), dataUpdatedAt = 0) => ({
  status: 'error' as const, error, errorUpdateCount, dataUpdatedAt,
})
test('outages back off once per failed fetch, reset on success or scope change, and stop on terminal state', () => {
  const schedule = new ScriptChecksPolling(() => 0)
  const delays = Array.from({ length: 9 }, (_, i) => {
    const state = failure(i + 1), delay = schedule.interval('a:1', state)
    expect(schedule.interval('a:1', state)).toBe(delay)
    return delay
  })
  expect(delays).toEqual([1500, 3000, 6000, 12000, 15000, 15000, 15000, 15000, 15000])
  expect(schedule.interval('a:1', { status: 'success', data: { stageRun: { status: 'running' } }, error: null, errorUpdateCount: 9, dataUpdatedAt: 100 })).toBe(1500)
  expect(schedule.interval('a:1', failure(10, undefined, 100))).toBe(1500)
  expect(schedule.interval('b:1', failure(11, undefined, 100))).toBe(1500)
  expect(schedule.interval('b:1', { status: 'success', data: { stageRun: { status: 'awaiting_checkpoint' } }, error: null, errorUpdateCount: 11, dataUpdatedAt: 200 })).toBe(false)
})
test('auth and removed resources stop automatic polling; rate limits honor retry delay', () => {
  const schedule = new ScriptChecksPolling(() => 0.999)
  for (const status of [400, 401, 403, 404, 422]) {
    expect(schedule.interval('a:1', failure(status, new ApiClientError(status, 'ERROR', undefined, 'error')))).toBe(false)
  }
  expect(schedule.interval('a:1', failure(501, new ApiClientError(429, 'RATE_LIMITED', undefined, 'busy', 60)))).toBe(60000)
  expect(schedule.interval('a:1', failure(502, new ApiClientError(503, 'UNAVAILABLE', undefined, 'busy')))).toBeLessThanOrEqual(30000)
})
test('a partial progress response cannot enable confirmation even if merged with stale draft permissions', () => {
  expect(canSubmitCheckpoint({ detail: 'progress', stale: false, stageRun: { id: 'run', accountId: 'a', scriptId: 's',
    status: 'awaiting_checkpoint', pendingStepRunId: 'old', allowedActions: ['confirm'], stage: 1, step: 1, attempt: 0, updatedAt: new Date().toISOString() } })).toBe(false)
})

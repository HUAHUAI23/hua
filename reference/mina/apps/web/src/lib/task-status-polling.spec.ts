import { expect, test } from 'bun:test'
import { ApiClientError } from './http'
import { readTaskStatus, TaskStatusPolling } from './task-status-polling'

test('status reads keep recovering through a long outage and stop only after a terminal result', () => {
  const schedule = new TaskStatusPolling(() => 0, 5000)
  for (let failure = 1; failure <= 100; failure++) {
    const state = { status: 'error' as const, error: new Error('offline'), errorUpdateCount: failure, dataUpdatedAt: 0 }
    const delay = schedule.interval('thread', state, true)
    expect(delay).toBeGreaterThan(0)
    expect(delay).toBeLessThanOrEqual(30_000)
    expect(schedule.interval('thread', state, true)).toBe(delay)
  }
  const recovered = { status: 'success' as const, error: null, errorUpdateCount: 100, dataUpdatedAt: 1 }
  expect(schedule.interval('thread', recovered, true)).toBe(5000)
  expect(schedule.interval('thread', recovered, false)).toBe(false)
  expect(schedule.interval('new-thread', { ...recovered, status: 'error', errorUpdateCount: 1 }, true)).toBe(1500)
})

test('polling respects rate limits and does not keep fetching inaccessible resources', () => {
  const schedule = new TaskStatusPolling(() => 0)
  const state = { status: 'error' as const, error: new ApiClientError(429, 'RATE_LIMITED', undefined, 'busy', 60), errorUpdateCount: 1, dataUpdatedAt: 0 }
  expect(schedule.interval('thread', state, true)).toBe(60_000)
  expect(schedule.interval('thread', { ...state, error: new ApiClientError(403, 'FORBIDDEN', undefined, 'forbidden'), errorUpdateCount: 2 }, true)).toBe(false)
})

test('switching scope cancels the pending read and rejects its result', async () => {
  const controller = new AbortController()
  const read = readTaskStatus(controller.signal, signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const reason = new Error('thread changed')
  controller.abort(reason)
  expect(await read.catch(error => error)).toBe(reason)
})

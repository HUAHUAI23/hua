import { expect, test } from 'bun:test'
import { modelCallProgressView } from './model-call-progress'

const base = { modelState: 'waiting', modelCallStartedAt: 1000, modelObservedAt: 1000,
  modelTextCharacters: 0, modelReasoningEvents: 0, modelProgressEvents: 0, modelWaitLimitMs: 600_000, modelDeadlineAt: 3_601_000 }

test('silent upstream remains waiting, even when observation heartbeats continue', () => {
  const view = modelCallProgressView({ ...base, modelObservedAt: 121_000 }, 121_000)!
  expect([view.state, view.delayed, view.ageSeconds, view.remainingSeconds]).toEqual(['waiting', true, 120, 480])
  expect(modelCallProgressView({ ...base, modelState: 'queued' }, 121_000)?.state).toBe('queued')
})
test('reasoning counts as progress but stale reasoning never claims the model is still working', () => {
  const data = { ...base, modelState: 'reasoning', modelLastProgressAt: 100_000, modelReasoningEvents: 5, modelProgressEvents: 5, modelWaitLimitMs: 300_000 }
  const active = modelCallProgressView(data, 100_100)!
  expect([active.state, active.delayed]).toEqual(['reasoning', false])
  const stalled = modelCallProgressView({ ...data, modelObservedAt: 180_000 }, 180_000)!
  expect([stalled.state, stalled.delayed, stalled.ageSeconds, stalled.remainingSeconds]).toEqual(['stalled', true, 80, 220])
})
test('caller deadline limits the remaining wait and older snapshots cannot invent progress', () => {
  expect(modelCallProgressView({ ...base, modelDeadlineAt: 2000 }, 1500)?.remainingSeconds).toBe(1)
  expect(modelCallProgressView({ ...base, modelDeadlineAt: 2000 }, 3000)?.remainingSeconds).toBe(0)
  expect(modelCallProgressView({ totalTokens: 123, heartbeat: true }, 3000)).toBeUndefined()
})

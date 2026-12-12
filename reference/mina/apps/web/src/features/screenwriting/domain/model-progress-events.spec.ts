import { expect, test } from 'bun:test'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { mergeScriptProgressEvents } from './model-progress-events'

const event = (sequence: number, phase: string, callId = 'call'): ScriptRunEvent => ({ id: `event-${sequence}`, sequence,
  scriptId: 'script', type: 'step.delta', createdAt: new Date(sequence).toISOString(), payload: { phase, stepRunId: 'step', modelCallId: callId } })
test('many parallel progress updates preserve lifecycle events and retain one newest snapshot per call', () => {
  const started = event(1, 'target_started')
  const updates = Array.from({ length: 500 }, (_, i) => event(i + 2, 'model_progress', `call-${i % 4}`))
  const result = mergeScriptProgressEvents([started], updates)
  expect(result).toHaveLength(5); expect(result[0]).toEqual(started)
  expect(result.slice(1).map(item => item.sequence)).toEqual([498, 499, 500, 501])
  expect(mergeScriptProgressEvents(result, [event(5, 'model_progress', 'call-0')])).toEqual(result)
})

test('independent progress replaces by observed time, keeps terminal state and accepts a new call attempt', () => {
  const progress = (observed: number, finished = false, started = 100): ScriptRunEvent => ({ ...event(7, 'model_progress'),
    type: 'stream.progress', id: `observation-${observed}-${finished}-${started}`,
    payload: { phase: 'model_progress', stepRunId: 'step', modelCallId: 'call', modelCallStartedAt: started,
      modelObservedAt: observed, modelCallFinished: finished } })
  const lifecycle = event(8, 'target_completed')
  const result = mergeScriptProgressEvents([event(1, 'target_started')], [progress(101),progress(102),progress(102,true),progress(103),lifecycle])
  expect(result).toHaveLength(3)
  expect(result.find(row => row.type === 'stream.progress')?.payload.modelCallFinished).toBe(true)
  const nextAttempt = mergeScriptProgressEvents(result, [progress(201, false, 200),progress(102,true)])
  expect(nextAttempt.find(row => row.type === 'stream.progress')?.payload.modelCallStartedAt).toBe(200)
  expect(nextAttempt.find(row => row.type === 'stream.progress')?.payload.modelCallFinished).toBe(false)
})

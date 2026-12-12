import { expect, test } from 'bun:test'

import { stepStatusLabel } from './step-status'

test('a reused answer is told apart from a fresh one, and never hides a running or failed step', () => {
  expect(stepStatusLabel({ state: 'complete', data: { reused: true } })).toBe('reused')
  expect(stepStatusLabel({ state: 'complete', data: { index: 1 } })).toBe('complete')
  expect(stepStatusLabel({ state: 'complete' })).toBe('complete')
  expect(stepStatusLabel({ state: 'running', data: { reused: true } })).toBe('running')
  expect(stepStatusLabel({ state: 'failed', data: { reused: true } })).toBe('failed')
})

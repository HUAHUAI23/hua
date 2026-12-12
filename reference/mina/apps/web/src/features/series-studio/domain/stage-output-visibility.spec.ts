import { expect, test } from 'bun:test'

import { shouldShowStageOutputs } from './stage-output-visibility'

test('stage outputs hide while the document panel is open', () => {
  expect(shouldShowStageOutputs({ documentPanelOpen: true, hasOutputs: true })).toBe(false)
})

test('stage outputs return after the document panel closes', () => {
  expect(shouldShowStageOutputs({ documentPanelOpen: false, hasOutputs: true })).toBe(true)
  expect(shouldShowStageOutputs({ documentPanelOpen: false, hasOutputs: false })).toBe(false)
})

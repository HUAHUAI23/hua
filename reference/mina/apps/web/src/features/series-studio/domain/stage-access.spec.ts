import { expect, test } from 'bun:test'

import {
  fallbackStudioStage,
  isStudioStageOpen,
  stageAfterBreakdown,
  type StudioStageReadiness,
} from './stage-access'

const readiness = (overrides: Partial<StudioStageReadiness> = {}): StudioStageReadiness => ({
  hasFirstBatch: true,
  episodeCount: 1,
  styleBound: true,
  ...overrides,
})

test('the script stage is always open', () => {
  expect(isStudioStageOpen('script', readiness({ hasFirstBatch: false, styleBound: false }))).toBe(true)
})

test('model defaults are open from the start and never become a fallback target', () => {
  const empty = readiness({ hasFirstBatch: false, episodeCount: 0, styleBound: false })
  expect(isStudioStageOpen('models', empty)).toBe(true)
  expect(fallbackStudioStage(empty)).toBe('script')
})

test('style binding waits for the first normalized batch', () => {
  expect(isStudioStageOpen('style', readiness({ hasFirstBatch: false }))).toBe(false)
  expect(isStudioStageOpen('style', readiness())).toBe(true)
})

test('episodes wait for a bound style, not just for a script', () => {
  expect(isStudioStageOpen('episodes', readiness({ styleBound: false }))).toBe(false)
  expect(isStudioStageOpen('episodes', readiness({ hasFirstBatch: false }))).toBe(false)
  expect(isStudioStageOpen('episodes', readiness())).toBe(true)
})

test('an unreachable stage falls back to the last stage that is open', () => {
  expect(fallbackStudioStage(readiness({ styleBound: false }))).toBe('style')
  expect(fallbackStudioStage(readiness({ hasFirstBatch: false, styleBound: false }))).toBe('script')
})

test('breakdown completion keeps its results visible until an explicit next action', () => {
  expect(stageAfterBreakdown(readiness({ styleBound: false }))).toBe('script')
  expect(stageAfterBreakdown(readiness())).toBe('script')
})

 test('a normalized script with no real episodes stays in the combined script step until episodes exist', () => {
  const facts = readiness({ episodeCount: 0 })
  expect(isStudioStageOpen('script', facts)).toBe(true)
  expect(isStudioStageOpen('style', facts)).toBe(false)
  expect(isStudioStageOpen('episodes', facts)).toBe(false)
  expect(fallbackStudioStage(facts)).toBe('script')
})

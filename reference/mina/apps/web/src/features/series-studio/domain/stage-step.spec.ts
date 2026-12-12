import { expect, test } from 'bun:test'

import { assetsStageStep } from './assets-stage-step'
import type { ShotRow } from './storyboard-join'
import { storyboardStageNeedsPlanning, storyboardStageStep } from './storyboard-stage-step'

const shot = (overrides: Partial<ShotRow> = {}): ShotRow => ({
  body: 'Full shot text.',
  index: 1,
  shotId: 'sh_1',
  state: 'not_generated',
  summary: 'Full shot text.',
  ...overrides,
})

test('a fresh storyboard has nothing planned yet', () => {
  const step = storyboardStageStep([shot(), shot({ index: 2, shotId: 'sh_2' })])

  expect(step).toEqual({ kind: 'unplanned', shots: 2 })
  expect(storyboardStageNeedsPlanning(step)).toBe(true)
})

test('shots added to the storyboard after a plan leave a gap to fill', () => {
  const step = storyboardStageStep([
    shot({ boundNodeId: 'node_1' }),
    shot({ index: 2, shotId: 'sh_2' }),
    shot({ index: 3, shotId: 'sh_3' }),
  ])

  expect(step).toEqual({ kind: 'partial', missing: 2, shots: 3 })
  expect(storyboardStageNeedsPlanning(step)).toBe(true)
})

test('a fully planned storyboard only needs the user to move on', () => {
  const step = storyboardStageStep([
    shot({ boundNodeId: 'node_1' }),
    shot({ boundNodeId: 'node_2', index: 2, shotId: 'sh_2' }),
  ])

  expect(step).toEqual({ kind: 'planned', shots: 2 })
  // Planned shots are not re-planned just to change stage: a rerun
  // costs a compile and overwrites hand-edited shots.
  expect(storyboardStageNeedsPlanning(step)).toBe(false)
})

test('an empty storyboard is unplanned rather than finished', () => {
  expect(storyboardStageStep([])).toEqual({ kind: 'unplanned', shots: 0 })
})

test('the assets stage walks extract, then images, then storyboard', () => {
  expect(assetsStageStep({ assetCount: 0, withImageCount: 0 })).toBe('extract')
  expect(assetsStageStep({ assetCount: 4, withImageCount: 0 })).toBe('images')
  expect(assetsStageStep({ assetCount: 4, withImageCount: 3 })).toBe('images')
  expect(assetsStageStep({ assetCount: 4, withImageCount: 4 })).toBe('storyboard')
})

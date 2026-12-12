import { describe, expect, test } from 'bun:test'

import { episodeProgress, episodeSectionKind, episodeStageStates, initialEpisodeStage } from './episode-stage'

const facts = (overrides: Partial<Parameters<typeof episodeStageStates>[0]> = {}) => ({
  assetCount: 0,
  hasScript: false,
  hasStoryboard: false,
  ...overrides,
})

describe('episodeStageStates', () => {
  test('a fresh episode is active on script', () => {
    expect(episodeStageStates(facts())).toEqual({
      assets: 'todo',
      cut: 'todo',
      script: 'active',
      storyboard: 'todo',
    })
  })

  test('the first unfinished stage is the active one', () => {
    const afterScript = episodeStageStates(facts({ hasScript: true }))
    expect(afterScript.script).toBe('done')
    expect(afterScript.assets).toBe('active')

    const afterAssets = episodeStageStates(facts({ assetCount: 4, hasScript: true }))
    expect(afterAssets.assets).toBe('done')
    expect(afterAssets.storyboard).toBe('active')
  })

  test('the cut stage needs every bound shot to have succeeded', () => {
    const ready = facts({
      assetCount: 2,
      boundShotCount: 3,
      completedShotCount: 3,
      hasScript: true,
      hasStoryboard: true,
    })
    expect(episodeStageStates(ready).cut).toBe('done')
    expect(episodeStageStates({ ...ready, completedShotCount: 2 }).cut).toBe('active')
    // Without a mounted canvas there is no shot fact, so the cut stage
    // stays open rather than reporting a false completion.
    expect(episodeStageStates(facts({
      assetCount: 2,
      hasScript: true,
      hasStoryboard: true,
    })).cut).toBe('active')
  })
})

describe('episodeSectionKind', () => {
  test('maps only production stages to canvas sections', () => {
    expect(episodeSectionKind('script')).toBeUndefined()
    expect(episodeSectionKind('storyboard')).toBeUndefined()
    expect(episodeSectionKind('assets')).toBe('episode_assets')
    expect(episodeSectionKind('cut')).toBe('episode_shots')
  })
})

describe('initialEpisodeStage', () => {
  test('lands on the first unfinished stage', () => {
    expect(initialEpisodeStage(facts())).toBe('script')
    expect(initialEpisodeStage(facts({ hasScript: true }))).toBe('assets')
    expect(initialEpisodeStage(facts({ assetCount: 1, hasScript: true, hasStoryboard: true })))
      .toBe('cut')
  })
})

describe('episodeProgress', () => {
  test('counts finished stages', () => {
    expect(episodeProgress(facts())).toBe(0)
    expect(episodeProgress(facts({ assetCount: 1, hasScript: true }))).toBe(0.5)
  })
})

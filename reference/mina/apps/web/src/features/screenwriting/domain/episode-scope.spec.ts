import { describe,expect,test } from 'bun:test'

import { autoWriteReach,buildEpisodeScope,episodeProgressState,episodeScopeMeter } from './episode-scope'

describe('episode scope projection', () => {
  test('whole-work stages and episode-less scripts have no scope to show', () => {
    expect(buildEpisodeScope({ totalEpisodes: 40 })).toBeUndefined()
    expect(buildEpisodeScope({ batchSize: 5, totalEpisodes: 0 })).toBeUndefined()
  })

  test('the cursor episode is written while earlier ones read as adopted, auto-adopted ones as awaiting review', () => {
    const scope = buildEpisodeScope({ batchSize: 5, cursorFrom: 6, cursorTo: 6, status: 'running', totalEpisodes: 40,
      review: new Set([4, 5]), stale: new Set([2]) })!
    expect(scope.current).toEqual({ from: 6, to: 6 })
    expect(scope.defaultRun).toBe(5)
    expect(scope.completedEpisodes).toBe(5)
    expect(episodeProgressState(scope, 3)).toBe('adopted')
    expect(episodeProgressState(scope, 5)).toBe('review')
    expect(episodeProgressState(scope, 6)).toBe('writing')
    expect(episodeProgressState(scope, 7)).toBe('pending')
    expect(scope.episodes[1]?.stale).toBe(true)
    expect(episodeScopeMeter(scope)).toEqual({ completed: 13, current: 3 })
  })

  test('a draft waiting for the author reads as to confirm; a legacy batch spans its range', () => {
    const scope = buildEpisodeScope({ batchSize: 5, cursorFrom: 6, cursorTo: 8, status: 'awaiting_checkpoint', totalEpisodes: 10 })!
    expect([6, 7, 8].map(number => episodeProgressState(scope, number))).toEqual(['confirm', 'confirm', 'confirm'])
    expect(episodeProgressState(scope, 9)).toBe('pending')
  })

  test('a finished stage has nothing in progress and a stage invalidated by recovery shows nothing adopted', () => {
    const done = buildEpisodeScope({ batchSize: 5, cursorFrom: 36, status: 'stage_done', totalEpisodes: 40 })!
    expect(done.current).toBeUndefined()
    expect(done.completedEpisodes).toBe(40)
    expect(episodeScopeMeter(done)).toEqual({ completed: 100, current: 0 })
    const rebase = buildEpisodeScope({ batchSize: 5, cursorFrom: 36, status: 'needs_rebase', totalEpisodes: 40, adopted: new Set([1]) })!
    expect(rebase.completedEpisodes).toBe(0)
    expect(rebase.episodes.every(item => item.state === 'pending')).toBe(true)
  })

  test('auto-write counts the cursor episode and stops at the last one', () => {
    expect(autoWriteReach({ count: 5, cursorFrom: 6, step: 2, totalEpisodes: 40, totalSteps: 3 })).toEqual({ toEpisode: 10, generations: 2 + 4 * 3 })
    expect(autoWriteReach({ count: 20, cursorFrom: 38, step: 1, totalEpisodes: 40, totalSteps: 2 })).toEqual({ toEpisode: 40, generations: 6 })
  })
})

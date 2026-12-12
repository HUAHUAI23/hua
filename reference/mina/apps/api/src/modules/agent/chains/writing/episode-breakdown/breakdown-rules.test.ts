import { describe, expect, test } from 'bun:test'

import { normalizeBreakdown } from './breakdown-rules'

describe('normalizeBreakdown', () => {
  test('renumbers contiguously from 1 preserving order', () => {
    const result = normalizeBreakdown([
      { episodeNumber: 4, scriptText: 'C', title: 'Three' },
      { episodeNumber: 1, scriptText: 'A', title: 'One' },
      { episodeNumber: 2, scriptText: 'B', title: 'Two' },
    ])
    expect(result.map((episode) => [episode.episodeNumber, episode.title])).toEqual([
      [1, 'One'],
      [2, 'Two'],
      [3, 'Three'],
    ])
  })

  test('drops entries without usable script text', () => {
    const result = normalizeBreakdown([
      { episodeNumber: 1, scriptText: '   ', title: 'Empty' },
      { episodeNumber: 2, scriptText: 'Real scenes.', title: 'Real' },
    ])
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ episodeNumber: 1, title: 'Real' })
  })

  test('clamps duration targets into the sane band', () => {
    const result = normalizeBreakdown([
      { durationTargetSeconds: 3, episodeNumber: 1, scriptText: 'A', title: 'Short' },
      { durationTargetSeconds: 90_000, episodeNumber: 2, scriptText: 'B', title: 'Long' },
    ])
    expect(result[0]?.durationTargetSeconds).toBe(15)
    expect(result[1]?.durationTargetSeconds).toBe(3_600)
  })

  test('every episode ends up with a duration, estimated when unstated', () => {
    const dialogue = Array.from({ length: 10 }, () => `多宝：${'一'.repeat(45)}`).join('\n')
    const result = normalizeBreakdown([
      { episodeNumber: 1, scriptText: dialogue, title: 'Estimated' },
    ])
    expect(result[0]?.durationTargetSeconds).toBe(100)
  })

  test('a requested per-episode duration overrides the estimate', () => {
    const dialogue = Array.from({ length: 10 }, () => `多宝：${'一'.repeat(45)}`).join('\n')
    const result = normalizeBreakdown(
      [{ episodeNumber: 1, scriptText: dialogue, title: 'Requested' }],
      { requestedSeconds: 180 },
    )
    expect(result[0]?.durationTargetSeconds).toBe(180)
  })

  test('numbers a later script batch from its assigned global episode start', () => {
    const result = normalizeBreakdown([
      { episodeNumber: 1, scriptText: 'A', title: 'Later one' },
      { episodeNumber: 2, scriptText: 'B', title: 'Later two' },
    ], { startingEpisodeNumber: 11 })
    expect(result.map((episode) => episode.episodeNumber)).toEqual([11, 12])
  })
})

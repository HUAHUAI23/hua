import { describe, expect, test } from 'bun:test'
import { measuredReviewImageTokens, reviewTokens } from './production-editing'

describe('review estimate', () => {
  test('a picture costs what this account\'s recent reviews measured, text taken off', () => {
    expect(measuredReviewImageTokens([
      { inputTokens: 567_534, media: 98, characters: 34_647 },
      { inputTokens: 199_685, media: 98, characters: 33_511 },
      { inputTokens: 28_984, media: 0, characters: 11_037 },
      { inputTokens: null, media: 10, characters: 0 },
    ])).toBe(Math.round((567_534 - 34_647 / 2) / 98))
    expect(measuredReviewImageTokens([])).toBeUndefined()
  })

  test('a measured picture cost replaces the usual one', () => {
    const usual = reviewTokens(9, true, true)
    expect(reviewTokens(9, true, true, 5_600)).toBe(usual / 1_100 * 5_600)
  })
})

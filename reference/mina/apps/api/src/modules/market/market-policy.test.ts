import { describe, expect, test } from 'bun:test'

import { contentId, decodeCursor, encodeCursor, isAllowedPrice, missingDraftField, ratingScore, recommendedTrialScope, runnableTrialScope, splitPrice } from './market-policy'
import { defaultMarketPolicy } from './market-settings'

describe('market policy', () => {
  test('the default price scale follows one hundred credits per yuan', () => {
    const policy = defaultMarketPolicy()
    expect(policy.priceMax).toBe(500)
    expect(policy.priceSteps).toEqual([0, 10, 30, 50, 100, 200, 500])
    expect(policy.commissionBps).toBe(2_000)
  })

  test('commission and seller amount always add up to the price', () => {
    for (const [price, bps] of [[5, 2000], [3, 1500], [7, 3333], [0, 2000], [1, 9000]] as const) {
      const { commission, seller } = splitPrice(price, bps)
      expect(Math.round((commission + seller) * 100) / 100).toBe(price)
      expect(commission).toBeGreaterThanOrEqual(0)
    }
    expect(splitPrice(5, 2000)).toEqual({ commission: 1, seller: 4 })
  })

  test('prices must be whole credits inside the range; steps are only presets', () => {
    const policy = { priceMin: 0, priceMax: 50 }
    expect(isAllowedPrice(policy, 0)).toBe(true)
    expect(isAllowedPrice(policy, 7)).toBe(true)
    expect(isAllowedPrice(policy, 51)).toBe(false)
    expect(isAllowedPrice(policy, 2.5)).toBe(false)
  })

  test('the rating score pulls listings with few ratings towards the prior', () => {
    expect(ratingScore(0, 0)).toBe(0)
    expect(ratingScore(5, 1)).toBeLessThan(ratingScore(500, 100))
    expect(ratingScore(500, 100)).toBeLessThan(5)
  })

  test('equal content hashes equal whatever the key order', () => {
    expect(contentId('studio', 'en', { a: 1, b: [1, 2] })).toBe(contentId('studio', 'en', { b: [1, 2], a: 1 }))
    expect(contentId('studio', 'en', { a: 1 })).not.toBe(contentId('studio', 'zh-Hans', { a: 1 }))
  })

  test('cursors round-trip and reject garbage', () => {
    expect(decodeCursor(encodeCursor({ value: 12, id: 'mlst_1' }))).toEqual({ value: 12, id: 'mlst_1' })
    expect(decodeCursor('not-base64-json')).toBeUndefined()
  })

  test('a draft names the first missing field; the recommended trial is the first two stages', () => {
    expect(missingDraftField({})).toBe('sourcePackageId')
    expect(missingDraftField({ sourcePackageId: 'p', title: 't', summary: 's', cover: { cardMediaId: 'c', heroMediaId: 'h' }, price: 0, visibility: 'public' })).toBeUndefined()
    expect(recommendedTrialScope('script', { stages: [{ stage: 1, title: 'a' }, { stage: 2, title: 'b' }, { stage: 3, title: 'c' }] })).toEqual({ stages: [1, 2] })
  })

  test('a studio trial runs only the chains a canvas-free conversation can serve', () => {
    expect(recommendedTrialScope('studio', {})).toEqual({ chains: ['conversation.general', 'writing.screenplay'] })
    expect(runnableTrialScope({ chains: ['writing.novel', 'style.bind', 'writing.storyboard'] })).toEqual({ chains: ['writing.storyboard'] })
    expect(runnableTrialScope({ stages: [1, 3] })).toEqual({ stages: [1, 3] })
  })
})

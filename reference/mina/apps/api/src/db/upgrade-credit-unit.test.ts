import { describe, expect, test } from 'bun:test'

import { createDefaultPricingRules } from '../modules/pricing/pricing.repository'
import {
  pricingRulesNeedingCreditScale,
  scaleCreditTopUpConfig,
  scaleMarketDraftPrice,
  scaleMarketPolicyConfig,
} from './upgrade-credit-unit'

describe('credit unit conversion helpers', () => {
  test('scales credit packs while leaving their CNY amounts intact', () => {
    expect(scaleCreditTopUpConfig({
      enabled: true,
      packs: [{ id: 'pack-10', amountMinor: 1_000, credits: 100, bonusCredits: 5 }],
    })).toEqual({
      enabled: true,
      packs: [{ id: 'pack-10', amountMinor: 1_000, credits: 1_000, bonusCredits: 50 }],
    })
  })

  test('scales market limits, presets, and saved draft price without changing other draft data', () => {
    expect(scaleMarketPolicyConfig({ priceMin: 0, priceMax: 50, priceSteps: [0, 1, 3, 5, 10, 20, 50], commissionBps: 2_000 })).toEqual({
      priceMin: 0, priceMax: 500, priceSteps: [0, 10, 30, 50, 100, 200, 500], commissionBps: 2_000,
    })
    expect(scaleMarketDraftPrice({ title: 'A draft', price: 30, visibility: 'public' })).toEqual({ title: 'A draft', price: 300, visibility: 'public' })
    expect(scaleMarketDraftPrice({ title: 'No price yet' })).toEqual({ title: 'No price yet' })
  })

  test('recognizes already seeded default rules individually and still scales custom rules', () => {
    const defaults = createDefaultPricingRules()
    const converted = defaults.find(rule => rule.id === 'price_volcengine_seedance_20_480p_duration')!
    const legacy = { id: converted.id, unit_price: converted.unitPrice / 10 }
    const alreadyConverted = { id: converted.id, unit_price: converted.unitPrice }
    const custom = { id: 'price_custom_model', unit_price: 0.025 }

    expect(pricingRulesNeedingCreditScale([legacy, alreadyConverted, custom])).toEqual([legacy, custom])
  })
})

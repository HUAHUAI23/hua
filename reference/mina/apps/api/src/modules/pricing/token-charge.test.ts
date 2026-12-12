import { describe, expect, test } from 'bun:test'
import type { PricingRule } from '@mina/contracts/modules/pricing'

import { FakePricingRepository } from '../../test/doubles'
import { PricingService } from './pricing.service'
import { estimateTokenCharge, splitTokenUsage } from './token-charge'

const rule = (overrides: Partial<PricingRule>): PricingRule => ({
  id: 'price_tokens',
  taskKind: 'ai_chat',
  provider: 'platform',
  model: 'deepseek-v4.1-flash',
  billingMetric: 'token',
  unitPrice: 0.001,
  currency: 'credit',
  activeFrom: '2026-01-01T00:00:00.000Z',
  priority: 10,
  ...overrides,
})

const charge = (rules: PricingRule[], usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number }) =>
  estimateTokenCharge(new PricingService(new FakePricingRepository(rules)), { provider: 'platform', model: 'deepseek-v4.1-flash', ...usage })

describe('estimateTokenCharge', () => {
  test('a model priced once charges input and output tokens alike', async () => {
    expect(await charge([rule({})], { inputTokens: 2_000, outputTokens: 500 })).toMatchObject({
      amount: 2.5, inputCost: 2, outputCost: 0.5, inputUnitPrice: 0.001, outputUnitPrice: 0.001, ruleIds: ['price_tokens'],
    })
  })

  test('input and output priced apart are charged apart, each over the shared price', async () => {
    const rules = [
      rule({ id: 'price_both', unitPrice: 0.004 }),
      rule({ id: 'price_input', pricingKey: 'input', unitPrice: 0.001 }),
      rule({ id: 'price_output', pricingKey: 'output', unitPrice: 0.002 }),
    ]
    const result = await charge(rules, { inputTokens: 1_000, outputTokens: 1_000 })
    expect(result).toMatchObject({ amount: 3, inputCost: 1, outputCost: 2, ruleIds: ['price_input', 'price_output'] })
  })

  test('only one side priced apart: the other keeps the shared price', async () => {
    const result = await charge([rule({ id: 'price_both' }), rule({ id: 'price_output', pricingKey: 'output', unitPrice: 0.003 })], { inputTokens: 1_000, outputTokens: 1_000 })
    expect(result).toMatchObject({ inputCost: 1, outputCost: 3, ruleIds: ['price_both', 'price_output'] })
  })

  test('a model with no price of its own pays the platform default', async () => {
    const result = await charge([rule({ id: 'price_default', model: 'default', unitPrice: 0.002 })], { inputTokens: 500, outputTokens: 500 })
    expect(result).toMatchObject({ amount: 2, ruleIds: ['price_default'] })
  })
})

describe('splitTokenUsage', () => {
  test('tokens the total counts beyond input and output are output; a bare total is all output', () => {
    expect(splitTokenUsage({ inputTokens: 100, outputTokens: 50, totalTokens: 180 })).toEqual({ inputTokens: 100, outputTokens: 80 })
    expect(splitTokenUsage({ totalTokens: 90 })).toEqual({ inputTokens: 0, outputTokens: 90 })
    expect(splitTokenUsage({})).toEqual({ inputTokens: 0, outputTokens: 0 })
  })
})

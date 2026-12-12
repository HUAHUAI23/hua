import { describe, expect, test } from 'bun:test'
import type { PricingRule } from '@mina/contracts/modules/pricing'
import {
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
  VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'

import { FakePricingRepository } from '../../test/doubles'
import { PricingService } from './pricing.service'
import { createDefaultPricingRules } from './pricing.repository'

const activeFrom = new Date('2026-01-01T00:00:00.000Z').toISOString()

const createRule = (overrides: Partial<PricingRule>): PricingRule => ({
  id: 'price_default',
  taskKind: 'video_generation',
  provider: 'dev',
  model: 'model-x',
  billingMetric: 'duration_second',
  unitPrice: 2,
  currency: 'credit',
  activeFrom,
  priority: 0,
  ...overrides,
})

describe('PricingService', () => {
  test('default platform credit rates use the one-hundred-credits-per-yuan unit', () => {
    const rules = createDefaultPricingRules()
    const price = (id: string) => rules.find(rule => rule.id === id)?.unitPrice
    expect(price('price_volcengine_seedance_20_480p_duration')).toBe(50)
    expect(price('price_volcengine_seedance_20_1080p_duration')).toBe(80)
    expect(price('price_openai_gpt_image_25_sunburst_high')).toBe(60)
    expect(price('price_ai_chat_default_token')).toBe(0.01)
    expect(rules.every(rule => rule.currency === 'credit')).toBe(true)
  })

  test('seed rules price online query embeddings under their actual provider, without pricing unrelated models', async () => {
    const service = new PricingService(new FakePricingRepository(createDefaultPricingRules()))
    const request = { taskKind: 'ai_chat' as const, provider: 'knowledge-platform', model: 'text-embedding-3-small', billingMetric: 'token' as const, usageAmount: 1_000 }
    await expect(service.estimate(request)).resolves.toMatchObject({
      ruleId: 'price_knowledge_text_embedding_3_small_token', unitPrice: 0.01, estimatedCost: 10, currency: 'credit',
    })
    await expect(service.estimate({ ...request, model: 'unconfigured-retrieval-model' })).rejects.toMatchObject({ code: 'PRICING_RULE_NOT_FOUND' })
  })

  test('uses the matching pricing key for specialized model pricing', async () => {
    const pricingService = new PricingService(
      new FakePricingRepository([
        createRule({ id: 'price_default', priority: 1, unitPrice: 2 }),
        createRule({
          id: 'price_1080p_10s',
          pricingKey: 'resolution:1080p|duration:10s',
          priority: 1,
          unitPrice: 12,
        }),
      ]),
    )

    const estimate = await pricingService.estimate({
      taskKind: 'video_generation',
      provider: 'dev',
      model: 'model-x',
      pricingKey: 'resolution:1080p|duration:10s',
      billingMetric: 'duration_second',
      usageAmount: 10,
    })

    expect(estimate.ruleId).toBe('price_1080p_10s')
    expect(estimate.estimatedCost).toBe(120)
  })

  test('falls back to generic model pricing when no pricing key is defined on the rule', async () => {
    const pricingService = new PricingService(new FakePricingRepository([createRule({ unitPrice: 3 })]))

    const estimate = await pricingService.estimate({
      taskKind: 'video_generation',
      provider: 'dev',
      model: 'model-x',
      pricingKey: 'resolution:720p',
      billingMetric: 'duration_second',
      usageAmount: 5,
    })

    expect(estimate.ruleId).toBe('price_default')
    expect(estimate.estimatedCost).toBe(15)
  })

  test('default rules cover every Seedream 5.5 pricing tier', async () => {
    const pricingService = new PricingService(new FakePricingRepository(createDefaultPricingRules()))
    const sizes = [
      ...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
      'auto',
      'custom',
    ]

    await expect(
      Promise.all(sizes.map((size) => pricingService.estimate({
        taskKind: 'image_generation',
        provider: 'volcengine',
        model: VOLCENGINE_SEEDREAM_5_5_MODEL,
        pricingKey: `size:${size}`,
        billingMetric: 'image',
        usageAmount: 1,
      }))),
    ).resolves.toHaveLength(sizes.length)

    for (const size of VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS) {
      const pixelSize = VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES[size][0]
      await expect(pricingService.estimate({
        taskKind: 'image_generation',
        provider: 'volcengine',
        model: VOLCENGINE_SEEDREAM_5_5_MODEL,
        pricingKey: `size:${size}`,
        billingMetric: 'image',
        usageAmount: 1,
      })).resolves.toMatchObject({ unitPrice: 100 })
      expect(pixelSize).toBeTruthy()
    }
  })

  test('default rules cover supported Volcengine Seedance resolutions', async () => {
    const pricingService = new PricingService(new FakePricingRepository(createDefaultPricingRules()))

    await expect(
      Promise.all(
        ['480p', '720p', '1080p'].map((resolution) =>
          pricingService.estimate({
            taskKind: 'video_generation',
            provider: 'volcengine',
            model: 'doubao-seedance-2-0-260128',
            pricingKey: `resolution:${resolution}`,
            billingMetric: 'duration_second',
            usageAmount: 5,
          }),
        ),
      ),
    ).resolves.toHaveLength(3)
  })

  test('default rules cover Volcengine Seedance 2.0 Fast without Jimeng rules', async () => {
    const rules = createDefaultPricingRules()
    const pricingService = new PricingService(new FakePricingRepository(rules))

    expect(rules.some((rule) => rule.model.startsWith('jimeng-video'))).toBe(false)
    expect(rules.some((rule) => rule.model.startsWith('doubao-seedance-1-0-pro'))).toBe(false)
    await expect(
      Promise.all(
        ['480p', '720p'].map((resolution) =>
          pricingService.estimate({
            taskKind: 'video_generation',
            provider: 'volcengine',
            model: 'doubao-seedance-2-0-fast-260128',
            pricingKey: `resolution:${resolution}`,
            billingMetric: 'duration_second',
            usageAmount: 5,
          }),
        ),
      ),
    ).resolves.toHaveLength(2)
  })
})

import { describe, expect, test } from 'bun:test'
import type { LanguageModelEntry } from '@mina/contracts/modules/language-models'
import type { PricingRule } from '@mina/contracts/modules/pricing'
import { SystemProviderConfigSchema } from '@mina/contracts/modules/admin'

import { FakePricingRepository } from '../../test/doubles'
import { PricingService } from '../pricing/pricing.service'
import { PlatformLanguageModelsService } from './platform-language-models.service'
import { platformOffers } from '../ai-routing/llm-pool'

const entry = (id: string, patch: Partial<LanguageModelEntry> = {}): LanguageModelEntry => ({
  id, origin: 'builtin', position: 0, updatedAt: '2026-10-01T00:00:00.000Z',
  relayNames: {}, defaultFor: [], platform: false, enabled: true, ...patch,
})

const price = (patch: Partial<PricingRule>): PricingRule => ({
  id: `price_${patch.model}_${patch.pricingKey ?? 'all'}`, taskKind: 'ai_chat', provider: 'platform', model: 'default',
  billingMetric: 'token', unitPrice: 0.001, currency: 'credit', activeFrom: '2026-01-01T00:00:00.000Z', priority: 10, ...patch,
})

const service = (options: { catalogue: LanguageModelEntry[]; rules: PricingRule[]; source?: 'system' | 'user'; served?: string[] }) =>
  new PlatformLanguageModelsService({
    catalogue: { catalog: async () => options.catalogue },
    settings: { resolve: async () => SystemProviderConfigSchema.parse({ mainModel: 'deepseek-v4.1-flash', chatModel: 'gemini-3.7-flash' }) },
    pricing: new PricingService(new FakePricingRepository(options.rules)),
    source: async () => options.source ?? 'system',
    ...(options.served ? { served: async () => (model: string) => options.served!.includes(model) } : {}),
  })

describe('PlatformLanguageModelsService', () => {
  test('administrator account defaults can be selected on platform AI when served and priced', async () => {
    const config = SystemProviderConfigSchema.parse({ mainModel: 'writer', accountModelDefaults: { assistant: 'admin-chat', fast: 'admin-fast' } })
    const platform = new PlatformLanguageModelsService({
      catalogue: { catalog: async () => [] }, settings: { resolve: async () => config },
      pricing: new PricingService(new FakePricingRepository([price({ model: 'default' })])),
      source: async () => 'system', served: async () => model => model !== 'admin-fast',
    })
    expect((await platform.offer()).items.map(item => item.id)).toEqual(['writer', 'admin-chat'])
    await expect(platform.assertSelectable('account', 'admin-chat')).resolves.toBeUndefined()
    await expect(platform.assertSelectable('account', 'admin-fast')).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_NOT_OFFERED' })
    expect(await platformOffers(undefined, config, 'admin-chat')).toBe(true)
    expect(await platformOffers(undefined, config, 'random-model')).toBe(false)
  })
  test('offers the defaults and the models opened to the platform, each at its credit price per 1,000 tokens', async () => {
    const offer = await service({
      catalogue: [
        entry('gemini-3.7-flash', { displayName: 'Gemini 3.7 Flash', vision: true }),
        entry('claude-sonnet-5-5', { displayName: 'Claude Sonnet 5.5', platform: true }),
        entry('gpt-6-sol', { platform: true, enabled: false }),
        entry('glm-5.3'),
      ],
      rules: [
        price({ model: 'default' }),
        price({ model: 'claude-sonnet-5-5', pricingKey: 'input', unitPrice: 0.003 }),
        price({ model: 'claude-sonnet-5-5', pricingKey: 'output', unitPrice: 0.015 }),
      ],
    }).offer()

    expect(offer.defaults).toEqual({ canvas: 'gemini-3.7-flash', script: 'deepseek-v4.1-flash' })
    expect(offer.items.map(item => item.id)).toEqual(['gemini-3.7-flash', 'deepseek-v4.1-flash', 'claude-sonnet-5-5'])
    expect(offer.items[0]).toMatchObject({ displayName: 'Gemini 3.7 Flash', vision: true, price: { input: 1, output: 1 } })
    expect(offer.items[2]).toMatchObject({ displayName: 'Claude Sonnet 5.5', price: { input: 3, output: 15 } })
  })

  test('a model without any price is listed bare and cannot be chosen on the platform; on one’s own key anything goes', async () => {
    const options = { catalogue: [entry('claude-sonnet-5-5', { platform: true })], rules: [price({ model: 'deepseek-v4.1-flash' })] }
    const platform = service(options)
    expect((await platform.offer()).items.find(item => item.id === 'claude-sonnet-5-5')?.price).toBeUndefined()
    await expect(platform.assertSelectable('account_1', 'claude-sonnet-5-5')).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_NOT_OFFERED', status: 422 })
    await expect(platform.assertSelectable('account_1', 'glm-5.3')).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_NOT_OFFERED' })
    await expect(platform.assertSelectable('account_1', 'deepseek-v4.1-flash')).resolves.toBeUndefined()

    await expect(service({ ...options, source: 'user' }).assertSelectable('account_1', 'anything-my-relay-has')).resolves.toBeUndefined()
  })

  test('a model no platform channel can send is not offered, so choosing it never silently falls back', async () => {
    const offer = await service({
      catalogue: [entry('claude-sonnet-5-5', { platform: true }), entry('gpt-6-sol', { platform: true })],
      rules: [price({ model: 'default' })],
      served: ['claude-sonnet-5-5'],
    }).offer()
    expect(offer.items.map(item => item.id)).toEqual(['claude-sonnet-5-5'])
  })
})

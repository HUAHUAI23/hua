import { HuaGenerationService } from '@hua/generation'
import { expect, it } from 'vitest'
import { CatalogEntrySchema, catalogEntryFromSpec } from '@hua/model-catalog'
import { GOOGLE_GENAI_MODEL_SPECS } from '../src/index.ts'

const service = new HuaGenerationService()
for (const spec of GOOGLE_GENAI_MODEL_SPECS) {
  service.models.register(spec)
  it(`matches every public ${spec.displayName} tier to the runtime estimate`, () => {
    const model = spec.key
    const entry = catalogEntryFromSpec(spec)
    const { pricing, ui } = entry
    const frame = ui?.frame
    if (!frame || !pricing.unitPrices) throw new Error('Missing frame or unit prices')
    expect(entry.apiFormats).toEqual(['google-genai'])
    expect(entry.capabilities).toEqual(spec.capabilities)
    expect(entry).not.toHaveProperty('paramsSchema')
    expect(pricing).not.toHaveProperty('estimate')
    expect(pricing.unitPrices).not.toBe(spec.pricingProfile.unitPrices)
    expect(catalogEntryFromSpec(spec).pricing.unitPrices).not.toBe(pricing.unitPrices)
    expect(pricing.tiers).toEqual(Object.keys(pricing.unitPrices))
    expect(frame.resolutions).toHaveLength(pricing.tiers?.length ?? 0)
    const params = { prompt: '白云' }
    expect(service.validate({ model, params }).params).toEqual({ ...params, ...ui.defaults })
    for (const option of frame.resolutions) {
      const task = service.validate({ model, params: { ...params, [frame.resolutionKey]: option.value } })
      const { pricingKey, billingMetric, usageAmount } = task.pricingInput
      expect(billingMetric).toBe(pricing.billingMetric)
      expect(pricingKey).toBe(`${entry.kind === 'image' ? 'size' : 'resolution'}:${option.value}`)
      const estimate = service.estimate(task)
      expect(estimate.currency).toBe(pricing.currency)
      expect(estimate.amount).toBeCloseTo(Number(pricing.unitPrices[String(pricingKey)]) * Number(usageAmount), 6)
      for (const extra of [{ pricingKey: 'unknown' }, { billingMetric: 'token' }, { usageAmount: 0 }, { usageAmount: 1.5 }]) {
        expect(() => spec.pricingProfile.estimate({ ...task.pricingInput, ...extra })).toThrow()
      }
    }
  })
}

it('rejects incomplete, duplicate and nonpositive public prices', () => {
  const entry = catalogEntryFromSpec(GOOGLE_GENAI_MODEL_SPECS[0])
  for (const change of [
    { tiers: [] }, { tiers: ['size:1K', 'size:1K'] }, { tiers: ['size:1K', 'size:4K'] },
    { billingMetric: undefined }, { unitPrices: { 'size:1K': 0.04 } }, { unitPrices: { 'size:1K': 0.04, 'size:2K': 0 } },
  ]) {
    expect(CatalogEntrySchema.safeParse({ ...entry, pricing: { ...entry.pricing, ...change } }).success).toBe(false)
  }
})

it('publishes Veo frame and duration limits', () => {
  const entry = catalogEntryFromSpec(GOOGLE_GENAI_MODEL_SPECS[3])
  expect(entry.capabilities).toMatchObject({
    supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true, maxReferenceImages: 3,
  })
  expect(entry.ui?.fields.find(field => field.key === 'durationSeconds')).toMatchObject({ min: 4, max: 8, step: 2 })
  expect(entry.ui?.frame?.ratios.map(option => option.value)).toEqual(['16:9', '9:16'])
})

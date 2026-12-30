import { describe, expect, it, vi } from 'vitest'
import { MediaObjectIdSchema } from '@hua/contracts'
import { HuaGenerationService, type MediaInput } from '@hua/generation'
import {
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS,
  volcengineSeedream55Spec,
  volcengineSeedreamProSpec,
} from '../src/volcengine/seedream.ts'

function imageMedia(index: number, overrides: Partial<MediaInput> = {}): MediaInput {
  const suffix = String(index + 1).padStart(12, '0')
  return {
    mediaObjectId: MediaObjectIdSchema.parse(`018f2f4e-7a50-7cc0-8a12-${suffix}`),
    kind: 'image',
    role: 'reference',
    ...overrides,
  }
}

describe('Volcengine Ark Seedream ModelSpecs', () => {
  it('resolves Seedream 5.0 Pro defaults, presets, custom pixels, and rejects invalid combinations', () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const service = new HuaGenerationService()
      service.models.register(volcengineSeedreamProSpec)
      const model = volcengineSeedreamProSpec.key

      const base = service.validate({ model, params: { prompt: '图1<point>999 0</point> 添加一朵花' } })
      expect(base.mode).toBe('sync')
      expect(base.params).toEqual({
        prompt: '图1<point>999 0</point> 添加一朵花',
        count: 1,
        layerDecomposition: false,
        background: 'opaque',
        optimizePromptMode: 'standard',
        size: '2K',
        watermark: false,
      })
      expect(volcengineSeedreamProSpec.parseConfig(base.parsedConfig)).toEqual(base.parsedConfig)
      expect(base.pricingInput).toEqual({ pricingKey: 'size:2K', billingMetric: 'image', usageAmount: 1 })
      expect(service.estimate(base)).toEqual({ currency: 'CNY', amount: 1, metrics: { images: 1 } })

      for (const { value } of VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS) {
        const validated = service.validate({ model, params: { prompt: '一朵花', size: value } })
        expect(validated.params.size).toBe(value)
        expect(volcengineSeedreamProSpec.pricingProfile.tiers).toContain(String(validated.pricingInput.pricingKey))
        expect(service.estimate(validated).amount).toBe(1)
      }

      const custom = service.validate({ model, params: { prompt: '一朵花', size: '2048x1024' } })
      expect(custom.pricingInput).toEqual({ pricingKey: 'size:custom', billingMetric: 'image', usageAmount: 1 })
      expect(service.estimate(custom).amount).toBe(1)

      for (const params of [
        { prompt: ' ' },
        { prompt: 'a', size: '3K' },
        { prompt: 'a', size: '4K' },
        { prompt: 'a', size: '512x512' },
        { prompt: 'a', size: '4096x4096' },
        { prompt: 'a', size: '100x10000' },
        { prompt: 'a', size: 'auto' },
        { prompt: 'a', count: 2 },
        { prompt: 'a', sequentialImageGeneration: 'auto' },
        { prompt: 'a', webSearch: true },
        { layerDecomposition: true, size: '2048x2048' },
        { prompt: 'a', background: 'transparent', outputFormat: 'jpeg' },
      ]) {
        expect(() => service.validate({ model, params, media: [imageMedia(0)] }))
          .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
      }

      expect(() => volcengineSeedreamProSpec.parseConfig({ ...base.config, model: volcengineSeedream55Spec.key }))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('enforces Seedream 5.0 Pro input limits, layer decomposition auto-size, and alpha channel rules', () => {
    const service = new HuaGenerationService()
    service.models.register(volcengineSeedreamProSpec)
    const model = volcengineSeedreamProSpec.key

    const tenImages = Array.from({ length: 10 }, (_, index) => imageMedia(index))
    const validatedTen = service.validate({ model, params: { prompt: '融合参考图' }, media: tenImages })
    expect(validatedTen.media).toHaveLength(10)

    expect(() => service.validate({
      model,
      params: { prompt: '超限' },
      media: Array.from({ length: 11 }, (_, index) => imageMedia(index)),
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    expect(() => service.validate({
      model,
      params: { prompt: '不支持首帧' },
      media: [imageMedia(0, { role: 'first_frame' })],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    // Layer decomposition allows empty prompt and defaults size to 'auto', billing 17 layers.
    const layers = service.validate({ model, params: { layerDecomposition: true }, media: [imageMedia(0)] })
    expect(layers.params).toMatchObject({ prompt: '', size: 'auto', layerDecomposition: true })
    expect(layers.pricingInput).toEqual({ pricingKey: 'size:auto', billingMetric: 'image', usageAmount: 17 })
    expect(service.estimate(layers)).toEqual({ currency: 'CNY', amount: 17, metrics: { images: 17 } })

    // Layer decomposition and transparent editing require exactly 1 input image.
    expect(() => service.validate({ model, params: { layerDecomposition: true }, media: [] }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({ model, params: { layerDecomposition: true }, media: [imageMedia(0), imageMedia(1)] }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
    expect(() => service.validate({ model, params: { prompt: '透明编辑', background: 'transparent' }, media: [] }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model,
      params: { prompt: '透明编辑', background: 'transparent' },
      media: [imageMedia(0), imageMedia(1)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    // Reject JPEG or non-alpha image for transparent editing; allow PNG with alpha.
    expect(() => service.validate({
      model,
      params: { prompt: '透明编辑', background: 'transparent' },
      media: [imageMedia(0, { metadata: { mimeType: 'image/jpeg' } })],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model,
      params: { prompt: '透明编辑', background: 'transparent' },
      media: [imageMedia(0, { metadata: { mimeType: 'image/png', hasAlpha: false } })],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    const alphaOk = service.validate({
      model,
      params: { prompt: '透明编辑', background: 'transparent' },
      media: [imageMedia(0, { metadata: { mimeType: 'image/png', hasAlpha: true } })],
    })
    expect(alphaOk.media).toHaveLength(1)
  })

  it('validates Seedream 5.5 defaults, layer modes, and preset-to-tier pricing consistency', () => {
    const service = new HuaGenerationService()
    service.models.register(volcengineSeedream55Spec)
    const model = volcengineSeedream55Spec.key

    const base = service.validate({ model, params: { prompt: '把主体拆分成图层', maxImages: 80 } })
    expect(base.mode).toBe('sync')
    // Non-layer mode normalizes maxImages back to default 30 in prepared config.
    expect(base.parsedConfig).toMatchObject({
      model,
      params: { size: '2K', background: 'auto', outputFormat: 'png', maxImages: 30 },
    })

    const transparent = service.validate({
      model,
      params: { prompt: '透明背景', background: 'transparent' },
      media: Array.from({ length: 10 }, (_, index) => imageMedia(index)),
    })
    expect(transparent.media).toHaveLength(10)

    const layers = service.validate({
      model,
      params: { layerDecomposition: true, maxImages: 100, textRecognition: true },
      media: [imageMedia(0)],
    })
    expect(layers.params).toMatchObject({ prompt: '', size: 'auto', maxImages: 100, textRecognition: true })
    expect(layers.pricingInput).toEqual({ pricingKey: 'size:auto', billingMetric: 'image', usageAmount: 100 })
    expect(service.estimate(layers)).toEqual({ currency: 'CNY', amount: 100, metrics: { images: 100 } })

    const presetEntries = Object.entries(VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES)
      .flatMap(([tier, sizes]) => sizes.map(size => [size, tier] as const))
    for (const [size, expectedTier] of [
      ['1K', '1K'],
      ['1.5K', '1.5K'],
      ['2K', '2K'],
      ...presetEntries,
      ['1000x1000', 'custom'],
    ] as const) {
      const validated = service.validate({ model, params: { prompt: '图', size } })
      expect(validated.pricingInput).toEqual({
        pricingKey: `size:${expectedTier}`,
        billingMetric: 'image',
        usageAmount: 1,
      })
      expect(volcengineSeedream55Spec.pricingProfile.tiers).toContain(`size:${expectedTier}`)
      expect(service.estimate(validated)).toEqual({ currency: 'CNY', amount: 1, metrics: { images: 1 } })
    }

    for (const params of [
      { prompt: '' },
      { prompt: 'a', size: 'auto' },
      { prompt: 'a', textRecognition: true },
      { prompt: 'a', background: 'transparent', outputFormat: 'jpeg' },
      { prompt: 'a', size: '100x10000' },
      { layerDecomposition: true, size: '2048x2048' },
      { layerDecomposition: true, background: 'transparent' },
      { layerDecomposition: true, maxImages: 101 },
    ]) {
      expect(() => service.validate({ model, params, media: [imageMedia(0)] }))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }

    expect(() => service.validate({ model, params: { layerDecomposition: true }, media: [] }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model,
      params: { layerDecomposition: true },
      media: [imageMedia(0), imageMedia(1)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
    expect(() => service.validate({
      model,
      params: { prompt: '超限' },
      media: Array.from({ length: 11 }, (_, index) => imageMedia(index)),
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    // Reject unknown and inherited Object.prototype pricing tiers directly on pricingProfile.
    for (const pricingKey of ['size:4K', 'constructor', 'toString', '__proto__']) {
      expect(() => volcengineSeedream55Spec.pricingProfile.estimate({
        pricingKey,
        billingMetric: 'image',
        usageAmount: 1,
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
  })
})

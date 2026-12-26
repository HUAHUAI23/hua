import { HuaGenerationService } from '@hua/generation'
import { newMediaObjectId } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { googleImageSpecs } from '../src/google/images.ts'

const [imagen, flash, pro] = googleImageSpecs
const service = new HuaGenerationService()
for (const spec of googleImageSpecs) service.models.register(spec)
const input = { kind: 'image', mediaObjectId: newMediaObjectId() } as const
const prompt = '  天空  '

describe('Google images', () => {
  it.each(googleImageSpecs)('resolves defaults and round-trips $displayName', spec => {
    const task = service.validate({ model: spec.key, params: { prompt } })
    expect(task.params).toMatchObject({ prompt: '天空', count: 1, aspectRatio: '1:1', imageSize: '1K' })
    expect(task.mode).toBe('sync')
    expect(task.media).toEqual([])
    const persisted = z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(task.config)))
    expect(spec.parseConfig(persisted)).toEqual(task.parsedConfig)
    expect(task.pricingInput).toEqual({ billingMetric: 'image', pricingKey: 'size:1K', usageAmount: 1 })
    expect(service.estimate(task).metrics).toEqual({ images: 1 })
    for (const params of [
      {}, { prompt: ' ' }, { prompt: 'x'.repeat(32_001) }, { prompt, count: 0 }, { prompt, count: 1.5 },
      { prompt, count: (spec.capabilities.maxOutputs ?? 0) + 1 }, { prompt, count: '2' }, { prompt, aspectRatio: '5:3' },
      { prompt, imageSize: '8K' }, { prompt, unknown: true },
    ]) {
      expect(() => service.validate({ model: spec.key, params })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
    for (const { value: aspectRatio } of spec.ui?.frame?.ratios ?? []) {
      expect(spec.paramsSchema.parse({ prompt: 'x'.repeat(32_000), aspectRatio }).aspectRatio).toBe(aspectRatio)
    }
    expect(() => spec.parseConfig({ params: task.params, media: [{ ...input, kind: 'audio' }] })).toThrow()
  })

  it.each([
    [imagen, '1K', 4, 0.16], [imagen, '2K', 1, 0.04],
    [flash, '512', 16, 0.72], [flash, '1K', 1, 0.067], [flash, '2K', 2, 0.202], [flash, '4K', 3, 0.453],
    [pro, '1K', 1, 0.134], [pro, '2K', 2, 0.268], [pro, '4K', 16, 3.84],
  ] as const)('prices image tier %#', (spec, imageSize, count, amount) => {
    const task = service.validate({ model: spec.key, params: { prompt, imageSize, count } })
    expect(task.pricingInput).toEqual({ billingMetric: 'image', pricingKey: `size:${imageSize}`, usageAmount: count })
    expect(service.estimate(task)).toEqual({ currency: 'USD', amount, metrics: { images: count } })
  })

  it('limits Imagen to text and supported person controls', () => {
    const model = imagen.key
    expect(service.validate({ model, params: { prompt } }).params.personGeneration).toBe('allow_adult')
    expect(() => service.validate({ model, params: { prompt }, media: [input] })).toThrow()
    for (const unsupported of [{ personGeneration: 'none' }, { aspectRatio: '2:3' }, { imageSize: '4K' }, { webSearch: false }]) {
      expect(() => service.validate({ model, params: { prompt, ...unsupported } })).toThrow()
    }
  })

  it.each([flash, pro])('keeps up to fourteen ordered input images for $displayName', spec => {
    const media = Array.from({ length: 14 }, () => ({ ...input, mediaObjectId: newMediaObjectId(), role: 'input' as const }))
    const draft = { model: spec.key, params: { prompt } }
    expect(service.validate({ ...draft, media }).media).toEqual(media)
    expect(service.validate({ ...draft, media: [input] }).media).toEqual([input])
    expect(() => service.validate({ ...draft, media: [...media, input] })).toThrow()
    expect(service.validate({ ...draft, media: [{ ...input, role: 'reference' }] }).media).toEqual([{ ...input, role: 'input' }])
    for (const role of ['first_frame', 'last_frame'] as const) {
      expect(() => service.validate({ ...draft, media: [{ ...input, role }] })).toThrow()
    }
  })

  it('limits extra aspect ratios, small images, search and thinking controls to Flash', () => {
    const extras = { imageSize: '512', aspectRatio: '1:8', imageSearch: true, thinkingLevel: 'high', includeThoughts: true }
    expect(service.validate({ model: flash.key, params: { prompt, ...extras } }).params).toMatchObject(extras)
    for (const [key, value] of Object.entries(extras)) {
      expect(() => service.validate({ model: pro.key, params: { prompt, [key]: value } })).toThrow()
    }
    expect(() => flash.paramsSchema.parse({ prompt, thinkingLevel: 'medium' })).toThrow()
  })
})

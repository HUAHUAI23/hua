import { HuaGenerationService } from '@hua/generation'
import { newMediaObjectId } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { googleVideoSpecs } from '../src/google/veo.ts'

const [standard, fast] = googleVideoSpecs
const service = new HuaGenerationService()
for (const spec of googleVideoSpecs) service.models.register(spec)
const params = { prompt: '云海' }
const first = { kind: 'image', role: 'first_frame', mediaObjectId: newMediaObjectId(), metadata: { mimeType: 'image/png' } } as const
const last = { kind: 'image', role: 'last_frame', mediaObjectId: newMediaObjectId() } as const
const ref = { kind: 'image', role: 'reference', mediaObjectId: newMediaObjectId() } as const

for (const spec of googleVideoSpecs) describe(spec.displayName, () => {
  const model = spec.key

  it('defaults to landscape 720p and validates persisted frame pairs', () => {
    const task = service.validate({ model, params, media: [first, last] })
    expect(task.mode).toBe('async')
    expect(task.params).toEqual({ ...params, aspectRatio: '16:9', resolution: '720p', durationSeconds: 8, personGeneration: 'allow_all' })
    expect(task.media).toEqual([first, last])
    const persisted = z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(task.config)))
    expect(spec.collectInputResources(spec.parseConfig(persisted))).toEqual(task.media)
    expect(service.validate({ model, params, media: [first] }).media).toEqual([first])
    expect(service.validate({ model, params, media: [ref, ref, ref] }).media).toHaveLength(3)
  })

  it('rejects unsupported roles, counts, mixed slots and non-images on draft and replay', () => {
    for (const media of [
      [last], [first, first], [first, last, last], [first, ref], [last, ref], [first, last, ref],
      [ref, ref, ref, ref], [{ ...ref, role: 'input' }], [{ kind: 'image', mediaObjectId: newMediaObjectId() }],
      [{ ...first, kind: 'video' }], [{ ...ref, kind: 'audio' }],
    ] as const) {
      expect(() => service.validate({ model, params, media })).toThrow()
      expect(() => spec.parseConfig({ params, media })).toThrow()
    }
    for (const durationSeconds of [4, 6]) {
      expect(() => service.validate({ model, params: { ...params, durationSeconds }, media: [ref] })).toThrow()
      for (const resolution of ['1080p', '4k']) {
        expect(() => spec.paramsSchema.parse({ ...params, resolution, durationSeconds })).toThrow()
      }
    }
  })

  it('rejects invalid parameter values', () => {
    for (const invalid of [
      { prompt: '' }, { resolution: '480p' }, { aspectRatio: '1:1' }, { personGeneration: 'dont_allow' },
      { count: 2 }, ...[3, 5, 7, 9, 4.5, '8'].map(durationSeconds => ({ durationSeconds })),
    ]) {
      expect(() => service.validate({ model, params: { ...params, ...invalid } })).toThrow()
    }
  })
})

it.each([
  [standard, '720p', 4, 1.6], [standard, '720p', 6, 2.4], [standard, '720p', 8, 3.2],
  [standard, '1080p', 8, 3.2], [standard, '4k', 8, 4.8],
  [fast, '720p', 4, 0.4], [fast, '720p', 6, 0.6], [fast, '720p', 8, 0.8],
  [fast, '1080p', 8, 0.96], [fast, '4k', 8, 2.4],
] as const)('prices video tier %#', (spec, resolution, durationSeconds, amount) => {
  const task = service.validate({
    model: spec.key,
    params: { ...params, aspectRatio: '9:16', personGeneration: 'allow_adult', resolution, durationSeconds },
  })
  expect(task.pricingInput).toEqual({ pricingKey: `resolution:${resolution}`, billingMetric: 'duration_second', usageAmount: durationSeconds })
  expect(service.estimate(task)).toEqual({ currency: 'USD', amount, metrics: { durationSeconds } })
})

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

  it.each([
    ['text', [], 'allow_all', 'allow_adult'],
    ['first frame', [first], 'allow_adult', 'allow_all'],
    ['frame pair', [first, last], 'allow_adult', 'allow_all'],
    ['references', [ref, ref, ref], 'allow_adult', 'allow_all'],
  ] as const)('resolves and checks person generation for %s on draft and replay', (_, media, allowed, invalid) => {
    const task = service.validate({ model, params, media })
    expect(task.mode).toBe('async')
    expect(spec.ui?.defaults).not.toHaveProperty('personGeneration')
    const resolved = { ...params, aspectRatio: '16:9', resolution: '720p', durationSeconds: 8, personGeneration: allowed }
    expect(task.config).toEqual({ params: resolved, media })
    expect(spec.parseConfig({ params, media })).toEqual(task.config)
    const persisted = z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(task.config)))
    const parsed = spec.parseConfig(persisted)
    expect(parsed).toEqual(task.config)
    expect(spec.collectInputResources(parsed)).toEqual(media)
    expect(service.validate({ model, params: resolved, media }).parsedConfig).toEqual(parsed)
    const rejected = { params: { ...params, personGeneration: invalid }, media }
    expect(() => service.validate({ model, ...rejected })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => spec.parseConfig(rejected)).toThrow()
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
  })

  it('rejects short reference videos and high-resolution tasks or quotes', () => {
    for (const durationSeconds of [4, 6]) {
      expect(() => service.validate({ model, params: { ...params, durationSeconds }, media: [ref] })).toThrow()
      for (const resolution of ['1080p', '4k']) {
        expect(() => spec.paramsSchema.parse({ ...params, resolution, durationSeconds })).toThrow()
        expect(() => spec.pricingProfile.estimate({
          billingMetric: 'duration_second', pricingKey: `resolution:${resolution}`, usageAmount: durationSeconds,
        })).toThrow()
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
    params: { ...params, aspectRatio: '9:16', personGeneration: 'allow_all', resolution, durationSeconds },
  })
  expect(task.pricingInput).toEqual({ pricingKey: `resolution:${resolution}`, billingMetric: 'duration_second', usageAmount: durationSeconds })
  expect(service.estimate(task)).toEqual({ currency: 'USD', amount, metrics: { durationSeconds } })
})

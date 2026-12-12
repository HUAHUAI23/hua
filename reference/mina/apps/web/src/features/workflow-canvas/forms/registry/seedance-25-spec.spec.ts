import { expect, test } from 'bun:test'
import { VolcengineSeedance25ParamsSchema } from '@mina/contracts/modules/tasks/video-model-params'
import { paramsForSpec, resolveClientModel } from './client-model-registry'
import { seedance25ClientModelSpec } from './seedance-25-spec'
import { seedance25FlashClientModelSpec } from './seedance-25-flash-spec'
import { videoClientModelSpecs } from './video-specs'
import './index'

test('registers 2.5 with 50 references and valid defaults when switching from older models', () => {
  const spec = seedance25ClientModelSpec
  expect(resolveClientModel(spec.key)).toBe(spec)
  const params = paramsForSpec({ durationSeconds: 12, cameraFixed: false, serviceTier: 'flex', outputFormat: 'mp4' }, spec)
  expect(params.durationSeconds).toBe(12)
  expect('cameraFixed' in params).toBe(false)
  expect('serviceTier' in params).toBe(false)
  expect(spec.defaults.durationSeconds).toBe(-1)
  expect(spec.defaults.ratio).toBe('adaptive')
  expect(spec.mediaCapabilities).toEqual({ firstFrame: true, lastFrame: true, referenceImages: { max: 30 }, referenceVideos: { max: 10 }, referenceAudios: { max: 10 } })
  expect(VolcengineSeedance25ParamsSchema.safeParse(params).success).toBe(true)
  expect(VolcengineSeedance25ParamsSchema.safeParse(paramsForSpec({ durationSeconds: 2, resolution: '4k' }, spec)).success).toBe(true)
})

test('switching back to 2.0 and 1.5 removes 2.5 parameters and resets unsupported durations/resolution', () => {
  for (const model of ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-1-5-pro-251215']) {
    const spec = resolveClientModel({ kind: 'video_generation', provider: 'volcengine', model })!
    const params = paramsForSpec({ durationSeconds: 30, outputFormat: 'mov', omniReferenceTaskType: 'extend', watermark: true, resolution: '1080p' }, spec)
    expect(params.durationSeconds).toBe(5)
    expect('outputFormat' in params).toBe(false)
    expect('omniReferenceTaskType' in params).toBe(false)
    expect('watermark' in params).toBe(false)
    expect(params.resolution).toBe(model.includes('fast') ? '720p' : '1080p')
  }
})

test('shared schema rejects fixed edit duration and edit/extend ratios', () => {
  const schema = VolcengineSeedance25ParamsSchema
  expect(schema.safeParse({ omniReferenceTaskType: 'edit', durationSeconds: 5 }).success).toBe(false)
  expect(schema.safeParse({ omniReferenceTaskType: 'extend', ratio: '16:9' }).success).toBe(false)
  expect(schema.safeParse({ omniReferenceTaskType: 'edit', outputFormat: 'mov', durationSeconds: -1, ratio: 'adaptive' }).success).toBe(true)
})

test('switching to 2.5 Flash normalizes unsupported 2.5 settings while keeping supported values', () => {
  const params = paramsForSpec({ durationSeconds: 31, resolution: '1080p', outputFormat: 'mov', omniReferenceTaskType: 'edit', watermark: true }, seedance25FlashClientModelSpec)
  expect(params.durationSeconds).toBe(-1)
  expect(params.resolution).toBe('720p')
  expect(params.outputFormat).toBe('mov')
  expect(params.omniReferenceTaskType).toBe('edit')
  expect(params.ratio).toBe('adaptive')
  expect(params.watermark).toBe(true)
})

test('switching to Seedance 2.0 mini drops 2.5-only fields without losing supported values', () => {
  const mini = videoClientModelSpecs.find((spec) => spec.key.model === 'doubao-seedance-2-0-mini-260615')!
  const params = paramsForSpec({ durationSeconds: 12, ratio: '9:16', resolution: '720p', generateAudio: false, watermark: true, outputFormat: 'mov', omniReferenceTaskType: 'extend' }, mini)
  expect(params.durationSeconds).toBe(12)
  expect(params.ratio).toBe('9:16')
  expect(params.resolution).toBe('720p')
  expect(params.generateAudio).toBe(false)
  expect(params.watermark).toBe(true)
  expect('outputFormat' in params).toBe(false)
  expect('omniReferenceTaskType' in params).toBe(false)
})

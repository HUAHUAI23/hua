import { describe, expect, test } from 'bun:test'

import { GoogleGeminiImageSpec } from './google/gemini.spec'
import { GoogleVeoSpec } from './google/veo.spec'
import { VolcengineSeedanceSpec } from './volcengine/seedance.spec'

const imageInput = (url = 'data:image/png;base64,abc') => ({
  kind: 'image' as const,
  role: 'reference_image' as const,
  url,
})

describe('provider model specs', () => {
  test('Google Gemini image applies defaults and derives pricing/resources', () => {
    const spec = new GoogleGeminiImageSpec('gemini-3.1-flash-image-preview')
    const config = spec.prepareConfig({
      draft: { kind: 'image_generation', provider: 'google', model: 'gemini-3.1-flash-image-preview', prompt: 'image', params: {} },
      media: { inputImages: [imageInput()], referenceImages: [], referenceAudios: [], referenceVideos: [] },
    })
    const parsed = spec.parseConfig(config)
    expect(parsed.params).toMatchObject({ aspectRatio: '1:1', count: 1, imageSize: '1K' })
    expect(spec.collectInputResources(parsed)).toHaveLength(1)
    expect(spec.getPricingInput(parsed)).toMatchObject({ billingMetric: 'image', pricingKey: 'size:1K', usageAmount: 1 })
  })

  test('Google Veo rejects too many reference images', () => {
    const spec = new GoogleVeoSpec('veo-3.1-generate-preview')
    expect(() => spec.prepareConfig({
      draft: { kind: 'video_generation', provider: 'google', model: spec.key.model, prompt: 'video', params: {} },
      media: { inputImages: [], referenceImages: [imageInput(), imageInput(), imageInput(), imageInput()], referenceAudios: [], referenceVideos: [] },
    })).toThrow('supports at most 3')
  })

  test('Volcengine Seedance derives async mode, pricing, and resources', () => {
    const spec = new VolcengineSeedanceSpec('doubao-seedance-2-0-260128')
    const config = spec.prepareConfig({
      draft: { kind: 'video_generation', provider: 'volcengine', model: spec.key.model, prompt: 'video', params: { durationSeconds: 6, resolution: '720p', returnLastFrame: true } },
      media: { inputImages: [], firstFrame: { ...imageInput(), role: 'first_frame' }, referenceImages: [imageInput()], referenceAudios: [], referenceVideos: [] },
    })
    const parsed = spec.parseConfig(config)
    expect(spec.getTaskMode()).toBe('async')
    expect(spec.collectInputResources(parsed).map((input) => input.role)).toEqual(['first_frame', 'reference_image'])
    expect(spec.getPricingInput(parsed)).toMatchObject({ pricingKey: 'resolution:720p', usageAmount: 6 })
  })

  test('Volcengine Seedance 2.0 supports 1080p pricing', () => {
    const spec = new VolcengineSeedanceSpec('doubao-seedance-2-0-260128')
    const config = spec.prepareConfig({
      draft: { kind: 'video_generation', provider: 'volcengine', model: spec.key.model, prompt: 'video', params: { durationSeconds: 6, resolution: '1080p' } },
      media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] },
    })
    expect(spec.getPricingInput(spec.parseConfig(config))).toMatchObject({ pricingKey: 'resolution:1080p', usageAmount: 6 })
  })

  test('Volcengine Seedance supports smart duration with conservative max-duration pricing', () => {
    const spec = new VolcengineSeedanceSpec('doubao-seedance-2-0-260128')
    const config = spec.prepareConfig({
      draft: { kind: 'video_generation', provider: 'volcengine', model: spec.key.model, prompt: 'video', params: { durationSeconds: -1, resolution: '720p' } },
      media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] },
    })
    expect(spec.getPricingInput(spec.parseConfig(config))).toMatchObject({ pricingKey: 'resolution:720p', usageAmount: 15 })
  })

  test('Volcengine Seedance 1.5 Pro rejects generic reference images', () => {
    const spec = new VolcengineSeedanceSpec('doubao-seedance-1-5-pro-251215')
    expect(() => spec.prepareConfig({
      draft: { kind: 'video_generation', provider: 'volcengine', model: spec.key.model, prompt: 'video', params: { durationSeconds: 6, resolution: '720p' } },
      media: { inputImages: [], referenceImages: [imageInput()], referenceAudios: [], referenceVideos: [] },
    })).toThrow('referenceImages supports at most 0')
  })

  test('Volcengine Seedance 2.0 Fast rejects 1080p and unknown models', () => {
    const fast = new VolcengineSeedanceSpec('doubao-seedance-2-0-fast-260128')
    expect(() => fast.prepareConfig({
      draft: { kind: 'video_generation', provider: 'volcengine', model: fast.key.model, prompt: 'video', params: { durationSeconds: 6, resolution: '1080p' } },
      media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] },
    })).toThrow('does not support 1080p')
    expect(() => new VolcengineSeedanceSpec('jimeng-video-seedance-2.0')).toThrow('Unknown Volcengine Seedance model')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { MediaObjectIdSchema } from '@hua/contracts'
import { HuaGenerationService, type MediaInput } from '@hua/generation'
import {
  VOLCENGINE_SEEDANCE_SPECS,
  createVolcengineSeedanceSpec,
  volcengineSeedance15ProSpec,
  volcengineSeedance20FastSpec,
  volcengineSeedance20MiniSpec,
  volcengineSeedance20Spec,
  volcengineSeedance25FlashSpec,
  volcengineSeedance25Spec,
} from '../src/volcengine/seedance.ts'

function mediaItem(
  kind: MediaInput['kind'],
  role: MediaInput['role'],
  index: number,
  durationSeconds?: number,
): MediaInput {
  const suffix = String(index + 1).padStart(12, '0')
  return {
    mediaObjectId: MediaObjectIdSchema.parse(`018f2f4e-7a50-7cc0-8a13-${suffix}`),
    kind,
    ...(role === undefined ? {} : { role }),
    ...(durationSeconds === undefined ? {} : { metadata: { durationSeconds } }),
  }
}

function serviceWithAllSeedance(): HuaGenerationService {
  const service = new HuaGenerationService()
  for (const spec of VOLCENGINE_SEEDANCE_SPECS) service.models.register(spec)
  return service
}

describe('Volcengine Ark Seedance ModelSpecs', () => {
  it('validates Seedance 2.0, 2.0 Fast, and 1.5 Pro defaults, capabilities, and pricing without network calls', () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const service = serviceWithAllSeedance()

      // Seedance 2.0: async, first/last frame + references up to 9 images, smart duration bills 15s.
      const v20 = service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '镜头缓慢推近', durationSeconds: 6, resolution: '720p', returnLastFrame: true },
        media: [
          mediaItem('image', 'first_frame', 0),
          mediaItem('image', 'last_frame', 1),
          mediaItem('image', 'reference', 2),
          mediaItem('video', 'reference', 3),
          mediaItem('audio', 'reference', 4),
        ],
      })
      expect(v20.mode).toBe('async')
      expect(v20.media.map(item => item.role)).toEqual(['first_frame', 'last_frame', 'reference', 'reference', 'reference'])
      expect(v20.pricingInput).toEqual({ pricingKey: 'resolution:720p', billingMetric: 'duration_second', usageAmount: 6 })
      expect(service.estimate(v20)).toEqual({ currency: 'CNY', amount: 3, metrics: { durationSeconds: 6 } })
      expect(volcengineSeedance20Spec.parseConfig(v20.parsedConfig)).toEqual(v20.parsedConfig)

      const v20Smart1080 = service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '高清夜景', durationSeconds: -1, resolution: '1080p' },
      })
      expect(v20Smart1080.pricingInput).toEqual({ pricingKey: 'resolution:1080p', billingMetric: 'duration_second', usageAmount: 15 })
      expect(service.estimate(v20Smart1080)).toEqual({ currency: 'CNY', amount: 12, metrics: { durationSeconds: 15 } })

      // Reject >9 total images (first + last + 8 references = 10) and duplicate first_frame.
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '超限图片' },
        media: [
          mediaItem('image', 'first_frame', 0),
          mediaItem('image', 'last_frame', 1),
          ...Array.from({ length: 8 }, (_, index) => mediaItem('image', 'reference', index + 2)),
        ],
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '重复首帧' },
        media: [mediaItem('image', 'first_frame', 0), mediaItem('image', 'first_frame', 1)],
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '重复尾帧' },
        media: [mediaItem('image', 'last_frame', 0), mediaItem('image', 'last_frame', 1)],
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '不支持服务档位', serviceTier: 'flex' },
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '不支持固定镜头', cameraFixed: true },
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
      expect(() => service.validate({
        model: volcengineSeedance20Spec.key,
        params: { prompt: '无角色输入' },
        media: [mediaItem('image', 'input', 0)],
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

      // Seedance 2.0 Fast rejects 1080p and prices 480p/720p at 0.40 CNY/s.
      const v20Fast = service.validate({
        model: volcengineSeedance20FastSpec.key,
        params: { prompt: '快速预览' },
      })
      expect(v20Fast.params).toMatchObject({ durationSeconds: 5, resolution: '720p', ratio: '16:9', generateAudio: true })
      expect(service.estimate(v20Fast)).toEqual({ currency: 'CNY', amount: 2, metrics: { durationSeconds: 5 } })
      expect(() => service.validate({
        model: volcengineSeedance20FastSpec.key,
        params: { prompt: '超清', resolution: '1080p' },
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))

      // Seedance 1.5 Pro allows first/last frames + cameraFixed + serviceTier, rejects reference images & webSearch & >12s.
      const v15 = service.validate({
        model: volcengineSeedance15ProSpec.key,
        params: { prompt: '固定镜头', durationSeconds: -1, resolution: '720p', cameraFixed: true, serviceTier: 'flex' },
        media: [mediaItem('image', 'first_frame', 0), mediaItem('image', 'last_frame', 1)],
      })
      expect(v15.pricingInput).toEqual({ pricingKey: 'resolution:720p', billingMetric: 'duration_second', usageAmount: 12 })
      expect(service.estimate(v15)).toEqual({ currency: 'CNY', amount: 8.4, metrics: { durationSeconds: 12 } })
      expect(() => service.validate({
        model: volcengineSeedance15ProSpec.key,
        params: { prompt: '不支持参考图' },
        media: [mediaItem('image', 'reference', 0)],
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
      for (const params of [
        { prompt: '超长', durationSeconds: 13 },
        { prompt: '不支持联网', webSearch: true },
      ]) {
        expect(() => service.validate({ model: volcengineSeedance15ProSpec.key, params }))
          .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
      }

      // Unknown Seedance model (including inherited Object.prototype keys) fails loudly.
      for (const unknownModel of ['jimeng-video-seedance-2.0', 'constructor', 'toString', '__proto__']) {
        expect(() => createVolcengineSeedanceSpec(unknownModel))
          .toThrow(expect.objectContaining({ code: 'HUA_GEN_MODEL_NOT_FOUND' }))
      }
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('enforces Seedance 2.0 mini frame pairing, audio pairing, and 480p/720p limits', () => {
    const service = serviceWithAllSeedance()
    const model = volcengineSeedance20MiniSpec.key

    const defaults = service.validate({ model, params: { prompt: 'A slow camera move' } })
    expect(defaults.params).toMatchObject({ durationSeconds: 5, ratio: '16:9', resolution: '720p', generateAudio: true })
    expect(service.estimate(defaults)).toEqual({ currency: 'CNY', amount: 2, metrics: { durationSeconds: 5 } })

    const withAudio = service.validate({
      model,
      params: { prompt: '带音频参考', durationSeconds: 15, resolution: '720p' },
      media: [mediaItem('image', 'reference', 0), mediaItem('audio', 'reference', 1, 3)],
    })
    expect(withAudio.media).toHaveLength(2)
    expect(service.estimate(withAudio)).toEqual({ currency: 'CNY', amount: 6, metrics: { durationSeconds: 15 } })

    const maxRefs = service.validate({
      model,
      params: { prompt: '满额参考' },
      media: [
        ...Array.from({ length: 9 }, (_, i) => mediaItem('image', 'reference', i)),
        ...Array.from({ length: 3 }, (_, i) => mediaItem('video', 'reference', i + 10)),
        ...Array.from({ length: 3 }, (_, i) => mediaItem('audio', 'reference', i + 20)),
      ],
    })
    expect(maxRefs.media).toHaveLength(15)

    // Audio without image/video reference is rejected.
    expect(() => service.validate({
      model,
      params: { prompt: '纯音频' },
      media: [mediaItem('audio', 'reference', 0)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))

    // Frame constraints: lastFrame requires firstFrame, adaptive ratio, and no mixed references.
    expect(() => service.validate({
      model,
      params: { prompt: '仅尾帧', ratio: 'adaptive' },
      media: [mediaItem('image', 'last_frame', 0)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model,
      params: { prompt: '非自适应首帧', ratio: '16:9' },
      media: [mediaItem('image', 'first_frame', 0)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model,
      params: { prompt: '首帧混参考', ratio: 'adaptive' },
      media: [mediaItem('image', 'first_frame', 0), mediaItem('image', 'reference', 1)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    for (const params of [
      { prompt: 'a', durationSeconds: 16 },
      { prompt: 'a', resolution: '1080p' },
      { prompt: 'a', serviceTier: 'flex' },
      { prompt: 'a', cameraFixed: true },
    ]) {
      expect(() => service.validate({ model, params }))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
  })

  it('enforces Seedance 2.5 and 2.5 Flash omni-reference, duration totals, frame rules, and pricing tiers', () => {
    const service = serviceWithAllSeedance()
    const v25 = volcengineSeedance25Spec.key
    const v25Flash = volcengineSeedance25FlashSpec.key

    // Defaults and 4-30s + smart duration (-1 -> 30s) pricing across all 2.5 tiers.
    const default25 = service.validate({ model: v25, params: { prompt: '参考@视频1的运镜' } })
    expect(default25.params).toMatchObject({
      durationSeconds: -1,
      ratio: 'adaptive',
      resolution: '720p',
      outputFormat: 'mp4',
      omniReferenceTaskType: 'auto',
      generateAudio: true,
    })
    for (const [resolution, rateFen] of [['480p', 50], ['720p', 50], ['1080p', 80]] as const) {
      for (const durationSeconds of [-1, 4, 30] as const) {
        const validated = service.validate({ model: v25, params: { prompt: '估价', resolution, durationSeconds } })
        const billedSeconds = durationSeconds === -1 ? 30 : durationSeconds
        expect(validated.pricingInput).toEqual({
          pricingKey: `resolution:${resolution}`,
          billingMetric: 'duration_second',
          usageAmount: billedSeconds,
        })
        expect(service.estimate(validated)).toEqual({
          currency: 'CNY',
          amount: (rateFen * billedSeconds) / 100,
          metrics: { durationSeconds: billedSeconds },
        })
      }
    }

    // Pure audio and 50 total references accepted on Seedance 2.5.
    const audioOnly = service.validate({
      model: v25,
      params: { prompt: '按节拍生成', omniReferenceTaskType: 'reference' },
      media: [mediaItem('audio', 'reference', 0, 30)],
    })
    expect(audioOnly.media).toHaveLength(1)

    const full50 = service.validate({
      model: v25,
      params: { prompt: '全量参考', durationSeconds: 30 },
      media: [
        ...Array.from({ length: 30 }, (_, i) => mediaItem('image', 'reference', i)),
        ...Array.from({ length: 10 }, (_, i) => mediaItem('video', 'reference', i + 40)),
        ...Array.from({ length: 10 }, (_, i) => mediaItem('audio', 'reference', i + 60)),
      ],
    })
    expect(full50.media).toHaveLength(50)

    // Exceeding any reference modality cap fails with HUA_GEN_UNSUPPORTED.
    expect(() => service.validate({
      model: v25,
      params: { prompt: '超30图' },
      media: Array.from({ length: 31 }, (_, i) => mediaItem('image', 'reference', i)),
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    // Frame, edit/extend, and reference duration constraints.
    expect(() => service.validate({
      model: v25,
      params: { prompt: '仅尾帧' },
      media: [mediaItem('image', 'last_frame', 0)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '首帧非adaptive', ratio: '16:9' },
      media: [mediaItem('image', 'first_frame', 0)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '首帧混参考' },
      media: [mediaItem('image', 'first_frame', 0), mediaItem('audio', 'reference', 1)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    for (const mode of ['reference', 'edit', 'extend'] as const) {
      expect(() => service.validate({ model: v25, params: { prompt: '缺参考', omniReferenceTaskType: mode } }))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }

    // Single-video edit requires >= 4s video, adaptive ratio, and durationSeconds = -1; extend allows explicit duration with video.
    expect(() => service.validate({
      model: v25,
      params: { prompt: '单视频编辑过短', omniReferenceTaskType: 'edit' },
      media: [mediaItem('video', 'reference', 0, 3)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '编辑非adaptive比例', omniReferenceTaskType: 'edit', ratio: '16:9' },
      media: [mediaItem('video', 'reference', 0, 10)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '编辑指定时长', omniReferenceTaskType: 'edit', durationSeconds: 10 },
      media: [mediaItem('video', 'reference', 0, 10)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '单个音频超时' },
      media: [mediaItem('audio', 'reference', 0, 31)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25,
      params: { prompt: '视频总时长超30s' },
      media: [mediaItem('video', 'reference', 0, 20), mediaItem('video', 'reference', 1, 15)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    const extendValid = service.validate({
      model: v25,
      params: { prompt: '延长视频', omniReferenceTaskType: 'extend', durationSeconds: 20 },
      media: [mediaItem('video', 'reference', 0, 3)],
    })
    expect(extendValid.params.durationSeconds).toBe(20)
    expect(() => service.validate({
      model: v25,
      params: { prompt: '总时长超30s' },
      media: [mediaItem('video', 'reference', 0, 20), mediaItem('audio', 'reference', 1, 11)],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))

    // Seedance 2.5 Flash: allows 30s, mov, pure audio, max 10/5/5 refs; rejects 1080p and >10 images.
    const flashValid = service.validate({
      model: v25Flash,
      params: { prompt: '快速生成', durationSeconds: 30, outputFormat: 'mov', resolution: '480p' },
      media: [mediaItem('audio', 'reference', 0, 30)],
    })
    expect(service.estimate(flashValid)).toEqual({ currency: 'CNY', amount: 15, metrics: { durationSeconds: 30 } })
    expect(() => service.validate({
      model: v25Flash,
      params: { prompt: '不支持1080p', resolution: '1080p' },
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    expect(() => service.validate({
      model: v25Flash,
      params: { prompt: '超10图' },
      media: Array.from({ length: 11 }, (_, i) => mediaItem('image', 'reference', i)),
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    // Model identity mismatch in parseConfig fails loudly.
    expect(() => volcengineSeedance25Spec.parseConfig({ ...default25.config, model: v25Flash }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))

    // Unknown or inherited pricing keys fail loudly instead of returning NaN.
    for (const pricingKey of ['resolution:4K', 'constructor', 'toString', '__proto__']) {
      expect(() => volcengineSeedance25Spec.pricingProfile.estimate({
        pricingKey,
        billingMetric: 'duration_second',
        usageAmount: 5,
      })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
  })

  it('preserves persisted Seedance media slots on JSON round-trip and rejects mismatched slot role or kind', () => {
    const service = serviceWithAllSeedance()
    const v25 = volcengineSeedance25Spec.key

    const frameTask = service.validate({
      model: v25,
      params: { prompt: '首尾帧过渡', ratio: 'adaptive' },
      media: [mediaItem('image', 'first_frame', 0), mediaItem('image', 'last_frame', 1)],
    })
    const roundTrippedFrames = JSON.parse(JSON.stringify(frameTask.config)) as typeof frameTask.config
    expect(volcengineSeedance25Spec.parseConfig(roundTrippedFrames)).toEqual(frameTask.parsedConfig)

    const refTask = service.validate({
      model: v25,
      params: { prompt: '全能参考', omniReferenceTaskType: 'reference' },
      media: [
        mediaItem('image', 'reference', 0),
        mediaItem('video', 'reference', 1, 5),
        mediaItem('audio', 'reference', 2, 5),
      ],
    })
    const roundTrippedRefs = JSON.parse(JSON.stringify(refTask.config)) as typeof refTask.config
    expect(volcengineSeedance25Spec.parseConfig(roundTrippedRefs)).toEqual(refTask.parsedConfig)

    const baseFrameMedia = (roundTrippedFrames as {
      readonly media: {
        readonly firstFrame?: Record<string, unknown>
        readonly lastFrame?: Record<string, unknown>
        readonly referenceImages: readonly Record<string, unknown>[]
        readonly referenceVideos: readonly Record<string, unknown>[]
        readonly referenceAudios: readonly Record<string, unknown>[]
      }
    }).media
    const baseFirstFrame = baseFrameMedia.firstFrame
    const baseLastFrame = baseFrameMedia.lastFrame
    const baseRefMedia = (roundTrippedRefs as {
      readonly media: {
        readonly referenceImages: readonly Record<string, unknown>[]
        readonly referenceVideos: readonly Record<string, unknown>[]
        readonly referenceAudios: readonly Record<string, unknown>[]
      }
    }).media
    const baseRefImage = baseRefMedia.referenceImages[0]
    const baseRefVideo = baseRefMedia.referenceVideos[0]
    const baseRefAudio = baseRefMedia.referenceAudios[0]
    if (
      baseFirstFrame === undefined
      || baseLastFrame === undefined
      || baseRefImage === undefined
      || baseRefVideo === undefined
      || baseRefAudio === undefined
    ) {
      throw new Error('Expected persisted Seedance media entries in round-tripped configs.')
    }

    const corruptedConfigs = [
      { ...roundTrippedFrames, media: { ...baseFrameMedia, firstFrame: { ...baseFirstFrame, role: 'reference' } } },
      { ...roundTrippedFrames, media: { ...baseFrameMedia, firstFrame: { mediaObjectId: baseFirstFrame.mediaObjectId, kind: 'image' } } },
      { ...roundTrippedFrames, media: { ...baseFrameMedia, firstFrame: { ...baseFirstFrame, kind: 'video' } } },
      { ...roundTrippedFrames, media: { ...baseFrameMedia, lastFrame: { ...baseLastFrame, role: 'first_frame' } } },
      { ...roundTrippedFrames, media: { ...baseFrameMedia, lastFrame: { ...baseLastFrame, kind: 'audio' } } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceImages: [{ ...baseRefImage, role: 'first_frame' }] } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceImages: [{ ...baseRefImage, kind: 'video' }] } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceVideos: [{ ...baseRefVideo, kind: 'image' }] } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceVideos: [{ ...baseRefVideo, role: 'input' }] } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceAudios: [{ ...baseRefAudio, kind: 'video' }] } },
      { ...roundTrippedRefs, media: { ...baseRefMedia, referenceAudios: [{ ...baseRefAudio, role: 'last_frame' }] } },
    ]
    for (const corrupted of corruptedConfigs) {
      expect(() => volcengineSeedance25Spec.parseConfig(corrupted))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
  })
})

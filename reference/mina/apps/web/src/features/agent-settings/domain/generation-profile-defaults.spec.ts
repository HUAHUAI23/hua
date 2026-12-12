import { describe, expect, test } from 'bun:test'
import { getDefaultGenerationProfile, VideoGenerationDefaultsSchema } from '@mina/contracts/modules/agent/generation-profile'
import { VOLCENGINE_SEEDANCE_2_5_MODEL, VOLCENGINE_SEEDANCE_2_5_DURATIONS, VolcengineSeedance25ParamsSchema } from '@mina/contracts/modules/tasks/video-model-params'
import type { TaskModelDescriptor } from '@mina/contracts/modules/tasks/model-catalog'

import {
  VOLCENGINE_SEEDREAM_5_5_FRAME,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS,
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
} from '@mina/contracts/modules/tasks/image-model-params'
import { VOLCENGINE_VIDEO_FRAME } from '@mina/contracts/modules/tasks/video-model-params'
import { frameSelectionPatch } from '@mina/contracts/modules/tasks/frame-options'

import {
  applyImageFramePatch,
  applyVideoFramePatch,
  createImageDefaultsForModel,
  createVideoDefaultsForModel,
  imageFrameParams,
  imageResolutionKeys,
  modelValue,
  videoAspectParamKeys,
  videoFrameParams,
} from './generation-profile-defaults'

const imageModel = {
  available: true,
  billingMode: 'platform_credit',
  capabilities: {},
  defaults: { count: 1, imageSize: '2K' },
  displayName: 'Image model',
  fields: [
    {
      defaultValue: '2K',
      key: 'imageSize',
      kind: 'select',
      label: 'Image size',
      options: [{ label: '2K', value: '2K' }],
      section: 'basic',
    },
    {
      defaultValue: '4:3',
      key: 'aspectRatio',
      kind: 'select',
      label: 'Aspect ratio',
      options: [{ label: '4:3', value: '4:3' }],
      section: 'basic',
    },
  ],
  kind: 'image_generation',
  model: 'image-model',
  provider: 'test',
} satisfies TaskModelDescriptor

const videoModel = {
  available: true,
  billingMode: 'platform_credit',
  capabilities: {},
  defaults: { resolution: '1080p' },
  displayName: 'Video model',
  fields: [
    {
      defaultValue: '7',
      key: 'durationSeconds',
      kind: 'integer',
      label: 'Duration',
      section: 'basic',
    },
    {
      defaultValue: '1080p',
      key: 'resolution',
      kind: 'select',
      label: 'Resolution',
      options: [{ label: '1080p', value: '1080p' }],
      section: 'basic',
    },
    {
      defaultValue: '9:16',
      key: 'ratio',
      kind: 'select',
      label: 'Ratio',
      options: [{ label: '9:16', value: '9:16' }],
      section: 'basic',
    },
  ],
  kind: 'video_generation',
  model: 'video-model',
  provider: 'test',
} satisfies TaskModelDescriptor

describe('generation profile defaults domain', () => {
  test('Seedance 2.5 automatic task duration becomes a valid fixed storyboard default', () => {
    const model: TaskModelDescriptor = { ...videoModel, model: VOLCENGINE_SEEDANCE_2_5_MODEL, provider: 'volcengine', defaults: VolcengineSeedance25ParamsSchema.parse({}),
      fields: [...videoModel.fields.filter((field) => field.key !== 'durationSeconds'), { key: 'durationSeconds', label: 'Duration', section: 'basic', kind: 'select', defaultValue: -1, options: VOLCENGINE_SEEDANCE_2_5_DURATIONS.map((value) => ({ label: String(value), value: String(value) })) }],
    }
    const previous = getDefaultGenerationProfile().videoDefaults
    const defaults = createVideoDefaultsForModel(model, previous)
    expect(defaults.defaultDurationSeconds).toBe(5)
    expect(defaults.params.durationSeconds).toBe(5)
    expect(defaults.params.ratio).toBe('adaptive')
    expect(VideoGenerationDefaultsSchema.safeParse(defaults).success).toBe(true)
    expect(VolcengineSeedance25ParamsSchema.safeParse(defaults.params).success).toBe(true)
    expect(createVideoDefaultsForModel(model, { ...previous, defaultDurationSeconds: 60 }).defaultDurationSeconds).toBe(4)
  })

  test('a frame choice reaches the params and the mirrors the chains read', () => {
    const imageDefaults = { ...getDefaultGenerationProfile().imageDefaults, aspectRatio: '1:1' }
    const picked = applyImageFramePatch(
      imageDefaults,
      VOLCENGINE_SEEDREAM_5_PRO_FRAME,
      frameSelectionPatch(VOLCENGINE_SEEDREAM_5_PRO_FRAME, { ratio: '16:9', resolution: '2K' }),
    )
    expect(picked.size).toBe('2816x1584')
    expect(picked.params.size).toBe('2816x1584')
    expect(picked.resolution).toBeUndefined()
    // A folded model has no ratio parameter, so a stale mirror would be a lie.
    expect(picked.aspectRatio).toBeUndefined()

    const video = applyVideoFramePatch(
      getDefaultGenerationProfile().videoDefaults,
      VOLCENGINE_VIDEO_FRAME,
      frameSelectionPatch(VOLCENGINE_VIDEO_FRAME, { ratio: '9:16', resolution: '1080p' }),
    )
    expect(video.aspectRatio).toBe('9:16')
    expect(video.resolution).toBe('1080p')
    expect(video.params.ratio).toBe('9:16')
    expect(video.params.resolution).toBe('1080p')
  })

  test('shows the picker what the profile stores, mirrors first', () => {
    const imageDefaults = { ...getDefaultGenerationProfile().imageDefaults, size: '2368x1776' }
    expect(imageFrameParams(imageDefaults, undefined, VOLCENGINE_SEEDREAM_5_PRO_FRAME).size).toBe('2368x1776')

    const videoDefaults = { ...getDefaultGenerationProfile().videoDefaults, aspectRatio: '4:3', resolution: '480p' }
    const videoParams = videoFrameParams(videoDefaults, undefined, VOLCENGINE_VIDEO_FRAME)
    expect(videoParams.ratio).toBe('4:3')
    expect(videoParams.resolution).toBe('480p')
  })

  test('Seedream 5.5 resolution choices save the matching dimensions in model preferences', () => {
    const model: TaskModelDescriptor = {
      available: true,
      billingMode: 'platform_credit',
      capabilities: {},
      defaults: { size: '2K', count: 1, layerDecomposition: false, maxImages: 30, textRecognition: false, background: 'auto', outputFormat: 'png', watermark: false, optimizePromptMode: 'standard' },
      displayName: 'Seedream 5.5',
      fields: [{ key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K', options: VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS }],
      frame: VOLCENGINE_SEEDREAM_5_5_FRAME,
      kind: 'image_generation',
      model: VOLCENGINE_SEEDREAM_5_5_MODEL,
      provider: 'volcengine',
    }
    const defaults = createImageDefaultsForModel(model, getDefaultGenerationProfile().imageDefaults)
    const picked = applyImageFramePatch(defaults, VOLCENGINE_SEEDREAM_5_5_FRAME,
      frameSelectionPatch(VOLCENGINE_SEEDREAM_5_5_FRAME, { resolution: '1.5K', ratio: '3:2' }))

    expect(defaults.size).toBe('2K')
    expect(picked.size).toBe('1872x1248')
    expect(picked.params.size).toBe('1872x1248')
  })

  test('creates image defaults from model fields and mirrors parameter keys', () => {
    const defaults = createImageDefaultsForModel(imageModel, getDefaultGenerationProfile().imageDefaults)

    expect(modelValue(imageModel)).toBe('test::image-model')
    expect(imageResolutionKeys(imageModel)).toEqual(['imageSize'])
    expect(defaults).toEqual({
      aspectRatio: '4:3',
      model: 'image-model',
      params: {
        aspectRatio: '4:3',
        count: 1,
        imageSize: '2K',
      },
      providerName: 'test',
      size: '2K',
    })
  })

  test('creates video defaults from string field defaults and ratio parameters', () => {
    const defaults = createVideoDefaultsForModel(videoModel, getDefaultGenerationProfile().videoDefaults)

    expect(videoAspectParamKeys(videoModel)).toEqual(['ratio'])
    expect(defaults).toEqual({
      aspectRatio: '9:16',
      characterImageFallback: false,
      defaultDurationSeconds: 7,
      model: 'video-model',
      params: {
        durationSeconds: 7,
        ratio: '9:16',
        resolution: '1080p',
      },
      providerName: 'test',
      resolution: '1080p',
    })
  })
})

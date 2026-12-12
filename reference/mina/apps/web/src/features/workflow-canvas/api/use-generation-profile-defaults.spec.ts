import { describe, expect, test } from 'bun:test'
import { getDefaultGenerationProfile } from '@mina/contracts/modules/agent/generation-profile'

import { baseMessages } from '../../../lib/i18n-messages'
import { resolveManualMediaTaskDefaults } from './use-generation-profile-defaults'
import '../forms/registry'

describe('resolveManualMediaTaskDefaults', () => {
  test('manual media node creation inherits the latest same-kind task before the profile default', () => {
    const profile = getDefaultGenerationProfile()
    const firstEditedTask = {
      kind: 'image_generation' as const,
      model: 'gemini-3.1-flash-image-preview',
      params: { aspectRatio: '4:3', count: 2, imageSize: '2K' },
      prompt: 'A inherited from node A',
      provider: 'google',
    }
    const secondEditedTask = {
      ...firstEditedTask,
      params: { aspectRatio: '16:9', count: 4, imageSize: '2K' },
      prompt: 'B edited after inheriting A',
    }

    const bDefaults = resolveManualMediaTaskDefaults({
      availableModelKeys: new Set([
        'image_generation:google:gemini-3.1-flash-image-preview',
        'image_generation:volcengine:doubao-seedream-5-0-pro-260628',
      ]),
      lastMediaTask: firstEditedTask,
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'image_generation',
      profile,
    })

    expect(bDefaults).toEqual(firstEditedTask)

    const cDefaults = resolveManualMediaTaskDefaults({
      availableModelKeys: new Set([
        'image_generation:google:gemini-3.1-flash-image-preview',
        'image_generation:volcengine:doubao-seedream-5-0-pro-260628',
      ]),
      lastMediaTask: secondEditedTask,
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'image_generation',
      profile,
    })

    expect(cDefaults).toEqual(secondEditedTask)
    expect(cDefaults.params).toEqual({ aspectRatio: '16:9', count: 4, imageSize: '2K' })
    expect(cDefaults.prompt).toBe('B edited after inheriting A')
  })

  test('manual media node creation ignores an unavailable inherited model and falls back to the profile', () => {
    const profile = getDefaultGenerationProfile()
    const unavailableLastTask = {
      kind: 'image_generation' as const,
      model: 'gemini-3.1-flash-image-preview',
      params: { aspectRatio: '4:3', count: 2, imageSize: '2K' },
      prompt: 'Unavailable inherited task',
      provider: 'google',
    }

    const defaults = resolveManualMediaTaskDefaults({
      availableModelKeys: new Set(['image_generation:volcengine:doubao-seedream-5-0-pro-260628']),
      lastMediaTask: unavailableLastTask,
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'image_generation',
      profile,
    })

    expect(defaults.provider).toBe(profile.imageDefaults.providerName)
    expect(defaults.model).toBe(profile.imageDefaults.model)
    expect(defaults.params).toEqual(profile.imageDefaults.params)
  })

  test('manual video node creation uses the profile audio preference and preserves node overrides', () => {
    const profile = getDefaultGenerationProfile()
    const availableModelKeys = new Set([
      'video_generation:volcengine:doubao-seedance-2-0-260128',
    ])

    const defaults = resolveManualMediaTaskDefaults({
      availableModelKeys,
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'video_generation',
      profile,
    })
    expect(defaults.params.generateAudio).toBe(true)

    const optedOut = resolveManualMediaTaskDefaults({
      availableModelKeys,
      lastMediaTask: {
        ...defaults,
        params: {
          ...defaults.params,
          generateAudio: false,
        },
      },
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'video_generation',
      profile,
    })
    expect(optedOut.params.generateAudio).toBe(false)

    const unsupported = resolveManualMediaTaskDefaults({
      availableModelKeys: new Set([
        'video_generation:google:veo-3.1-generate-preview',
      ]),
      mediaSlots: {},
      messages: baseMessages,
      nodeType: 'video_generation',
      profile: {
        ...profile,
        videoDefaults: {
          ...profile.videoDefaults,
          model: 'veo-3.1-generate-preview',
          params: {
            aspectRatio: '16:9',
            durationSeconds: 8,
            personGeneration: 'allow_all',
            resolution: '720p',
          },
          providerName: 'google',
        },
      },
    })
    expect(Object.hasOwn(unsupported.params, 'generateAudio')).toBe(false)
  })
})

import { describe, expect, test } from 'bun:test'

import { baseMessages } from '../../../lib/i18n-messages'
import { defaultFormValueForKind, formValueWithCompatibleModel } from './model-compatibility'
import './registry'

describe('model availability aware compatibility', () => {
  test('uses the first priced image model instead of the fixed registry default', () => {
    const value = defaultFormValueForKind(
      'image_generation',
      {},
      baseMessages,
      new Set(['image_generation:volcengine:doubao-seedream-5-0-pro-260628']),
    )

    expect(value.provider).toBe('volcengine')
    expect(value.model).toBe('doubao-seedream-5-0-pro-260628')
  })

  test('switches an unavailable selected model to an available compatible model', () => {
    const value = formValueWithCompatibleModel(
      {
        kind: 'video_generation',
        model: 'veo-3.1-generate-preview',
        params: { aspectRatio: '16:9', durationSeconds: 8, resolution: '720p' },
        prompt: 'Move camera',
        provider: 'google',
      },
      {},
      baseMessages,
      new Set(['video_generation:volcengine:doubao-seedance-2-0-260128']),
    )

    expect(value.provider).toBe('volcengine')
    expect(value.model).toBe('doubao-seedance-2-0-260128')
    expect(value.prompt).toBe('Move camera')
  })
})

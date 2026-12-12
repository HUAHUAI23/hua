import { describe, expect, test } from 'bun:test'

import { baseMessages } from '../../../lib/i18n-messages'
import { createNodeTaskValidators } from './validation'
import './registry'

describe('createNodeTaskValidators', () => {
  test('rejects a retired Seedream model', () => {
    const validators = createNodeTaskValidators(baseMessages)
    const result = validators.onChange({
      value: {
        kind: 'image_generation',
        model: 'doubao-seedream-5-0-260128',
        params: {
          count: 4,
          maxImages: 4,
          sequentialImageGeneration: 'auto',
          size: '2048x2048',
        },
        prompt: 'image',
        provider: 'volcengine',
      },
    })

    expect(result?.fields.model).toBeDefined()
  })
})

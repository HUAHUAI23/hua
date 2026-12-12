import { describe, expect, test } from 'bun:test'
import { FREE_CHAT_LIMITS } from '@mina/contracts/modules/free-chat'

import { freeName } from './outputs.service'

describe('freeName', () => {
  test('keeps a free name and numbers a taken one, ignoring case', () => {
    expect(freeName('Logline', ['Outline'])).toBe('Logline')
    expect(freeName('Logline', ['logline', 'Logline (2)'])).toBe('Logline (3)')
  })

  test('stays within the name limit', () => {
    const long = 'x'.repeat(FREE_CHAT_LIMITS.outputNameChars)
    const name = freeName(long, [long])
    expect(name.length).toBeLessThanOrEqual(FREE_CHAT_LIMITS.outputNameChars)
    expect(name.endsWith(' (2)')).toBe(true)
  })
})

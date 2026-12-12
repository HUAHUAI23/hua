import { describe, expect, test } from 'bun:test'

import { resolveName } from './names'

describe('resolveName', () => {
  const names = ['product_ad', 'narrative_short', 'replicate_reference']

  test('an exact name, or one with stray brackets, quotes or case, reaches its name', () => {
    expect(resolveName('replicate_reference', names)).toBe('replicate_reference')
    expect(resolveName('replicate_reference}}', names)).toBe('replicate_reference')
    expect(resolveName('"Replicate_Reference".', names)).toBe('replicate_reference')
    expect(resolveName('{{replicate_reference}}', names)).toBe('replicate_reference')
  })

  test('anything else is not guessed at', () => {
    expect(resolveName('replicate', names)).toBeUndefined()
    expect(resolveName('replicate_referenc', names)).toBeUndefined()
    expect(resolveName('}}', names)).toBeUndefined()
    expect(resolveName('Ab', ['ab', 'AB'])).toBeUndefined()
  })
})

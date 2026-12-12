import { describe, expect, test } from 'bun:test'

import { referenceBudgetText } from './reference-budget'

describe('referenceBudgetText', () => {
  const budget = { maxAudios: 3, maxImages: 11, maxVideos: 3 }

  test('states the binding limits the compiler will enforce', () => {
    const text = referenceBudgetText(budget, 'zh-Hans')

    expect(text).toContain('11')
    expect(text).toContain('3')
  })

  test('says truncation is positional, so the model allocates deliberately', () => {
    expect(referenceBudgetText(budget, 'en')).toContain('in the order they appear')
    expect(referenceBudgetText(budget, 'zh-Hans')).toContain('先后')
  })

  test('renders a zero-capacity model without pretending it has slots', () => {
    const text = referenceBudgetText({ maxAudios: 0, maxImages: 2, maxVideos: 0 }, 'en')

    expect(text).toContain('at most 2 image references')
    expect(text).toContain('0 audio references')
  })
})

import { describe, expect, test } from 'bun:test'

import { searchTokenList, searchTokens } from './search-tokens'

describe('search tokens', () => {
  test('keeps alphabetic words whole and splits ideographic runs into characters and bigrams', () => {
    expect(searchTokenList('配置 API key')).toEqual(['配', '配置', '置', 'api', 'key'])
  })

  test('the set form is distinct and sorted, the same as the knowledge index has always stored', () => {
    expect(searchTokens('画布 画布 Canvas')).toEqual(['canvas', '布', '画', '画布'])
  })
})

import { describe, expect, test } from 'bun:test'

import { extractReferences } from '../src/modules/agent/reference.schemas'

describe('reading refs', () => {
  test('a key written with its type prefix twice is read as the key it names', () => {
    const text = '田晓霞 @char_char_1 站在 @scene_scene_1，状态 @var_var_char-1-base。'
    const references = extractReferences(text)
    expect(references.map(reference => [reference.refKey, reference.kind, reference.written])).toEqual([
      ['char_1', 'character', '@char_char_1'], ['scene_1', 'scene', '@scene_scene_1'], ['var_char-1-base', 'variant', '@var_var_char-1-base'],
    ])
    // The range covers the whole spelling, so rendering replaces all of it.
    expect(references.map(reference => text.slice(reference.start, reference.end))).toEqual(['@char_char_1', '@scene_scene_1', '@var_var_char-1-base'])
  })

  test('ordinary refs are unchanged', () => {
    expect(extractReferences('@char_1 @var_char-1-base @img_ab12').map(reference => [reference.token, reference.refKey, reference.written])).toEqual([
      ['@char_1', 'char_1', undefined], ['@var_char-1-base', 'var_char-1-base', undefined], ['@img_ab12', 'img_ab12', undefined],
    ])
  })
})

import { describe, expect, it } from 'vitest'
import { extractReferences, ReferenceKeySchema, ReferenceTokenSchema } from '../src/index.ts'

describe('stable references', () => {
  it.each([
    ['img_a1b2', 'image'], ['voice_c3d4', 'voice'], ['upload_1', 'upload'],
    ['char_lihua', 'character'], ['scene_livingroom', 'scene'], ['prop_beanbag', 'prop'],
    ['var_char-1-base', 'variant'],
  ])('reads %s in the manifest and in prose', (refKey, kind) => {
    const token = `@${refKey}`
    expect(ReferenceKeySchema.parse(refKey)).toBe(refKey)
    expect(ReferenceTokenSchema.parse(token)).toBe(token)
    expect(extractReferences(`🎬${token}出场`)).toEqual([{ token, refKey, kind, start: 2, end: 2 + token.length }])
  })

  it('keeps every occurrence and the whole range of a doubled prefix', () => {
    const text = '田晓霞 @char_char_1 站在 @scene_scene_1，状态 @var_var_char-1-base。@char_1'
    const references = extractReferences(text)
    expect(references.map(ref => [ref.token, ref.kind, ref.written])).toEqual([
      ['@char_1', 'character', '@char_char_1'],
      ['@scene_1', 'scene', '@scene_scene_1'],
      ['@var_char-1-base', 'variant', '@var_var_char-1-base'],
      ['@char_1', 'character', undefined],
    ])
    for (const ref of references) expect(text.slice(ref.start, ref.end)).toBe(ref.written ?? ref.token)
    expect(ReferenceTokenSchema.safeParse('@char_char_1').success).toBe(false)
    expect(ReferenceKeySchema.safeParse('@char_1').success).toBe(false)
  })

  it.each([
    '图片2', '@image_1', '@img_', '@img_A1', 'img_a1b2', '@asset_lihua', '@@char_1',
    '@char_aB', '@char_char_1_extra', '@char_scene_1', '@char_lin_bad', '@var_a--b', '@img_1-',
  ])('does not bind a substring of %s', token => {
    expect(ReferenceTokenSchema.safeParse(token).success).toBe(false)
    expect(extractReferences(token)).toEqual([])
  })
})

import { describe, expect, test } from 'bun:test'

import { normalizeStoryboardText, parseStoryboardProtocol, stripInvisibleMarks } from '../src/modules/series/storyboard-protocol'

describe('invisible marks in a storyboard', () => {
  // What a relay actually returned (2026-11-19): a space and a zero-width space before the first header.
  const reply = ' ​#shot 1 [sh_fat1]\nduration: 4s\n---\n办公桌前。\n\n#shot 2 [sh_rel2]\nduration: 5s\n---\n​地铁站。'

  test('do not hide the first shot header', () => {
    const parsed = parseStoryboardProtocol(normalizeStoryboardText(reply))
    expect(parsed.errors).toEqual([])
    expect(parsed.value.map(shot => shot.shotId)).toEqual(['sh_fat1', 'sh_rel2'])
    expect(parsed.value[1]?.body).toBe('地铁站。')
  })

  test('are read even without normalising first', () => {
    expect(parseStoryboardProtocol(reply).value).toHaveLength(2)
  })

  test('a joiner inside a line (an emoji sequence) is kept', () => {
    expect(stripInvisibleMarks('‍家庭👨‍👩‍👧﻿')).toBe('家庭👨‍👩‍👧')
  })
})

import { describe, expect, test } from 'bun:test'
import type { ChatMessagePart } from '@mina/contracts/modules/chat'

import { DERIVED_THREAD_TITLE_MAX_CHARS, deriveThreadTitle } from './chat-thread-title'

describe('deriveThreadTitle', () => {
  test('uses the trimmed first text part', () => {
    expect(deriveThreadTitle([{ type: 'text', text: '  hello world  ' }])).toBe('hello world')
  })

  test('keeps at most the configured number of code points', () => {
    const text = '一二三四五六七八九十一二三四五六七八九十一二三四五'
    const title = deriveThreadTitle([{ type: 'text', text }])
    expect(Array.from(title ?? '')).toHaveLength(DERIVED_THREAD_TITLE_MAX_CHARS)
    expect(title).toBe('一二三四五六七八九十一二三四五六七八九十')
  })

  test('does not split multi-byte glyphs at the boundary', () => {
    const text = `${'😀'.repeat(DERIVED_THREAD_TITLE_MAX_CHARS)}tail`
    const title = deriveThreadTitle([{ type: 'text', text }])
    expect(title).toBe('😀'.repeat(DERIVED_THREAD_TITLE_MAX_CHARS))
  })

  test('falls back to the first text part when earlier parts carry no text', () => {
    const parts: ChatMessagePart[] = [
      { type: 'image', mediaObjectId: 'media_1' },
      { type: 'text', text: 'caption' },
    ]
    expect(deriveThreadTitle(parts)).toBe('caption')
  })

  test('returns undefined when the message has no usable text', () => {
    expect(deriveThreadTitle([{ type: 'image', mediaObjectId: 'media_1' }])).toBeUndefined()
    expect(deriveThreadTitle([{ type: 'text', text: '   ' }])).toBeUndefined()
  })
})

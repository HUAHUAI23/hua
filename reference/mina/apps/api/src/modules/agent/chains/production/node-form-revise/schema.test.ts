import { describe, expect, test } from 'bun:test'

import { parseNodeFormResponse, streamedReplyText } from './schema'

describe('node form framed protocol', () => {
  test('parses clean reply and proposal frames', () => {
    const parsed = parseNodeFormResponse(
      '<reply>我会加强镜头动作。</reply><proposal>{"summary":"加强动作","changes":[{"id":"p1","field":"prompt","after":"tracking shot","reason":"更可执行"}]}</proposal>',
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.proposal?.changes[0]?.field).toBe('prompt')
  })

  test('streams only reply text and withholds partial closing tags', () => {
    expect(streamedReplyText('<rep')).toBe('')
    expect(streamedReplyText('<reply>Hello</rep')).toBe('Hello')
    expect(streamedReplyText('<reply>Hello</reply><proposal>{')).toBe('Hello')
  })

  test('rejects unframed or invalid proposal output', () => {
    expect(parseNodeFormResponse('plain text').ok).toBe(false)
    expect(parseNodeFormResponse('<reply>ok</reply><proposal>{bad}</proposal>').ok).toBe(false)
  })

  test('accepts a fenced proposal while retaining proposal validation', () => {
    expect(parseNodeFormResponse('<reply>继续讨论。</reply><proposal>```json\nnull\n```</proposal>')).toEqual({
      ok: true, value: { reply: '继续讨论。', proposal: null },
    })
    expect(parseNodeFormResponse('<reply>讨论。</reply><proposal>```json\n{"changes":[]}\n```</proposal>').ok).toBe(false)
  })
})

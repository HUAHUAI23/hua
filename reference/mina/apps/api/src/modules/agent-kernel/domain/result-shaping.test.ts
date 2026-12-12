import { describe, expect, test } from 'bun:test'

import { cutAtBoundary, estimateTokens, projectData, readableText, resultText, shapeResult, RESULT_SUMMARY_CHARS } from './tokens'
import { renderTranscript, type SessionItem } from './transcript'

describe('shaping a result for the working log', () => {
  test('text is cut at a paragraph or sentence, never mid-word', () => {
    expect(cutAtBoundary('First sentence. Second sentence that is long.', 30)).toBe('First sentence. Second')
    expect(cutAtBoundary('First sentence. Second sentence.', 20)).toBe('First sentence.')
    expect(cutAtBoundary('第一段内容很长很长。\n\n第二段很长很长很长。', 16)).toBe('第一段内容很长很长。')
    expect(cutAtBoundary('short', 30)).toBe('short')
  })

  test('data keeps its structure: every list item gets a share, long texts end at a sentence', () => {
    const data = { materials: Array.from({ length: 6 }, (_, index) => ({ id: `m${index}`, notes: '画面事实。'.repeat(400) })) }
    const { value, cut } = projectData(data, 3_000)
    expect(cut).toBe(true)
    expect(JSON.stringify(value).length).toBeLessThanOrEqual(3_200)
    const materials = (value as typeof data).materials
    expect(materials.map(item => item.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5'])
    expect(materials[5]!.notes).toMatch(/画面事实。…\[\d+ more characters\]$/)
  })

  test('a result within bounds is kept as it is; a longer one keeps the whole beside it', () => {
    expect(shapeResult('ok', { a: 1 })).toEqual({ summary: 'ok', data: { a: 1 } })
    const long = '审核结论。'.repeat(5_000)
    const shaped = shapeResult(long)
    expect(shaped.summary.length).toBeLessThan(RESULT_SUMMARY_CHARS + 40)
    expect(shaped.full?.summary).toBe(long)
    expect(shaped.characters).toBe(long.length)
  })

  test('the whole result reads as text, with its own line breaks', () => {
    expect(readableText({ text: 'line one\nline two', count: 2 })).toBe('\ntext: \n    line one\n    line two\ncount: 2')
    expect(resultText({ summary: 'Read.', data: { items: ['a', 'b'] } })).toBe('Read.\n\nitems: \n  - a\n  - b')
  })
})

describe('one result never fills the window', () => {
  const item = (seq: number, kind: SessionItem['kind'], payload: Record<string, unknown>): SessionItem => ({ seq, kind, payload, tokenEstimate: estimateTokens(payload), runId: 'r' } as SessionItem)

  test('a long tool result and a long job notice take at most their share and say how to read the rest', () => {
    const big = '镜头观察的事实。'.repeat(3_000)
    const items = [
      item(1, 'user', { text: 'make it' }),
      item(2, 'assistant', { text: '', calls: [{ id: 'c1', name: 'read_ref', args: {} }] }),
      item(3, 'tool_result', { callId: 'c1', name: 'read_ref', status: 'ok', summary: 'Reference.', data: { text: big }, full: { callId: 'c1', characters: 40_000 } }),
      item(4, 'notice', { text: `Background work finished: watch (job_1) — succeeded. ${big}`, callId: 'c2' }),
    ]
    const { entries } = renderTranscript(items, { budget: 20_000 })
    const tool = entries.find(entry => entry.role === 'tool')!
    expect(estimateTokens(tool)).toBeLessThanOrEqual(5_000 + 200)
    expect(JSON.stringify(tool)).toContain('read_result callId=c1')
    const notice = entries.find(entry => entry.role === 'context' && entry.text.includes('job_1'))!
    expect(estimateTokens(notice)).toBeLessThanOrEqual(5_000 + 50)
    expect(JSON.stringify(notice)).toContain('read_result callId=c2')
    // The same items render the same way every time, whatever the state beside them takes: the cached prefix holds.
    expect(JSON.stringify(renderTranscript(items, { budget: 20_000 }).entries)).toBe(JSON.stringify(entries))
    expect(JSON.stringify(renderTranscript(items, { budget: 20_000, reserveTokens: 3_000 }).entries.find(entry => entry.role === 'tool'))).toBe(JSON.stringify(tool))
  })
})

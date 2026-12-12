import { expect, test } from 'bun:test'
import { segmentKnowledgeSource, extractionWindows } from './segment-source'
import { validateSourceSpan } from './source-spans'
import { planKnowledgeExtraction } from './extraction-plan'

test('Markdown evidence retains Unicode offsets, headings, table groups and exceptions', () => {
  const text = '# 动作🙂\n\n保持朝向。\n例外：最后一拍可转身。\n\n## 表现\n\n| 条件 | 表现 |\n| --- | --- |\n| 迟疑 | 目光下移 |\n\n```sh\nrm -rf /not-a-command\n```'
  const spans = segmentKnowledgeSource(text)
  expect(spans.find(span => span.quote.startsWith('保持'))?.quote).toBe('保持朝向。\n例外：最后一拍可转身。')
  expect(spans.find(span => span.quote.startsWith('| 条件'))?.headingPath).toEqual(['动作🙂', '表现'])
  expect(spans.filter(span => span.quote.includes('|'))).toHaveLength(1)
  for (const span of spans) expect(validateSourceSpan(text, { ...span, id: `span-${span.ordinal}`, documentVersionId: 'document-v1' })).toBe(true)
  expect(spans.at(-1)?.quote).toContain('rm -rf /not-a-command')
})
test('long paragraphs split at bounded sentence boundaries and overlap remains context only', () => {
  const text = Array.from({ length: 50 }, (_, i) => `第${i}条🙂保持空间方向。`).join('')
  const spans = segmentKnowledgeSource(text, 100).map(span => ({ ...span, id: `span-${span.ordinal}` }))
  expect(spans.length).toBeGreaterThan(1)
  expect(spans.every(span => Array.from(span.quote).length <= 100)).toBe(true)
  expect(spans.map(span => span.quote).join('')).toBe(text)
  const windows = extractionWindows(spans, 180)
  expect(windows.flatMap(window => window.owned.map(span => span.id))).toEqual(spans.map(span => span.id))
  expect(windows[0]?.after?.id).toBe(windows[1]?.owned[0]?.id)
  expect(windows[1]?.before?.id).toBe(windows[0]?.owned.at(-1)?.id)
})

test('an unbroken Unicode paragraph stays intact and a too-small model budget rejects it before extraction', () => {
  const text = '🙂'.repeat(4105), spans = segmentKnowledgeSource(text)
  expect(spans).toHaveLength(1); expect(spans[0]).toMatchObject({ charStart: 0, charEnd: 4105, quote: text })
  expect(validateSourceSpan(text, { ...spans[0]!, id: 'large', documentVersionId: 'document' })).toBe(true)
  expect(() => planKnowledgeExtraction({ title: 'Unbroken evidence', language: 'en', declaredMissingSections: [] }, spans.map((span, i) => ({ ...span, id: `span-${i}` })), 16000)).toThrow('exceed the model input limit')
  const legacy = segmentKnowledgeSource(text, 4000, 'knowledge-segments-v1')
  expect(legacy.map(span => [span.charStart, span.charEnd])).toEqual([[0, 4000], [4000, 4105]])
  expect(legacy.map(span => span.quote).join('')).toBe(text)
})

test('sentence splitting preserves decimal exceptions, closing quotes and soft line wraps', () => {
  const text = `${'A'.repeat(95)} 0.4 seconds before speaking. ${'B'.repeat(150)}! “${'例'.repeat(120)}。”`
  const spans = segmentKnowledgeSource(text, 100)
  expect(spans.map(span => span.quote).join('')).toBe(text)
  expect(spans[0]!.quote).toBe(`${'A'.repeat(95)} 0.4 seconds before speaking.`)
  expect(spans.at(-1)!.quote).toBe(` “${'例'.repeat(120)}。”`)
  expect(spans.every(span => /[.!?。”]$/.test(span.quote))).toBe(true)
  const wrapped = `${'x'.repeat(80)}\n0.4 seconds is the only exception; ${'x'.repeat(150)}`
  expect(segmentKnowledgeSource(wrapped, 100).map(span => span.quote)).toEqual([wrapped])
  const abbreviation = `${'A'.repeat(92)} e.g. the small exception is essential. ${'B'.repeat(120)}.`
  expect(segmentKnowledgeSource(abbreviation, 100)[0]!.quote).toContain('e.g. the small exception is essential.')
})

test('oversized Markdown table groups and fenced examples remain complete evidence blocks', () => {
  const table = '| Condition | Action |\n| --- | --- |\n' + Array.from({ length: 20 }, (_, i) => `| Case ${i}. | Preserve the exception. |`).join('\n')
  const code = '```txt\n' + Array.from({ length: 20 }, (_, i) => `Example ${i}. Do not execute.\n`).join('') + '\n```'
  const text = '# Evidence\n\n' + table + '\n\n' + code
  const spans = segmentKnowledgeSource(text, 100)
  expect(spans.map(span => span.quote)).toEqual(['# Evidence', table, code])
  for (const span of spans) expect(validateSourceSpan(text, { ...span, id: `span-${span.ordinal}`, documentVersionId: 'document' })).toBe(true)
})

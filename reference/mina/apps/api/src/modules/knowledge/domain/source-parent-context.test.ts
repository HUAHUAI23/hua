import { expect, test } from 'bun:test'
import { segmentKnowledgeSource } from './segment-source'
import { sourceParentContexts } from './source-parent-context'
import { extractionPrompt, extractionPromptHash, extractionInputBound, planKnowledgeExtraction } from './extraction-plan'

test('split Unicode passages retain exact parent excerpts and never cross paragraph boundaries', () => {
  const text = '# 表演\n\n' + '🙂保持完整句子。'.repeat(300) + '但在最后 0.4 秒允许说话。\n\n独立规则。'
  const spans = segmentKnowledgeSource(text, 500).map((span, i) => ({ ...span, id: `span-${i}` })), parents = sourceParentContexts(text, spans)
  expect(parents.size).toBeGreaterThan(2)
  expect(parents.has(spans.at(-1)!.id)).toBe(false)
  const parent = parents.get(spans[1]!.id)!
  expect(parent.partial).toBe(true)
  expect(parent.excerpts.at(-1)!.text).toContain('最后 0.4 秒允许说话')
  for (const excerpt of parent.excerpts) expect(Array.from(text).slice(excerpt.charStart, excerpt.charEnd).join('')).toBe(excerpt.text)
  const input = spans.map(({ id, quote, headingPath }) => ({ id, quote, headingPath, ...(parents.has(id) ? { parentContext: parents.get(id)! } : {}) })), source = { title: 'Context', language: 'en' as const, declaredMissingSections: [] }
  const windows = planKnowledgeExtraction(source, input, 20000)
  expect(windows.flatMap(window => window.ownedSpanIds)).toEqual(spans.map(span => span.id))
  for (const window of windows) {
    const prompt = extractionPrompt(source, input, window)
    expect(extractionInputBound(prompt)).toBeLessThanOrEqual(20000)
    expect(extractionPromptHash(prompt)).toBe(window.promptHash)
  }
  for (const version of ['knowledge-extractor-v1', 'knowledge-extractor-v2'] as const) {
    const prompt = extractionPrompt(source, input, windows[0]!, { extractorVersion: version })
    expect(prompt).not.toContain('parentContext')
    expect(prompt.includes('CATALOG')).toBe(version === 'knowledge-extractor-v2')
  }
  expect(extractionPromptHash('{"legacy":true}', 'knowledge-extractor-v2')).toBe('41cb3fa59bbfb7f1cbe8bd016411790f2219ed28b8bd40f183bf12f4ad5ba4a3')
})

import { expect, test } from 'bun:test'
import { extractionInputBound, extractionPrompt, extractionPromptHash, planKnowledgeExtraction, extractionSystem, KNOWLEDGE_EXTRACTION_SYSTEM_V1 } from './extraction-plan'
import { KnowledgeExtractionInputSchema } from '../repositories/knowledge-extraction.repository'

const source = { title: 'Partial handbook', language: 'en' as const, declaredMissingSections: ['Chapter 3 was not supplied'] }
test('extraction windows own every span once, retain neighbor exceptions and respect the input budget', () => {
  const spans = Array.from({ length: 12 }, (_, i) => ({ id: `span-${i}`, quote: `${i % 2 ? 'Exception: ' : 'Rule: '}${'A visible action. '.repeat(120)}`, headingPath: ['Performance'] }))
  const windows = planKnowledgeExtraction(source, spans, 16000)
  expect(windows.length).toBeGreaterThan(1)
  expect(windows.flatMap(window => window.ownedSpanIds)).toEqual(spans.map(span => span.id))
  for (const window of windows) {
    expect(window.ownedSpanIds.some(id => window.contextSpanIds.includes(id))).toBe(false)
    const first = spans.findIndex(span => span.id === window.ownedSpanIds[0]), last = spans.findIndex(span => span.id === window.ownedSpanIds.at(-1))
    if (first > 0) expect(window.contextSpanIds).toContain(spans[first - 1]!.id)
    if (last + 1 < spans.length) expect(window.contextSpanIds).toContain(spans[last + 1]!.id)
    const prompt = extractionPrompt(source, spans, window)
    expect(extractionInputBound(prompt)).toBeLessThanOrEqual(16000)
    expect(extractionPromptHash(prompt)).toBe(window.promptHash)
    expect(JSON.parse(prompt).source.declaredMissingSections).toEqual(source.declaredMissingSections)
  }
})

test('legacy extractor prompts retain their exact hash and omit catalog fields without snapshot defaults', () => {
  const version = 'knowledge-extractor-v1', spans = [{ id: 'one', quote: 'Original text.', headingPath: [] }]
  const windows = planKnowledgeExtraction(source, spans, 16000, { extractorVersion: version })
  const prompt = extractionPrompt(source, spans, windows[0]!, { extractorVersion: version })
  expect(prompt).toBe(JSON.stringify({ source, OWNED: spans, CONTEXT: [] }))
  expect(extractionSystem(version)).toBe(KNOWLEDGE_EXTRACTION_SYSTEM_V1)
  expect(extractionPromptHash('{"legacy":true}', version)).toBe('9100a0f7f87ee8c7ccd86da1aef303f9d62ff7d2d10e8efda18d0e914bce1503')
  const input = { format: 'knowledge-extraction-v1', importId: 'import', documentVersionId: 'document', profileVersionId: 'profile', profileConfigHash: 'a'.repeat(64), textHash: 'b'.repeat(64), actorId: 'actor', extractorVersion: version, source, windows } as const
  expect(KnowledgeExtractionInputSchema.parse(input)).toEqual(input)
  expect(KnowledgeExtractionInputSchema.safeParse({ ...input, catalog: [] }).success).toBe(false)
  expect(KnowledgeExtractionInputSchema.safeParse({ ...input, extractorVersion: 'knowledge-extractor-v2' }).success).toBe(false)
})

test('the complete catalog participates in window planning and prompt hashes without truncation', () => {
  const spans = [{ id: 'one', quote: 'Original text.', headingPath: [] }]
  const catalog = [{ key: `catalog:${'a'.repeat(64)}`, entityId: 'concept', versionId: 'version', version: 1, revision: 1, title: 'Emotion', summary: 'Controlled scope.', aliases: [], stages: ['video_prompt' as const], base: { id: 'base', versionId: 'base-version', key: 'performance', name: 'Performance' } }]
  const window = planKnowledgeExtraction(source, spans, 16000, { catalog })[0]!, prompt = extractionPrompt(source, spans, window, { catalog })
  expect(JSON.parse(prompt).CATALOG).toEqual(catalog)
  expect(extractionInputBound(prompt)).toBeGreaterThan(extractionInputBound(extractionPrompt(source, spans, window)))
  expect(extractionPromptHash(prompt)).toBe(window.promptHash)
  expect(extractionPromptHash(extractionPrompt(source, spans, window, { catalog: [{ ...catalog[0]!, versionId: 'changed' }] }))).not.toBe(window.promptHash)
  expect(() => planKnowledgeExtraction(source, spans, 16000, { catalog: [{ ...catalog[0]!, aliases: Array(50).fill('情'.repeat(160)) }] })).toThrow('exceed the model input limit')
})
test('oversized Unicode evidence is rejected intact and changed source text changes the fixed prompt hash', () => {
  const spans = [{ id: 'large', quote: '🙂'.repeat(10000), headingPath: [] }]
  expect(() => planKnowledgeExtraction(source, spans, 24000)).toThrow('exceed the model input limit')
  expect(spans[0]!.quote).toHaveLength(20000)
  const original = [{ id: 'one', quote: 'A grounded source.', headingPath: [] }], plan = planKnowledgeExtraction(source, original, 24000)
  const changed = extractionPrompt(source, [{ ...original[0]!, quote: 'A different source.' }], plan[0]!)
  expect(extractionPromptHash(changed)).not.toBe(plan[0]!.promptHash)
  expect(() => extractionPrompt(source, [], plan[0]!)).toThrow('passage is missing')
})

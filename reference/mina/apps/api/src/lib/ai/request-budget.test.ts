import { expect, test } from 'bun:test'
import { DEFAULT_MAX_OUTPUT_TOKENS } from '@mina/contracts/schemas/model-call'
import { estimateTokens, modelRequestBudget } from './request-budget'

test('only configured limits are enforced, and never by trimming the input', () => {
  const source = '原文😀'.repeat(300)
  expect(() => modelRequestBudget(source, { maxInputCharacters: 1000, maxOutputTokens: 1000 })).toThrow('AI_CONTEXT_TOO_LARGE')
  expect(source).toBe('原文😀'.repeat(300))
  // Nothing configured: the upstream decides, and the default output limit applies.
  expect(modelRequestBudget('长'.repeat(2_000_000))).toMatchObject({ maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS })
  expect(modelRequestBudget('短请求', { maxOutputTokens: 2000 }, 300)).toMatchObject({ maxOutputTokens: 300 })
  expect(modelRequestBudget('短请求', { maxOutputTokens: 2000 }, 4000)).toMatchObject({ maxOutputTokens: 2000 })
})

test('a configured context window shrinks the output reservation before rejecting the input', () => {
  const { maxOutputTokens, estimatedInputTokens } = modelRequestBudget('剧'.repeat(20_000), { contextWindowTokens: 32_768 })
  expect(maxOutputTokens).toBe(32_768 - estimatedInputTokens)
  expect(() => modelRequestBudget('剧'.repeat(40_000), { contextWindowTokens: 32_768 })).toThrow('AI_CONTEXT_TOO_LARGE')
})

test('the estimate counts CJK per character and Latin text per few characters', () => {
  expect(estimateTokens('分集细纲')).toBe(4)
  expect(estimateTokens('a'.repeat(350))).toBe(100)
})

import { expect, test } from 'bun:test'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import { generateSourceMetadata } from './source-metadata'
import { sourceNormalization } from './source-normalization'
import { FakeAgentLlmCallsRepository } from '../../../../../test/doubles/agent/fake-llm-calls.repository'
import { LlmTraceService } from '../../../services/llm-trace.service'

const input: GenerateAssistantMessageInput = { accountId: 'account', userId: 'user', locale: 'zh-Hans', history: [] }
const fixture = (badFirst = false, failKey?: string) => {
  const pages: Array<Array<{ key: string; text: string }>> = []
  const model = new MockLanguageModelV3({ doStream: async options => {
    const message = options.prompt.findLast(message => message.role === 'user')!
    const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const request = JSON.parse(text.split('\nCorrect only')[0]!)
    pages.push(request.fragments)
    if (failKey && request.fragments[0]?.key === failKey) {
      failKey = undefined
      throw Object.assign(new Error('insufficient_quota'), { statusCode: 429 })
    }
    expect(request).not.toHaveProperty('requiredEpisodeStartLines')
    const response = { storySummary: '门前交谈。', continuityNotes: [], episodes: request.fragments.map((part: { key: string }) => ({
      key: badFirst && pages.length === 1 ? 'invented' : part.key, title: '交谈', synopsis: '人物推门后交谈。',
    })) }
    return { stream: simulateReadableStream({ initialDelayInMs: null, chunkDelayInMs: null, chunks: [
      { type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: '```json\n' + JSON.stringify(response) + '\n```' },
      { type: 'text-end', id: 'text' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } } },
    ] }) }
  } })
  return { pages, deps: { modelFactory: { createModel: () => model, providerName: () => 'test' },
    llmTrace: { record: async () => {} }, timeoutMs: 1000 } as unknown as ChainRuntimeDeps }
}

test('a resumed import reuses validated metadata, including repaired pages, while changed source invalidates only its page', async () => {
  const source = Array.from({ length: 50 }, (_, i) => `第${i + 1}集\n△原文${i}。\n甲：不改。\n`).join('\n')
  const { deps, pages } = fixture(true, '25:1')
  const repository = new FakeAgentLlmCallsRepository()
  deps.llmTrace = new LlmTraceService(repository)
  const runInput: GenerateAssistantMessageInput = { ...input,
    run: { id: 'metadata-run', assistantMessageId: 'metadata-message', attempt: 1 },
    thread: { id: 'metadata-thread', accountId: input.accountId, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } }
  await expect(generateSourceMetadata(deps, runInput, sourceNormalization(source, 1))).rejects.toThrow()
  expect(pages).toHaveLength(3)
  deps.llmTrace = new LlmTraceService(repository)
  const result = await generateSourceMetadata(deps, { ...runInput, run: { ...runInput.run!, id: 'new-queue-run', assistantMessageId: 'new-message', attempt: 1 } }, sourceNormalization(source, 1))
  expect(result.script).toBe(source)
  expect(pages).toHaveLength(5)
  const changed = source.replace('原文0', '改后的原文0')
  await generateSourceMetadata(deps, runInput, sourceNormalization(changed, 1))
  expect(pages).toHaveLength(6)
  await generateSourceMetadata(deps, { ...runInput, accountId: 'other-account', thread: { ...runInput.thread!, id: 'other-thread', accountId: 'other-account' } }, sourceNormalization(source, 1))
  expect(pages).toHaveLength(9)
})

test('fixed imports exceeding one protocol page keep every episode without asking AI for cuts', async () => {
  const source = Array.from({ length: 208 }, (_, index) => `第${index + 1}集\n△原文${index}。\n甲：不改。\n`).join('\n')
  const { deps, pages } = fixture()
  const result = await generateSourceMetadata(deps, input, sourceNormalization(source, 1, { reviewDraft: true }))
  expect(pages.length).toBeGreaterThan(1)
  expect(pages.every(page => page.length <= 24)).toBe(true)
  expect(result.script).toBe(source)
  expect(result.summary.episodes).toHaveLength(208)
  expect(result.summary.episodes.at(-1)).toMatchObject({ episodeNumber: 208 })
  expect(result.summary.changeSummary).toContain('208')
})

test('long individual episodes use bounded metadata fragments without changing delivered text', async () => {
  const source = '第1集\r\n甲：' + '原话😀\r\n'.repeat(10_000)
  const { deps, pages } = fixture()
  const result = await generateSourceMetadata(deps, input, sourceNormalization(source, 1))
  expect(pages.length).toBeGreaterThan(1)
  expect(pages.flat().map(part => part.text).join('')).toBe(source)
  expect(pages.flat().every(part => part.text.length <= 24_000)).toBe(true)
  expect(result.script).toBe(source)
  expect(result.summary.episodes).toHaveLength(1)
})

test('invalid metadata keys are repaired without accepting model changes to episode allocation', async () => {
  const { deps, pages } = fixture(true)
  const source = '第1集\n甲：原话。'
  const result = await generateSourceMetadata(deps, input, sourceNormalization(source, 1))
  expect(pages).toHaveLength(2)
  expect(result.script).toBe(source)
  expect(result.summary.episodes).toHaveLength(1)
})

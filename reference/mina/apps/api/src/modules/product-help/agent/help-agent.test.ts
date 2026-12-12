import { describe, expect, test } from 'bun:test'
import { APICallError, type LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import { buildLexicalIndex } from '../domain/ranking'
import type { HelpContentSnapshot, SnapshotSection } from '../content/snapshot'
import type { HelpRepository } from '../help.repository'
import type { HelpAnswerModel, HelpEmbedding } from '../ports'
import { HelpRetriever } from '../retrieval/retriever'
import { __testing, runHelpTurn } from './help-agent'

const usage = { inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 10, total: 10 }, outputTokens: { reasoning: undefined, text: 5, total: 5 } }
const stop = { raw: 'stop', unified: 'stop' } as const
const textReply = (text: string) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'stream-start' as const, warnings: [] },
  { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
  { type: 'finish' as const, finishReason: stop, usage },
], initialDelayInMs: null, chunkDelayInMs: null }) })
const toolReply = (name: string, input: unknown) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'stream-start' as const, warnings: [] },
  { type: 'tool-call' as const, toolCallId: 'call_1', toolName: name, input: JSON.stringify(input) },
  { type: 'finish' as const, finishReason: { raw: 'tool_calls', unified: 'tool-calls' as const }, usage },
], initialDelayInMs: null, chunkDelayInMs: null }) })

const section = (id: string, body: string, extra: Partial<SnapshotSection> = {}): SnapshotSection => ({
  sectionId: id, articleKey: 'ai-setup', title: '配置 AI', headingPath: ['自有密钥'], body, areas: ['account.ai_credentials'], locale: 'zh-Hans', contentHash: id.padEnd(64, '0'), ...extra,
})
const sections = [section('s1', '在 设置 → AI 连接 里添加你自己的 API 密钥。'), section('s2', '画布上选中节点后，用右侧的画布助手修改提示词。', { articleKey: 'canvas', title: '画布', headingPath: [], areas: ['canvas'] })]
const content: HelpContentSnapshot = {
  releaseId: 'help_release_1',
  settings: { prompts: {}, recommendedModel: undefined, suggestions: {}, version: 1 },
  articles: [{ key: 'ai-setup', locale: 'zh-Hans', title: '配置 AI', summary: '平台 AI 与自有密钥', body: '# 自有密钥\n在 设置 → AI 连接 里添加你自己的 API 密钥。', areas: ['account.ai_credentials'] }],
  sections: new Map(sections.map(entry => [entry.sectionId, entry])),
  lexical: buildLexicalIndex(sections.map(entry => ({ ...entry, id: entry.sectionId }))),
}

// Platform AI off: search is lexical, and says why.
const embedding: HelpEmbedding = {
  platformEnabled: async () => false, models: async () => [], serves: async () => false,
  embed: async () => { throw new Error('must not be called with platform AI off') },
}
const repository = { vectorSettings: async () => undefined } as unknown as HelpRepository
const retriever = new HelpRetriever(repository, embedding)

const answerModel = (model: LanguageModel, options: { native: boolean; readsImages?: boolean }) => {
  const state = { rejected: 0, native: options.native }
  const bound: HelpAnswerModel = {
    credentialSource: 'user', modelId: 'test-model', providerName: 'test', create: () => model,
    toolCalling: () => state.native, learnToolCalling: () => undefined, rejectToolCalling: () => { state.rejected += 1; state.native = false },
    readsImages: options.readsImages ?? true, contextWindowTokens: undefined, maxOutputTokens: undefined,
    admit: (signal, run) => run(signal),
  }
  return { bound, state }
}

const turn = (model: HelpAnswerModel, overrides: Partial<Parameters<typeof runHelpTurn>[0]> = {}) => {
  const said: string[] = []
  return { said, run: () => runHelpTurn({
    content, model, context: { area: 'canvas', locale: 'zh-Hans', errorCode: 'AI_CREDENTIAL_MISSING' }, history: [], text: '怎么添加密钥',
    images: [], imagesAttached: 0, payer: undefined, retriever, signal: new AbortController().signal,
    onText: delta => { said.push(delta) }, onActivity: () => undefined, ...overrides,
  }) }
}

describe('a help turn', () => {
  test('the model may search natively as it sees fit, and cites what it saw', async () => {
    const prompts: unknown[] = []
    const replies = [toolReply('search_help', { query: '画布 提示词' }), textReply('用画布助手 [[source:s2]]')]
    const model = new MockLanguageModelV3({ doStream: async options => { prompts.push(options.prompt); return replies.shift()! } })
    const { bound } = answerModel(model, { native: true })
    const { run, said } = turn(bound)
    const result = await run()
    expect(said.join('')).toBe('用画布助手 [[source:s2]]')
    expect(result.activities).toEqual([{ tool: 'search_help', query: '画布 提示词', mode: 'lexical', sectionIds: expect.arrayContaining(['s2']) }])
    expect(result.seen.has('s2')).toBe(true)
    expect(result.inputTokens).toBe(20)
    // The facts and the prefetched sections are in the person's turn; nothing told the model to search.
    const first = JSON.stringify(prompts[0])
    expect(first).toContain('AI_CREDENTIAL_MISSING')
    expect(first).toContain('keywords only (platform off)')
    expect(first).toContain('在 设置 → AI 连接 里添加你自己的 API 密钥。')
  })

  test('a provider that refuses native tools hands the turn to the text envelope, which is never shown as words', async () => {
    let calls = 0
    const replies = ['先查一下。<tool>{"name":"read_article","input":{"key":"ai-setup"}}</tool>', '整篇在这里 [[source:s1]]']
    const model = new MockLanguageModelV3({ doStream: async () => {
      calls += 1
      if (calls === 1) throw new APICallError({ message: 'tools is not supported', url: 'x', requestBodyValues: {}, statusCode: 400, responseBody: '{"error":{"message":"Unknown parameter: tools"}}' })
      return textReply(replies.shift()!)
    } })
    const { bound, state } = answerModel(model, { native: true })
    const { run, said } = turn(bound)
    const result = await run()
    expect(state.rejected).toBe(1)
    expect(said.join('')).toBe('先查一下。整篇在这里 [[source:s1]]')
    expect(result.activities).toEqual([{ tool: 'read_article', key: 'ai-setup', found: true }])
  })

  test('a model that cannot see images is told it does not have them', async () => {
    const prompts: unknown[] = []
    const model = new MockLanguageModelV3({ doStream: async options => { prompts.push(options.prompt); return textReply('我看不到图片。') } })
    const { bound } = answerModel(model, { native: false, readsImages: false })
    const { run } = turn(bound, { imagesAttached: 1 })
    await run()
    expect(JSON.stringify(prompts[0])).toContain('the current model cannot see images')
  })

  test('the model may answer without searching at all', async () => {
    const model = new MockLanguageModelV3({ doStream: async () => textReply('可以，直接去设置。') })
    const { bound } = answerModel(model, { native: true })
    const result = await turn(bound).run()
    expect(result.activities).toEqual([])
    expect(result.text).toBe('可以，直接去设置。')
  })

  test('publishes progress before retrieval and model generation', async () => {
    const model = new MockLanguageModelV3({ doStream: async () => textReply('可以，直接去设置。') })
    const { bound } = answerModel(model, { native: false })
    const phases: string[] = []
    await turn(bound, { onProgress: phase => { phases.push(phase) } }).run()

    expect(phases).toEqual(['searching', 'generating'])
  })
})

describe('the envelope filter', () => {
  test('text that could start a tool line is held back until it is clear', async () => {
    const out: string[] = []
    const filter = new __testing.EnvelopeFilter(delta => { out.push(delta) })
    for (const piece of ['a <', 'to', 'ol>{"name"', ':"x"}</tool>']) await filter.push(piece)
    await filter.end()
    expect(out.join('')).toBe('a ')
    const plain: string[] = []
    const other = new __testing.EnvelopeFilter(delta => { plain.push(delta) })
    for (const piece of ['x < y', ' and <b>']) await other.push(piece)
    await other.end()
    expect(plain.join('')).toBe('x < y and <b>')
  })
})

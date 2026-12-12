import { expect, test } from 'bun:test'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { getDefaultAgentContextSettings } from '@mina/contracts/modules/agent/context-settings'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import { FakeStyleProfilesRepository } from '../../../../../test/doubles/agent/fake-style-profiles.repository'
import { reviseStyleSelection } from './selection'

const timestamp = '2026-09-14T12:00:00.000Z'
const scope = { type: 'project' as const, id: 'project_1' }
const fence = (text: string) => `\`\`\`json\n${text}\n\`\`\``

async function fixture(outputs: string[], action: 'rewrite' | 'discuss' = 'rewrite', summary = '前文，写实电影感，保留后文。') {
  const repository = new FakeStyleProfilesRepository()
  const initial = await repository.upsertByScope({ accountId: 'account_1', scope, id: 'style_1', summary,
    image: { prompt: '自然光', negativePrompt: '避免过曝' }, video: { prompt: '固定镜头' }, referenceNotes: ['保留说明'], timestamp })
  const calls: unknown[] = [], events: unknown[] = []
  const model = new MockLanguageModelV3({ doStream: async options => {
    const text = outputs[Math.min(calls.length, outputs.length - 1)]!
    calls.push(options)
    return { stream: simulateReadableStream({ chunks: [
      { type: 'stream-start' as const, warnings: [] }, { type: 'text-start' as const, id: 'text_1' },
      { type: 'text-delta' as const, id: 'text_1', delta: text }, { type: 'text-end' as const, id: 'text_1' },
      { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const,
        usage: { inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 1, total: 1 }, outputTokens: { reasoning: undefined, text: 1, total: 1 } } },
    ], chunkDelayInMs: null, initialDelayInMs: null }) }
  } })
  const deps = { timeoutMs: 10_000, styleProfilesRepository: repository, contextSettingsService: { resolve: async () => getDefaultAgentContextSettings('zh-Hans') },
    llmTrace: { record: async () => undefined }, styleProfileEventPublisher: { publishChanged: async (event: unknown) => { events.push(event) } },
    modelFactory: { createModel: () => model, isConfigured: () => true, providerName: () => 'test' },
  } as unknown as ChainRuntimeDeps
  const start = summary.indexOf('写实电影感')
  const input: GenerateAssistantMessageInput = {
    accountId: 'account_1', userId: 'user_1', locale: 'zh-Hans',
    thread: { accountId: 'account_1', id: 'selection_thread', projectId: scope.id, purpose: 'document_selection', status: 'active', createdAt: timestamp, updatedAt: timestamp },
    history: [{ accountId: 'account_1', id: 'user_message', threadId: 'selection_thread', role: 'user', status: 'sent', parts: [{ type: 'text', text: '美漫风格' }], orderIndex: 0, createdAt: timestamp, updatedAt: timestamp }],
    run: { id: 'run_1', assistantMessageId: 'assistant_1', chainKey: 'style.bind',
      runIntent: { mode: 'style_selection', action, field: 'summary', start, end: start + 5, text: '写实电影感', version: 1 } },
  }
  return { repository, initial, calls, events, deps, input,
    run: () => reviseStyleSelection(deps, input, initial, scope),
    latest: () => repository.findByScope({ accountId: 'account_1', scope }),
  }
}

for (const wrapped of [false, true]) test(`style selection accepts ${wrapped ? 'fenced' : 'bare'} JSON without repair and saves only the selected span`, async () => {
  const output = JSON.stringify({ reply: '已改为美漫风格。', replacement: '硬派美漫图像小说质感' })
  const f = await fixture([wrapped ? fence(output) : output])
  const result = await f.run(), saved = await f.latest()
  expect(f.calls).toHaveLength(1)
  expect(saved?.summary).toBe('前文，硬派美漫图像小说质感，保留后文。')
  expect(saved?.image).toEqual(f.initial.image)
  expect(saved?.video).toEqual(f.initial.video)
  expect(saved?.referenceNotes).toEqual(f.initial.referenceNotes)
  expect(result.parts.at(-1)).toMatchObject({ type: 'style_change', fromVersion: 1, toVersion: 2, changed: ['summary'] })
  const revisions = await f.repository.history({ accountId: 'account_1', scope })
  expect(revisions[0]).toMatchObject({ sourceMessageId: 'assistant_1', before: { summary: f.initial.summary }, after: { summary: saved!.summary } })
  expect(f.events).toHaveLength(1)
})

test('fenced discussion is read-only and a replacement is repaired out of discussion output', async () => {
  const f = await fixture([fence(JSON.stringify({ reply: '建议强化墨线。', replacement: '不应写入' })), fence(JSON.stringify({ reply: '建议强化墨线。' }))], 'discuss')
  expect((await f.run()).parts).toEqual([{ type: 'text', text: '建议强化墨线。' }])
  expect(await f.latest()).toEqual(f.initial)
  expect(f.calls).toHaveLength(2)
  expect(f.events).toHaveLength(0)
})

for (const output of ['```json\n{"reply":"未闭合"', '{"reply":"缺少改写内容"}', '{"reply":"越界","replacement":"墨线","imagePrompt":"修改其他字段"}']) {
  test(`invalid selection output preserves the profile: ${output}`, async () => {
    const f = await fixture([output])
    await expect(f.run()).rejects.toMatchObject({ code: 'STYLE_SELECTION_INVALID' })
    expect(f.calls).toHaveLength(3)
    expect(await f.latest()).toEqual(f.initial)
    expect(f.events).toHaveLength(0)
    expect(await f.repository.history({ accountId: 'account_1', scope })).toHaveLength(1)
  })
}

test('repair validates the whole resulting field, including unselected text', async () => {
  const f = await fixture([JSON.stringify({ reply: '超限', replacement: '长'.repeat(100) }), fence(JSON.stringify({ reply: '已调整', replacement: '美漫' }))], 'rewrite', '前'.repeat(1990) + '写实电影感')
  await f.run()
  expect(f.calls).toHaveLength(2)
  expect((await f.latest())?.summary).toBe('前'.repeat(1990) + '美漫')
})

test('stale selection fails before generation and empty replacement cannot erase a required field', async () => {
  const f = await fixture([JSON.stringify({ reply: '删除', replacement: '' })], 'rewrite', '写实电影感')
  await expect(reviseStyleSelection(f.deps, f.input, { ...f.initial, version: 2 }, scope)).rejects.toMatchObject({ code: 'STYLE_SELECTION_STALE' })
  expect(f.calls).toHaveLength(0)
  await expect(f.run()).rejects.toMatchObject({ code: 'STYLE_SELECTION_INVALID' })
  expect(await f.latest()).toEqual(f.initial)
})

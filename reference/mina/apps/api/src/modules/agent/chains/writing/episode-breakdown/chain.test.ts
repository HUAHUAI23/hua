import { describe, expect, test } from 'bun:test'
import type { LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import type { EpisodeBreakdownResult } from '@mina/contracts/modules/series/episode'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { getDefaultAgentContextSettings } from '@mina/contracts/modules/agent/context-settings'

import type { AiChatModelFactory } from '../../../../chat/ai-chat-provider'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { episodeBreakdownChain } from './chain'
import { FakeStyleProfilesRepository } from '../../../../../test/doubles/agent/fake-style-profiles.repository'
import { reviseStyleSelection } from '../../style/bind/selection'
import { episodePlanChain } from '../episode-plan/chain'
import { screenplayWritingChain } from '../screenplay/chain'

const timestamp = '2026-01-01T00:00:00.000Z'

class StaticModelFactory implements AiChatModelFactory {
  constructor(private readonly model: LanguageModel) {}

  createModel(): LanguageModel {
    return this.model
  }

  isConfigured(): boolean {
    return true
  }

  providerName(): string {
    return 'test-provider'
  }
}

const generatedText = (text: string) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 'text_1' },
      { type: 'text-delta' as const, id: 'text_1', delta: text },
      { type: 'text-end' as const, id: 'text_1' },
      {
        type: 'finish' as const,
        finishReason: { raw: 'stop', unified: 'stop' } as const,
        usage: {
          inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 1, total: 1 },
          outputTokens: { reasoning: undefined, text: 1, total: 1 },
        },
      },
    ],
    chunkDelayInMs: null,
    initialDelayInMs: null,
  }),
})

const episodeSource = (index: number): string => [
  `第${index}集`,
  `${index}-1、道场 日 外`,
  '△他推门入内。',
  `多宝：${'一'.repeat(45)}`,
].join('\n')

const markedScript = [1, 2, 3].map(episodeSource).join('\n\n')

const userMessage = (text: string): ChatMessage => ({
  accountId: 'account_1',
  createdAt: timestamp,
  id: 'message_1',
  orderIndex: 0,
  parts: [{ type: 'text', text }],
  role: 'user',
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: timestamp,
})

const breakdownInput = (text: string): GenerateAssistantMessageInput => ({
  accountId: 'account_1',
  history: [userMessage(text)],
  locale: 'zh-Hans',
  run: {
    assistantMessageId: 'assistant_message_1',
    chainKey: 'writing.episode_breakdown',
    documentTarget: { batchId: 'batch_1', docType: 'script_batch' },
    id: 'run_1',
  },
  thread: {
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'thread_1',
    projectId: 'project_1',
    status: 'active',
    updatedAt: timestamp,
  },
  userId: 'user_1',
})

/**
 * Deps for the deterministic path only. The model factory throws:
 * splitting a marked script must not reach a model, and this is what
 * proves it.
 */
const scriptBatchDocument = {
  accountId: 'account_1',
  content: markedScript,
  createdAt: timestamp,
  batchId: 'batch_1',
  docType: 'script_batch' as const,
  format: 'screenplay' as const,
  id: 'doc_1',
  scope: { id: 'project_1', type: 'project' as const },
  title: '第一批剧本',
  updatedAt: timestamp,
  version: 1,
}

const deterministicDeps = (applied: { calls: unknown[]; locks: unknown[] }): ChainRuntimeDeps => ({
  agentPlansService: {} as never,
  attachmentReader: {} as never,
  contextSettingsService: {
    resolve: async () => ({ defaults: { assetContextLimit: 20 } }),
  } as never,
  episodeAssetsService: {} as never,
  episodesService: {
    applyBreakdown: async (input: unknown): Promise<EpisodeBreakdownResult> => {
      applied.calls.push(input)
      const episodes = (input as { episodes: Array<{ episodeNumber: number; title: string }> }).episodes
      return {
        created: episodes.map((episode) => ({ episodeNumber: episode.episodeNumber, title: episode.title })),
        skipped: [],
        updated: [],
      }
    },
    findEpisodeByWorkflow: async () => undefined,
  } as never,
  generationProfileService: {} as never,
  llmTrace: {} as never,
  modelFactory: {
    create: () => {
      throw new Error('A marked script must not reach a model.')
    },
  } as never,
  modelRegistry: {} as never,
  projectRepository: { findWorkflowMembership: async () => undefined } as never,
  promptModulesService: { listActiveModules: async () => ({ items: [] }) } as never,
  storyAssetsRepository: { listAssetSummaries: async () => [] } as never,
  storyAssetsService: {} as never,
  scriptBatchReader: { findFirstProjectScriptBatch: async () => undefined },
  scriptBatchesService: {
    get: async () => ({
      batchIndex: 1,
      analysisVersion: 1,
      document: scriptBatchDocument,
      id: 'batch_1',
      label: '第一批剧本',
      outline: [{ anchor: '第1集', level: 'episode', title: '开端' }],
      projectId: 'project_1',
      summary: {
        continuityNotes: ['人物状态延续'],
        episodes: [1, 2, 3].map((episodeNumber) => ({
          episodeNumber,
          synopsis: `第${episodeNumber}集剧情。`,
          title: `第${episodeNumber}集`,
        })),
        storySummary: '三集连续剧情。',
      },
      startEpisodeNumber: 1,
      status: 'ready',
    }),
    lock: async (input: unknown) => {
      applied.locks.push(input)
      return undefined
    },
  } as never,
  storyDocumentsService: { findCurrentDocument: async () => scriptBatchDocument } as never,
  styleProfilesRepository: { findByScope: async () => undefined } as never,
  timeoutMs: 1_000,
})

describe('writing.episode_breakdown', () => {
  for (const attemptedRewrite of [false, true]) test(`import boundaries are application-owned and only descriptions come from AI; attempted rewrite=${attemptedRewrite}`, async () => {
    const applied = { calls: [] as unknown[], locks: [] as unknown[] }
    const base = deterministicDeps(applied)
    let calls = 0
    const payload = {
      storySummary: '三集连续剧情。', continuityNotes: ['门已经打开'],
      episodes: [1, 2, 3].map(number => ({
        key: `${number}:1`,
        title: `导航 ${number}`, synopsis: '人物进门并交谈。',
      })),
    }
    const model = new MockLanguageModelV3({ doStream: async (options) => {
      calls++
      expect(JSON.stringify(options.prompt)).toContain('fragments')
      expect(JSON.stringify(options.prompt)).not.toContain('requiredEpisodeStartLines')
      return generatedText(JSON.stringify(attemptedRewrite && calls === 1 ? { ...payload, script: '人物改口，剧情改变。' } : payload))
    } })
    const deps: ChainRuntimeDeps = {
      ...base,
      contextSettingsService: { resolve: async () => getDefaultAgentContextSettings('zh-Hans') } as never,
      llmTrace: { record: async () => undefined } as never,
      modelFactory: new StaticModelFactory(model),
    }
    const input = breakdownInput('识别集号，保留全部原文。')
    input.run = { ...input.run!, chainKey: 'writing.screenplay', runIntent: {
      mode: 'append', scriptBatch: { batchIndex: 1, batchLabel: '第一批', outline: true, preserveSource: true },
    } }
    const output = await screenplayWritingChain.createExecutor(deps)(input, () => undefined)
    expect(output.status).toBe('sent')
    const document = output.parts.find(part => part.type === 'document')
    expect(document?.type === 'document' && document.text).toBe(markedScript)
    expect(document?.type === 'document' && document.outline).toHaveLength(3)
    expect(calls).toBe(attemptedRewrite ? 2 : 1)
    expect(applied.calls).toHaveLength(0)
  })

  test('reuses current AI analysis and splits a marked script without another model call', async () => {
    const applied = { calls: [] as unknown[], locks: [] as unknown[] }
    const executor = episodeBreakdownChain.createExecutor(deterministicDeps(applied))

    const result = await executor(breakdownInput('按剧本里的集号分集。'), () => undefined)

    expect(result.status).toBe('sent')
    expect(applied.calls).toHaveLength(1)
    expect(applied.locks).toHaveLength(0) // Batch locking is part of the atomic apply transaction.
    const call = applied.calls[0] as { episodes: Array<{ durationTargetSeconds?: number; episodeNumber: number; scriptText?: string }> }
    expect(call.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2, 3])
    // The text is sliced from the source, not re-emitted by a model.
    expect(call.episodes[1]?.scriptText).toContain('第2集')
    expect(call.episodes[1]?.scriptText).not.toContain('第3集')
    // Every episode gets a duration estimated from its own page:
    // 45 characters of dialogue (10s) plus three staging lines (6s).
    expect(call.episodes[0]?.durationTargetSeconds).toBe(16)

    const changes = result.parts.find((part) => part.type === 'episode_changes')
    expect(changes?.type === 'episode_changes' && changes.created).toHaveLength(3)
  })

  test('explicit authoring revisions still use editable screenplay output rather than import cuts', async () => {
    const base = deterministicDeps({ calls: [], locks: [] })
    const text = '第1集\n△他收回手。\n多宝：我留下。'
    const model = new MockLanguageModelV3({ doStream: async () => generatedText([
      '<mina-outline>[{"level":"episode","title":"留下","anchor":"第1集"}]</mina-outline>',
      '<mina-batch-summary>{"storySummary":"决定留下。","continuityNotes":[],"episodes":[{"episodeNumber":1,"title":"留下","synopsis":"他改变决定。"}]}</mina-batch-summary>',
      `<mina-script>${text}</mina-script>`,
    ].join('\n')) })
    const deps: ChainRuntimeDeps = { ...base,
      contextSettingsService: { resolve: async () => getDefaultAgentContextSettings('zh-Hans') } as never,
      llmTrace: { record: async () => undefined } as never, modelFactory: new StaticModelFactory(model),
    }
    const input = breakdownInput('改成他决定留下。')
    input.run = { ...input.run!, chainKey: 'writing.screenplay', runIntent: {
      mode: 'append', scriptBatch: { batchIndex: 1, batchLabel: '第一批', outline: true, preserveSource: false },
    } }
    const result = await screenplayWritingChain.createExecutor(deps)(input, () => undefined)
    const document = result.parts.find(part => part.type === 'document')
    expect(document?.type === 'document' && document.text).toBe(text)
  })

  test('stale analysis is rejected before calling a model or creating episodes', async () => {
    const applied = { calls: [] as unknown[], locks: [] as unknown[] }
    const base = deterministicDeps(applied)
    const batch = await base.scriptBatchesService!.get('account_1', 'batch_1')
    const deps = { ...base, scriptBatchesService: { get: async () => ({ ...batch, document: { ...batch.document, version: 2 } }) } } as unknown as ChainRuntimeDeps
    await expect(episodeBreakdownChain.createExecutor(deps)(breakdownInput('分集'), () => undefined)).rejects.toMatchObject({ code: 'SCRIPT_BATCH_ANALYSIS_STALE' })
    expect(applied.calls).toHaveLength(0)
  })
  test('a queued breakdown cannot silently move to a newer normalized version', async () => {
    const applied = { calls: [] as unknown[], locks: [] as unknown[] }, deps = deterministicDeps(applied)
    const input = breakdownInput('分集')
    input.run = { ...input.run!, documentTarget: { ...input.run!.documentTarget!, baseVersion: 99 } }
    await expect(episodeBreakdownChain.createExecutor(deps)(input, () => {})).rejects.toMatchObject({ code: 'STORY_DOCUMENT_VERSION_CONFLICT' })
    expect(applied.calls).toHaveLength(0)
  })
})

test('planning episode rules keeps prior rules and episode summaries without injecting imported manuscripts or writing episodes', async () => {
  const applied = { calls: [] as unknown[], locks: [] as unknown[] }
  const deps = deterministicDeps(applied)
  let prompt = ''
  deps.contextSettingsService = { resolve: async () => getDefaultAgentContextSettings('zh-Hans') } as never
  deps.llmTrace = { record: async () => undefined } as never
  deps.modelFactory = new StaticModelFactory(new MockLanguageModelV3({ doStream: async options => {
    prompt = JSON.stringify(options.prompt)
    return generatedText(JSON.stringify({ reply: '会按场次划分，并保留所有台词。', instructions: '按场次拆分，每集约 180 秒。' }))
  } }))
  const input = breakdownInput('改成按场次拆分')
  input.run = { id: 'plan-run', chainKey: 'writing.episode_plan', runIntent: { mode: 'plan_episodes', batchId: 'batch_1' } }
  input.history.unshift({ ...userMessage(''), id: 'prior-rules', role: 'assistant', parts: [{ type: 'split_rules', instructions: '每集约 180 秒。' }] })
  const result = await episodePlanChain.createExecutor(deps)(input, () => undefined)
  expect(result.parts).toContainEqual({ type: 'split_rules', instructions: '按场次拆分，每集约 180 秒。' })
  expect(prompt).toContain('每集约 180 秒。'); expect(prompt).toContain('改成按场次拆分')
  expect(prompt).toContain('第1集剧情。'); expect(prompt).not.toContain('多宝：')
  expect(applied.calls).toHaveLength(0); expect(applied.locks).toHaveLength(0)
  expect(result.parts.some(part => part.type === 'document' || part.type === 'episode_changes')).toBe(false)
})


test('review split returns an immutable-source draft using only this batch, latest plan and cumulative rules', async () => {
  const base = deterministicDeps({ calls: [], locks: [] })
  const current = await base.scriptBatchesService!.get('account_1', 'batch_1')
  const model = new MockLanguageModelV3({ doStream: async options => {
    const prompt = JSON.stringify(options.prompt)
    expect(prompt).not.toContain('OTHER_BATCH_FULL_TEXT')
    expect(prompt).toContain('按场次分集')
    expect(prompt).toContain('currentPlan')
    return generatedText(JSON.stringify({ splittingRules: '按场次分集，合并前两集', changeSummary: '合并前两集，第三集保持独立。',
      storySummary: '进门交谈', continuityNotes: [], episodes: [{ startLine: 1, title: '合并', synopsis: '前两场' }, { startLine: markedScript.split('\n').indexOf('第3集') + 1, title: '独立', synopsis: '第三场' }] }))
  } })
  const deps = { ...base, contextSettingsService: { resolve: async () => getDefaultAgentContextSettings('zh-Hans') },
    llmTrace: { record: async () => undefined }, modelFactory: new StaticModelFactory(model),
    scriptBatchesService: { get: async () => ({ ...current, summary: { ...current.summary, splittingRules: '按场次分集' } }), requireEditable: async () => {}, originalContent: async () => markedScript, previousBatchContext: async () => '前批摘要' },
  } as unknown as ChainRuntimeDeps
  const input = breakdownInput('合并前两集')
  input.history.unshift(userMessage('OTHER_BATCH_FULL_TEXT'))
  input.run = { ...input.run!, chainKey: 'writing.episode_plan', runIntent: { mode: 'plan_episodes', batchId: 'batch_1', initial: false } }
  const result = await episodePlanChain.createExecutor(deps)(input, () => {})
  const document = result.parts.find(part => part.type === 'document')!
  expect(document.batch?.summary?.reviewRequired).toBe(true)
  expect(document.batch?.summary?.episodes).toHaveLength(2)
  expect(document.batch?.summary?.changeSummary).toBe('合并前两集，第三集保持独立。')
  const strip = (text: string) => text.split('\n').filter(line => !/^第\d+集/.test(line)).join('\n')
  expect(strip(document.text)).toBe(strip(markedScript))
})

test('style selection can discuss then rewrite within one conversation; only the selected span is persisted', async () => {
  const repository = new FakeStyleProfilesRepository(), scope = { type: 'project' as const, id: 'project_1' }
  const initial = await repository.upsertByScope({ accountId: 'account_1', scope, id: 'style_1', summary: '电影感', image: { prompt: '暖色柔光，保留颗粒' }, video: { prompt: '固定镜头' }, referenceNotes: [], timestamp })
  let modelCalls = 0
  const model = new MockLanguageModelV3({ doStream: async () => { modelCalls++; return generatedText(JSON.stringify(modelCalls === 1 ? { reply: '可以改用冷色光，保留材质。' } : { reply: '将暖色柔光调整为冷色侧光。', replacement: '冷色侧光' })) } })
  const deps = { ...deterministicDeps({ calls: [], locks: [] }), styleProfilesRepository: repository,
    contextSettingsService: { resolve: async () => getDefaultAgentContextSettings('zh-Hans') }, llmTrace: { record: async () => undefined }, modelFactory: new StaticModelFactory(model),
  } as unknown as ChainRuntimeDeps
  const input = breakdownInput('这里可以怎么调整？')
  input.run = { ...input.run!, chainKey: 'style.bind', runIntent: { mode: 'style_selection', action: 'discuss', field: 'imagePrompt', start: 0, end: 4, text: '暖色柔光', version: initial.version! } }
  const discussed = await reviseStyleSelection(deps, input, initial, scope)
  expect(discussed.parts).toHaveLength(1)
  expect(await repository.history({ accountId: 'account_1', scope })).toHaveLength(1)
  input.history.push({ ...userMessage(''), id: 'discussion', role: 'assistant', parts: discussed.parts }, { ...userMessage('按刚才建议改写选区'), id: 'rewrite' })
  input.run = { ...input.run!, assistantMessageId: 'rewrite_result', runIntent: { ...input.run!.runIntent!, mode: 'style_selection', action: 'rewrite', field: 'imagePrompt', start: 0, end: 4, text: '暖色柔光', version: initial.version! } }
  const rewritten = await reviseStyleSelection(deps, input, initial, scope)
  const latest = await repository.findByScope({ accountId: 'account_1', scope })
  expect(latest?.image.prompt).toBe('冷色侧光，保留颗粒')
  expect(latest?.video).toEqual(initial.video)
  expect(rewritten.parts.find(part => part.type === 'style_change')).toMatchObject({ fromVersion: 1, toVersion: 2, changed: ['imagePrompt'] })
  await expect(reviseStyleSelection(deps, input, latest, scope)).rejects.toMatchObject({ code: 'STYLE_SELECTION_STALE' })
  expect(modelCalls).toBe(2)
})

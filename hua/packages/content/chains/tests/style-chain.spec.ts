/** style 链离线回放：覆盖空档案、已有档案、有限修复、并发冲突保护与崩溃恢复。 */
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as chains from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import {
  createStyleProfilesService, parseStyleProfileInput, STYLE_PROFILE_MIGRATIONS, StyleProfileError,
  type StyleProfile, type StyleProfileInput,
} from '@hua/style-profiles'
import { ChainModelStream } from '../src/stream.ts'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const tokens = { inputTokens: 40, outputTokens: 20, cacheReadTokens: 4, cacheWriteTokens: 2, reasoningTokens: 0 }
const rates = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
const agentOptions = { provider: 'mock', model: 'mock' }
const origin = { author: 'person' } as const
const all = { kind: 'all' } as const

async function* reply(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: tokens }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function setup(options: { maxRepairs?: number } = {}) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  database.registerMigrations('style_profiles', STYLE_PROFILE_MIGRATIONS)
  database.registerBackupTable({ table: 'style_profiles', entityType: 'style_profile' })

  const scope = { kind: 'project', id: newProjectId() } as const
  const sessionId = SessionId(`style-replay-${scope.id}`)
  const documents = createFakeDocuments()
  const storyAssets = createFakeStoryAssets()
  const styleProfiles = createStyleProfilesService(database)
  const promptPacks = createPromptPacksService(database)
  const model: LlmResolvedModelInfo = { provider: 'mock', id: 'mock', name: 'mock', inputModalities: ['text'] }
  const limits = { maxRepairs: options.maxRepairs ?? 2, maxInputTokens: 4000, maxTokens: 800 }

  const services: chains.ChainInputServices = {
    documents,
    storyAssets,
    styleProfiles,
    promptPacks,
    generation: {
      spec: key => ({
        key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' }, pricing: { currency: 'CNY' },
      }),
    },
    chains: { get: vi.fn(), outcome: vi.fn() },
    readMedia: vi.fn(async () => []),
  }

  let jobSeq = 0
  const waiters = new Map<chains.ChainRunId, Promise<void>>()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
  await mountAgentLoopTestHarness(ctx)

  const start = vi.fn((spec: JobSpec) => {
    const id = brandString<JobId>(`job-style-${++jobSeq}`)
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    const runId = spec.label.split(' ')[1] as chains.ChainRunId
    waiters.set(runId, hooks.done.then(() => undefined))
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)

  const handle = await ctx.agents.create({ sessionId, agentOptions })
  const { session } = handle.agent
  const stream = vi.spyOn(ctx.llm, 'stream')
  const recordUsage = vi.fn<chains.ChainModelBinding['recordUsage']>()
  const appliedEvents: chains.ChainAppliedEvent[] = []
  ctx.on('hua/chains/applied', event => { appliedEvents.push(event) })

  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) =>
    key === 'style'
      ? chains.styleChain
      : {
          key,
          protocols: { en: { system: key, output: 'json' }, 'zh-Hans': { system: key, output: 'json' } },
          execute: async () => { throw new Error(`unexpected chain ${key}`) },
        },
  ))

  const contexts = new Map<chains.ChainRunId, chains.ChainContext>()
  const targets: chains.ChainTargets = {
    documents,
    storyAssets,
    styleProfiles,
    generation: services.generation,
    resolveBinding: () => undefined,
    insertPlan: () => { throw new Error('unexpected insertPlan') },
  }

  function makeHost(overrides: Partial<chains.ChainApplicationHost> = {}): chains.ChainApplicationHost {
    return {
      authorize: () => {},
      targets,
      context: runId => {
        const context = contexts.get(runId)
        if (!context) throw new Error(`missing frozen context for ${runId}`)
        return context
      },
      verify: () => undefined,
      ...overrides,
    }
  }

  async function quote(request: chains.ChainRequest<'style'>) {
    const { protocols } = registry.resolve('style', request.locale)
    const price = () => rates
    const inputTokens = () => 600
    return chains.prepareChainQuote({ request, initiator: origin }, {
      protocols, signal: new AbortController().signal, session, services, model, limits, price, inputTokens,
    })
  }

  async function runPrepared(prepared: chains.ChainQuote) {
    const grant = { digest: prepared.digest, ...prepared.estimate }
    const binding: chains.ChainJobBinding = {
      registry,
      sessionId: session.id,
      currency: rates.currency,
      model: {
        ctx,
        quote: prepared,
        session,
        policy: { price: () => rates, inputTokens: () => 600, approval: () => grant },
        recordUsage,
      },
    }
    const run = ctx.chainJobs.run(prepared.input, binding)
    contexts.set(run.id, prepared.units[0].context)
    await waiters.get(run.id)
    return run.id
  }

  async function runStyle(request: chains.ChainRequest<'style'>) {
    return runPrepared(await quote(request))
  }

  async function reopenSession() {
    await handle.dispose()
    await ctx.fiber.dispose()
    const restored = new Context()
    onTestFinished(async () => { await restored.fiber.dispose() })
    await mountAgentLoopTestDependencies(restored)
    await restored.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
    await mountAgentLoopTestHarness(restored)
    const restoredHandle = await restored.agents.createFromData(
      await restored.sessionData.open(sessionId, { mode: 'write' }),
      { mode: 'restore', agentOptions },
    )
    onTestFinished(async () => { await restoredHandle.dispose() })
    return restoredHandle.agent.session
  }

  function reopenStore() {
    database.close()
    const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
    onTestFinished(() => { reopened.close() })
    reopened.registerMigrations('chains', chains.CHAIN_MIGRATIONS)
    reopened.registerMigrations('style_profiles', STYLE_PROFILE_MIGRATIONS)
    reopened.registerBackupTable({ table: 'style_profiles', entityType: 'style_profile' })
    return {
      database: reopened,
      store: new chains.ChainStore(reopened),
      styleProfiles: createStyleProfilesService(reopened),
    }
  }

  return {
    ctx, database, path, scope, documents, styleProfiles, store: ctx.chainStore, jobs: ctx.chainJobs,
    session, stream, recordUsage, appliedEvents, targets,
    quote, runPrepared, runStyle, makeHost, reopenSession, reopenStore,
    apply: (runId: chains.ChainRunId, host = makeHost()) =>
      chains.applyStoredCandidate(ctx.chainStore, host, runId, all, origin),
  }
}

describe('style chain replay & revision conflict protection', () => {
  it('空档案提炼画面、运动、避用元素和参考说明，确认后按第 1 版保存并可从 Session 冷启动重建请求', async () => {
    const env = await setup()
    const script = env.documents.create(env.scope, {
      kind: 'script', title: '雨夜渡口', content: '第一场 夜 雨 渡口青砖泛湿光，远处渔火微弱。', author: 'person',
    })
    const raw = JSON.stringify({
      summary: '冷青灰胶片写实，高反差湿润夜景与克制暖点缀。',
      image: {
        prompt: '35mm film still, muted teal-grey palette, damp stone texture, subtle warm lantern accent',
        negativePrompt: 'neon oversaturation, plastic skin, watermark',
      },
      video: {
        prompt: '35mm film grain, restrained handheld drift, soft highlight roll-off on wet surfaces',
        negativePrompt: 'flicker, jitter, hyper-sharpened digital look',
      },
      referenceNotes: ['取剧本雨夜渡口湿润青砖与微弱渔火作为冷暖对比依据'],
    })
    env.stream.mockImplementationOnce(() => reply(raw))

    const runId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'style-empty-zh',
      chain: 'style',
      intent: {
        description: '冷调胶片雨夜，突出青砖湿润反光和微弱暖渔火',
        script: { documentId: script.id, version: 1 },
      },
    })

    // 确认前风格档案仍为空
    expect(env.styleProfiles.read(env.scope)).toBeUndefined()
    const outcome = env.jobs.outcome(runId)
    expect(outcome).toMatchObject({
      status: 'succeeded',
      diagnostics: [],
      receipts: [],
      candidate: {
        chain: 'style',
        profile: {
          summary: '冷青灰胶片写实，高反差湿润夜景与克制暖点缀。',
          image: {
            prompt: '35mm film still, muted teal-grey palette, damp stone texture, subtle warm lantern accent',
            negativePrompt: 'neon oversaturation, plastic skin, watermark',
          },
          video: {
            prompt: '35mm film grain, restrained handheld drift, soft highlight roll-off on wet surfaces',
            negativePrompt: 'flicker, jitter, hyper-sharpened digital look',
          },
          referenceNotes: ['取剧本雨夜渡口湿润青砖与微弱渔火作为冷暖对比依据'],
          sourceText: '冷调胶片雨夜，突出青砖湿润反光和微弱暖渔火',
        },
      },
    })

    // 确认应用后保存为第 1 版并写同步 outbox；重复确认返回同一回执不递增版本
    const settledSeq = env.jobs.get(runId).seq
    const receipt = env.apply(runId)
    const saved = env.styleProfiles.read(env.scope)
    expect(saved).toBeDefined()
    expect(receipt).toEqual({ kind: 'style', runId, id: saved!.id, rev: 1 })
    expect(env.apply(runId)).toEqual(receipt)
    expect(env.styleProfiles.read(env.scope)?.rev).toBe(1)
    expect(env.appliedEvents).toEqual([
      { scope: env.scope, runId, seq: settledSeq + 1, itemKey: 'all', targetIds: [saved!.id], warnings: [] },
    ])
    expect(env.database.read(db => db.all("SELECT entity_type FROM cloud_outbox WHERE entity_type='style_profile'")))
      .toHaveLength(1)

    // 冷启动从 Session 日志重建完整三层提示词与请求
    const restoredSession = await env.reopenSession()
    const snapshots = await chains.readChainInputSnapshots(restoredSession)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.request.system).toContain('你是 Hua 的艺术指导。')
    expect(snapshots[0]?.request.system).toContain('风格提炼策略')
    expect(snapshots[0]?.request.system).toContain('没有 `current` 风格档案')
    expect(JSON.stringify(snapshots[0]?.request.messages)).toContain('渡口青砖泛湿光')
  })

  it('英文语境空档案提炼与已有档案局部修订：按字段覆盖、null 清空避用元素、{} 保留原档案并提示无变更', async () => {
    const env = await setup()
    env.stream.mockImplementationOnce(() => reply(JSON.stringify({
      summary: 'Hand-painted gouache with muted earth tones.',
      image: { prompt: 'gouache brushwork, matte paper grain, muted ochre', negativePrompt: 'photorealism, harsh flash' },
      video: { prompt: 'gentle painterly texture, 24fps cadence', negativePrompt: 'temporal flicker' },
      referenceNotes: ['moodboard warm ochre'],
    })))

    const firstId = await env.runStyle({
      scope: env.scope,
      locale: 'en',
      idempotencyKey: 'style-empty-en',
      chain: 'style',
      intent: { description: 'Hand-painted muted gouache' },
    })
    expect(env.store.get(firstId).run.styleBaseRev).toBeUndefined()
    const firstReceipt = env.apply(firstId)
    if (firstReceipt.kind !== 'style') throw new Error('missing style receipt')
    expect(firstReceipt.rev).toBe(1)

    // 已有档案局部修订：只改 image.negativePrompt、清空 video.negativePrompt、替换 referenceNotes
    env.stream.mockImplementationOnce(() => reply(JSON.stringify({
      image: { negativePrompt: 'lens flare, neon glow' },
      video: { negativePrompt: null },
      referenceNotes: ['updated color board', 'soft ink edges'],
    })))

    const secondId = await env.runStyle({
      scope: env.scope,
      locale: 'en',
      idempotencyKey: 'style-revise-en',
      chain: 'style',
      intent: {
        description: 'Drop video exclusions and switch image exclusions to lens flare',
        current: { id: firstReceipt.id, rev: 1 },
      },
    })

    expect(env.store.get(secondId).run.styleBaseRev).toBe(1)
    const secondReceipt = env.apply(secondId)
    expect(secondReceipt).toEqual({ kind: 'style', runId: secondId, id: firstReceipt.id, rev: 2 })
    expect(env.styleProfiles.read(env.scope)).toMatchObject({
      id: firstReceipt.id,
      rev: 2,
      summary: 'Hand-painted gouache with muted earth tones.',
      image: { prompt: 'gouache brushwork, matte paper grain, muted ochre', negativePrompt: 'lens flare, neon glow' },
      video: { prompt: 'gentle painterly texture, 24fps cadence' },
      referenceNotes: ['updated color board', 'soft ink edges'],
      sourceText: 'Drop video exclusions and switch image exclusions to lens flare',
    })
    expect(env.styleProfiles.read(env.scope)?.video).not.toHaveProperty('negativePrompt')

    const beforeNoop = env.styleProfiles.read(env.scope)!
    const outboxBeforeNoop = env.database.read(db => db.all("SELECT id FROM cloud_outbox WHERE entity_type='style_profile'")).length

    // 先对同一第 2 版报价一份确实修改了摘要的候选，验证空补丁确认后不会使同版有效候选过期
    const siblingQuote = await env.quote({
      scope: env.scope,
      locale: 'en',
      idempotencyKey: 'style-sibling-valid-en',
      chain: 'style',
      intent: {
        description: 'Shift summary toward warmer dusk gouache',
        current: { id: firstReceipt.id, rev: 2 },
      },
    })

    // 空差量 {} 保留原字段和原 sourceText、标记 unchanged 并附带 STYLE_NO_CHANGES 诊断；确认后跳过写库且不递增版本
    env.stream.mockImplementationOnce(() => reply('{}'))
    const noopId = await env.runStyle({
      scope: env.scope,
      locale: 'en',
      idempotencyKey: 'style-noop-en',
      chain: 'style',
      intent: {
        description: 'Keep everything as is',
        current: { id: firstReceipt.id, rev: 2 },
      },
    })
    expect(env.jobs.outcome(noopId)).toMatchObject({
      status: 'succeeded',
      diagnostics: [{ code: 'STYLE_NO_CHANGES' }],
      candidate: {
        chain: 'style',
        unchanged: true,
        profile: {
          summary: 'Hand-painted gouache with muted earth tones.',
          image: { prompt: 'gouache brushwork, matte paper grain, muted ochre', negativePrompt: 'lens flare, neon glow' },
          video: { prompt: 'gentle painterly texture, 24fps cadence' },
          referenceNotes: ['updated color board', 'soft ink edges'],
          sourceText: 'Drop video exclusions and switch image exclusions to lens flare',
        },
      },
    })
    const saveSpy = vi.spyOn(env.targets.styleProfiles, 'save')
    const noopReceipt = env.apply(noopId)
    expect(noopReceipt).toEqual({ kind: 'style', runId: noopId, id: firstReceipt.id, rev: 2 })
    expect(env.apply(noopId)).toEqual(noopReceipt)
    expect(saveSpy).not.toHaveBeenCalled()
    expect(env.styleProfiles.read(env.scope)).toEqual(beforeNoop)
    expect(env.database.read(db => db.all("SELECT id FROM cloud_outbox WHERE entity_type='style_profile'")))
      .toHaveLength(outboxBeforeNoop)

    // 中文语境仅传剧本且返回 {} 时同样保留原 sourceText 并输出中文无变更诊断，确认后不写新修订
    const script = env.documents.create(env.scope, { kind: 'script', title: '尾声', content: '落日余晖。', author: 'person' })
    env.stream.mockImplementationOnce(() => reply('{}'))
    const zhNoopId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'style-noop-zh',
      chain: 'style',
      intent: {
        script: { documentId: script.id, version: 1 },
        current: { id: firstReceipt.id, rev: 2 },
      },
    })
    expect(env.jobs.outcome(zhNoopId)).toMatchObject({
      status: 'succeeded',
      diagnostics: [{ code: 'STYLE_NO_CHANGES', message: '本次调整未改变现有风格档案内容。' }],
      candidate: {
        chain: 'style',
        unchanged: true,
        profile: {
          sourceText: 'Drop video exclusions and switch image exclusions to lens flare',
        },
      },
    })
    expect(env.apply(zhNoopId)).toEqual({ kind: 'style', runId: zhNoopId, id: firstReceipt.id, rev: 2 })
    expect(saveSpy).not.toHaveBeenCalled()
    expect(env.styleProfiles.read(env.scope)).toEqual(beforeNoop)
    saveSpy.mockRestore()

    // 同一第 2 版上的有效修订候选仍可通过复核并写入第 3 版，且已确认的无变更回执仍可正常重放
    env.stream.mockImplementationOnce(() => reply(JSON.stringify({ summary: 'Warm dusk gouache with muted earth tones.' })))
    const siblingId = await env.runPrepared(siblingQuote)
    expect(env.apply(siblingId)).toEqual({ kind: 'style', runId: siblingId, id: firstReceipt.id, rev: 3 })
    expect(env.styleProfiles.read(env.scope)).toMatchObject({
      id: firstReceipt.id,
      rev: 3,
      summary: 'Warm dusk gouache with muted earth tones.',
      sourceText: 'Shift summary toward warmer dusk gouache',
    })
    expect(env.jobs.outcome(noopId)?.receipts).toEqual([noopReceipt])
    expect(env.apply(noopId)).toEqual(noopReceipt)
  })

  it('无实际字段变化的中文修订（空补丁或等值字段）保留原档案与描述，同版有效候选仍可应用，并发变更拒绝确认', async () => {
    const env = await setup()
    const rev1 = env.styleProfiles.save(env.scope, {
      summary: '山水水墨写意，留白克制。',
      image: { prompt: 'ink wash landscape, rice paper texture' },
      video: { prompt: 'slow ink diffusion, gentle drift' },
      referenceNotes: ['宋画山水构图'],
      sourceText: '山水水墨，疏朗留白',
    }, null)

    const noopQuote = await env.quote({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-empty-patch',
      chain: 'style',
      intent: { description: '保持原样', current: { id: rev1.id, rev: 1 } },
    })
    const identicalQuote = await env.quote({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-identical-field',
      chain: 'style',
      intent: { description: '重复原摘要', current: { id: rev1.id, rev: 1 } },
    })
    const validQuote = await env.quote({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-valid-change',
      chain: 'style',
      intent: { description: '摘要更突出远山雾气', current: { id: rev1.id, rev: 1 } },
    })
    const raceNoopQuote = await env.quote({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-race-noop',
      chain: 'style',
      intent: { description: '保持原样但遭遇并发更新', current: { id: rev1.id, rev: 1 } },
    })

    env.stream
      .mockImplementationOnce(() => reply('{}'))
      .mockImplementationOnce(() => reply(JSON.stringify({ summary: rev1.summary })))
      .mockImplementationOnce(() => reply(JSON.stringify({ summary: '山水水墨写意，远山淡雾，留白克制。' })))
      .mockImplementationOnce(() => reply('{}'))

    const noopId = await env.runPrepared(noopQuote)
    const identicalId = await env.runPrepared(identicalQuote)
    const validId = await env.runPrepared(validQuote)
    const raceNoopId = await env.runPrepared(raceNoopQuote)

    // 确认空补丁与等值字段候选均保持 rev=1 与原 sourceText，不写新修订
    expect(env.apply(noopId)).toEqual({ kind: 'style', runId: noopId, id: rev1.id, rev: 1 })
    expect(env.apply(identicalId)).toEqual({ kind: 'style', runId: identicalId, id: rev1.id, rev: 1 })
    expect(env.styleProfiles.read(env.scope)).toEqual(rev1)

    // 同版有效候选仍可应用为第 2 版
    expect(env.apply(validId)).toEqual({ kind: 'style', runId: validId, id: rev1.id, rev: 2 })
    expect(env.styleProfiles.read(env.scope)).toMatchObject({
      id: rev1.id,
      rev: 2,
      summary: '山水水墨写意，远山淡雾，留白克制。',
      sourceText: '摘要更突出远山雾气',
    })
    // 此时基于第 1 版且尚未确认的无变更候选已过期，复核报 HUA_CHAIN_STALE_INPUT 并释放占位
    expect(() => env.apply(raceNoopId)).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(env.store.pendingApplications(raceNoopId)).toEqual([])

    // 针对当前第 2 版验证 revalidate 后、writeCandidate 前发生并发更新的原子冲突保护
    env.stream.mockImplementationOnce(() => reply('{}'))
    const rev2NoopId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-rev2-race-noop',
      chain: 'style',
      intent: { description: '保持第 2 版不变', current: { id: rev1.id, rev: 2 } },
    })
    let rev2Reads = 0
    let rev3Winner: StyleProfile | undefined
    const rev2RacingHost = env.makeHost({
      targets: {
        ...env.targets,
        styleProfiles: {
          read(scope) {
            rev2Reads += 1
            if (rev2Reads === 2) {
              rev3Winner = env.styleProfiles.save(scope, parseStyleProfileInput({
                summary: '第 3 版抢先写入',
                image: rev1.image,
                video: rev1.video,
                referenceNotes: rev1.referenceNotes,
                sourceText: '第 3 版描述',
              }), 2)
              return rev3Winner
            }
            return env.styleProfiles.read(scope)
          },
          save: (scope, input, expectedRev) => env.styleProfiles.save(scope, input, expectedRev),
        },
      },
    })
    expect(() => env.apply(rev2NoopId, rev2RacingHost)).toThrow(expect.objectContaining({
      name: 'ChainError',
      code: 'HUA_CHAIN_WRITE_CONFLICT',
    }))
    expect(rev3Winner?.rev).toBe(3)
    expect(env.styleProfiles.read(env.scope)).toEqual(rev3Winner)
    expect(env.store.pendingApplications(rev2NoopId)).toEqual([])

    // 若候选标记 unchanged: true 但档案内容与冻结档案不符，复核拒绝确认并释放占位
    const rev3 = env.styleProfiles.read(env.scope)!
    const forgedReq: chains.ChainRequest<'style'> = {
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'zh-forged-unchanged',
      chain: 'style',
      intent: { description: '篡改无变更候选', current: { id: rev3.id, rev: rev3.rev } },
    }
    const forgedQuote = await env.quote(forgedReq)
    const { run: forgedRun } = env.store.reserve(forgedQuote.input, env.session.id, rates.currency)
    env.store.settle(forgedRun.id, {
      status: 'succeeded',
      diagnostics: [],
      usage: { currency: 'CNY', amount: 0, metrics: {} },
      candidate: {
        chain: 'style',
        unchanged: true,
        profile: parseStyleProfileInput({
          summary: '篡改后的摘要',
          image: rev3.image,
          video: rev3.video,
          referenceNotes: rev3.referenceNotes,
          sourceText: rev3.sourceText,
        }),
      },
    })
    const forgedHost = env.makeHost({ context: () => forgedQuote.units[0].context })
    expect(() => env.apply(forgedRun.id, forgedHost)).toThrow('HUA_CHAIN_OUTPUT_INVALID')
    expect(env.store.pendingApplications(forgedRun.id)).toEqual([])
    expect(env.styleProfiles.read(env.scope)).toEqual(rev3)
  })

  it('格式与字段错误进入共享有限修复循环并保留冻结档案；修复耗尽后失败且零写入', async () => {
    const env = await setup({ maxRepairs: 1 })
    const initial = env.styleProfiles.save(env.scope, {
      summary: '复古胶片',
      image: { prompt: '35mm warm film', negativePrompt: 'digital gloss' },
      video: { prompt: 'subtle grain drift' },
      referenceNotes: ['参考片片段 A'],
    }, null)

    // 第 1 次返回拼写错误的键，第 2 次修复成功
    env.stream
      .mockImplementationOnce(() => reply('{"image":{"prmopt":"typo"}}'))
      .mockImplementationOnce(() => reply('```json\n{"image":{"prompt":"16mm desaturated film"}}\n```'))

    const repairedId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'style-repair-ok',
      chain: 'style',
      intent: { description: '画面改 16mm 低饱和胶片', current: { id: initial.id, rev: initial.rev } },
    })

    const snapshots = await chains.readChainInputSnapshots(env.session)
    expect(snapshots.map(item => item.attempt)).toEqual([1, 2])
    expect(snapshots[1]?.context.profile).toEqual(initial)
    expect(snapshots[1]?.request.system).toBe(snapshots[0]?.request.system)
    expect(env.jobs.outcome(repairedId)).toMatchObject({
      status: 'succeeded',
      candidate: {
        chain: 'style',
        profile: {
          summary: '复古胶片',
          image: { prompt: '16mm desaturated film', negativePrompt: 'digital gloss' },
          video: { prompt: 'subtle grain drift' },
          referenceNotes: ['参考片片段 A'],
        },
      },
      usage: { metrics: { calls: 2 } },
    })

    // 修复耗尽：连续两次返回非法 JSON，不得修改风格档案
    env.stream
      .mockImplementationOnce(() => reply('{"summary":'))
      .mockImplementationOnce(() => reply('{"video":{}}'))

    const failedId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'style-repair-exhausted',
      chain: 'style',
      intent: { description: '调整运动质感', current: { id: initial.id, rev: initial.rev } },
    })

    expect(env.jobs.outcome(failedId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      usage: { metrics: { calls: 2 } },
    })
    expect(env.jobs.outcome(failedId)?.diagnostics.some(item => item.code === 'REPAIR_EXHAUSTED')).toBe(true)
    expect(() => env.apply(failedId)).toThrow('HUA_CHAIN_INVALID_INPUT')
    expect(env.styleProfiles.read(env.scope)).toEqual(initial)
  })

  it('空档案并发运行：先确认者写入第 1 版，后确认者报 HUA_CHAIN_STALE_INPUT 且禁止覆盖新版本', async () => {
    const env = await setup()
    const quoteA = await env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'empty-race-a', chain: 'style',
      intent: { description: '冷调水墨' },
    })
    const quoteB = await env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'empty-race-b', chain: 'style',
      intent: { description: '暖调油画' },
    })

    env.stream
      .mockImplementationOnce(() => reply(JSON.stringify({
        summary: '冷调水墨', image: { prompt: '水墨留白' }, video: { prompt: '缓慢晕染' }, referenceNotes: [],
      })))
      .mockImplementationOnce(() => reply(JSON.stringify({
        summary: '暖调油画', image: { prompt: '厚涂油画' }, video: { prompt: '暖光笔触' }, referenceNotes: [],
      })))

    const runA = await env.runPrepared(quoteA)
    const runB = await env.runPrepared(quoteB)

    const receiptA = env.apply(runA)
    const savedA = env.styleProfiles.read(env.scope)
    expect(receiptA).toEqual({ kind: 'style', runId: runA, id: savedA!.id, rev: 1 })

    expect(() => env.apply(runB)).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(env.styleProfiles.read(env.scope)).toEqual(savedA)
    expect(env.store.pendingApplications(runB)).toEqual([])
    expect(env.jobs.outcome(runB)).toMatchObject({
      status: 'succeeded',
      candidate: { chain: 'style', profile: { summary: '暖调油画' } },
      receipts: [],
    })
  })

  it('已有档案并发修订：两个基于同一版本的运行或人工抢先保存，后确认者报 HUA_CHAIN_STALE_INPUT 且不覆盖新版本', async () => {
    const env = await setup()
    const baseProfile = env.styleProfiles.save(env.scope, {
      summary: '基准写实', image: { prompt: 'natural light' }, video: { prompt: 'steady motion' }, referenceNotes: [],
    }, null)

    const quote1 = await env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'rev-race-1', chain: 'style',
      intent: { description: '方案一：偏青冷', current: { id: baseProfile.id, rev: 1 } },
    })
    const quote2 = await env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'rev-race-2', chain: 'style',
      intent: { description: '方案二：偏琥珀暖', current: { id: baseProfile.id, rev: 1 } },
    })

    env.stream
      .mockImplementationOnce(() => reply(JSON.stringify({ summary: '青冷写实', image: { prompt: 'cool cyan light' } })))
      .mockImplementationOnce(() => reply(JSON.stringify({ summary: '琥珀暖调', image: { prompt: 'warm amber light' } })))

    const run1 = await env.runPrepared(quote1)
    const run2 = await env.runPrepared(quote2)

    const receipt1 = env.apply(run1)
    expect(receipt1).toEqual({ kind: 'style', runId: run1, id: baseProfile.id, rev: 2 })
    const rev2 = env.styleProfiles.read(env.scope)
    expect(rev2?.summary).toBe('青冷写实')

    expect(() => env.apply(run2)).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(env.styleProfiles.read(env.scope)).toEqual(rev2)
    expect(env.store.pendingApplications(run2)).toEqual([])
    expect(env.jobs.outcome(run2)).toMatchObject({
      status: 'succeeded',
      candidate: { chain: 'style', profile: { summary: '琥珀暖调', video: { prompt: 'steady motion' } } },
      receipts: [],
    })
  })

  it.each(['empty', 'existing'] as const)('复核与写库之间出现并发写入（%s），原子修订冲突转 HUA_CHAIN_WRITE_CONFLICT 并释放占位', async mode => {
    const env = await setup()
    const existing: StyleProfile | undefined = mode === 'existing'
      ? env.styleProfiles.save(env.scope, {
          summary: '原版', image: { prompt: 'base image' }, video: { prompt: 'base video' }, referenceNotes: [],
        }, null)
      : undefined

    env.stream.mockImplementationOnce(() => reply(
      mode === 'existing'
        ? JSON.stringify({ summary: '候选改稿' })
        : JSON.stringify({ summary: '候选初稿', image: { prompt: 'cand image' }, video: { prompt: 'cand video' }, referenceNotes: [] }),
    ))

    const runId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: `atomic-race-${mode}`,
      chain: 'style',
      intent: {
        description: '提炼风格',
        ...(existing && { current: { id: existing.id, rev: existing.rev } }),
      },
    })

    // 模拟 revalidate 通过后、styleProfiles.save 执行前的并发写入
    const concurrentInput: StyleProfileInput = {
      summary: '抢先写入的新版本',
      image: { prompt: 'winner image' },
      video: { prompt: 'winner video' },
      referenceNotes: ['winner note'],
    }
    let winner: StyleProfile | undefined
    const racingHost = env.makeHost({
      targets: {
        ...env.targets,
        styleProfiles: {
          read: scope => env.styleProfiles.read(scope),
          save(scope, input, expectedRev) {
            winner = env.styleProfiles.save(scope, concurrentInput, expectedRev)
            return env.styleProfiles.save(scope, input, expectedRev)
          },
        },
      },
    })

    expect(() => env.apply(runId, racingHost)).toThrow(expect.objectContaining({
      name: 'ChainError',
      code: 'HUA_CHAIN_WRITE_CONFLICT',
    }))
    expect(winner).toBeDefined()
    expect(env.styleProfiles.read(env.scope)).toEqual(winner)
    expect(env.store.pendingApplications(runId)).toEqual([])
    expect(env.jobs.outcome(runId)?.receipts).toEqual([])
  })

  it('styleProfiles.save 抛出非修订冲突的存储异常时保留占位供核实', async () => {
    const env = await setup()
    env.stream.mockImplementationOnce(() => reply(JSON.stringify({
      summary: '初稿', image: { prompt: 'img' }, video: { prompt: 'vid' }, referenceNotes: [],
    })))
    const runId = await env.runStyle({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'storage-fail', chain: 'style',
      intent: { description: '初稿' },
    })
    const failingHost = env.makeHost({
      targets: {
        ...env.targets,
        styleProfiles: {
          read: scope => env.styleProfiles.read(scope),
          save() { throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED') },
        },
      },
    })
    expect(() => env.apply(runId, failingHost)).toThrow('HUA_STYLE_PROFILE_STORAGE_FAILED')
    expect(env.store.pendingApplications(runId)).toHaveLength(1)
  })

  it('域内已有档案却省略 current 或携带过期 rev 时，报价阶段即拦截且模型零调用', async () => {
    const env = await setup()
    const rev1 = env.styleProfiles.save(env.scope, {
      summary: '第一版', image: { prompt: 'v1' }, video: { prompt: 'v1' }, referenceNotes: [],
    }, null)
    env.styleProfiles.save(env.scope, {
      summary: '第二版', image: { prompt: 'v2' }, video: { prompt: 'v2' }, referenceNotes: [],
    }, rev1.rev)

    await expect(env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'missing-current', chain: 'style',
      intent: { description: '尝试无 current 覆盖' },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_STALE_INPUT' })

    await expect(env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'stale-rev', chain: 'style',
      intent: { description: '旧版本修订', current: { id: rev1.id, rev: 1 } },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_STALE_INPUT' })

    expect(env.stream).not.toHaveBeenCalled()
  })

  it('styleProfiles.save 落库后回执提交前中断，重启后由 Host 核实并补记回执不重复写库', async () => {
    const env = await setup()
    const rev1 = env.styleProfiles.save(env.scope, {
      summary: '初版', image: { prompt: 'v1 image' }, video: { prompt: 'v1 video' }, referenceNotes: [],
    }, null)
    env.stream.mockImplementationOnce(() => reply(JSON.stringify({ summary: '修订版' })))
    const runId = await env.runStyle({
      scope: env.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'style-crash-recover',
      chain: 'style',
      intent: { description: '改为修订版', current: { id: rev1.id, rev: 1 } },
    })

    // 模拟 styleProfiles.save 成功但证据写入前数据库异常
    env.database.transaction(db => {
      db.exec(`CREATE TRIGGER refuse_style_evidence BEFORE UPDATE OF target_json ON chain_applications
        BEGIN SELECT RAISE(ABORT, 'crash after save'); END`)
    })
    expect(() => env.apply(runId)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
    expect(env.styleProfiles.read(env.scope)).toMatchObject({ id: rev1.id, rev: 2, summary: '修订版' })
    env.database.transaction(db => { db.exec('DROP TRIGGER refuse_style_evidence') })

    const reopened = env.reopenStore()
    expect(reopened.store.pendingApplications(runId)).toHaveLength(1)
    const verify: chains.ChainApplicationHost['verify'] = (request, candidate, intent) => {
      if (request.chain !== 'style' || candidate.chain !== 'style' || !request.intent.current) return undefined
      const current = reopened.styleProfiles.read(request.scope)
      if (!current || current.id !== request.intent.current.id || current.rev !== request.intent.current.rev + 1) return undefined
      const actual = parseStyleProfileInput({
        summary: current.summary, image: current.image, video: current.video,
        referenceNotes: current.referenceNotes, sourceText: current.sourceText,
      })
      if (!isDeepStrictEqual(actual, parseStyleProfileInput(candidate.profile))) return undefined
      return { kind: 'style', runId: intent.runId, id: current.id, rev: current.rev }
    }
    const recoveryHost = env.makeHost({
      targets: { ...env.targets, styleProfiles: reopened.styleProfiles },
      verify,
    })
    const recovered = chains.recoverStoredApplications(reopened.store, recoveryHost, runId)
    expect(recovered).toEqual([{ kind: 'style', runId, id: rev1.id, rev: 2 }])
    expect(reopened.store.pendingApplications(runId)).toEqual([])
    expect(chains.applyStoredCandidate(reopened.store, recoveryHost, runId, all, origin)).toEqual(recovered[0])
    expect(reopened.styleProfiles.read(env.scope)?.rev).toBe(2)
  })

  it('executeStyleChain 拒绝错误链键、缺失模型流与冻结上下文不一致', async () => {
    const scope = { kind: 'project', id: newProjectId() } as const
    const baseExec: chains.ChainExecution = {
      runId: chains.newChainRunId(),
      signal: new AbortController().signal,
      protocols: chains.styleProtocols['zh-Hans'],
      progress: () => {},
    }
    const styleReq: chains.ChainRequest<'style'> = {
      scope, locale: 'zh-Hans', idempotencyKey: 'guard', chain: 'style', intent: { description: '雨夜' },
    }
    const wrongReq: chains.ChainRequest<'watch'> = {
      scope, locale: 'zh-Hans', idempotencyKey: 'guard-watch', chain: 'watch', intent: { segments: [] },
    }
    await expect(chains.executeStyleChain(wrongReq, baseExec)).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
    await expect(chains.executeStyleChain(styleReq, baseExec)).rejects.toMatchObject({ code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
    await expect(chains.executeStyleChain(styleReq, {
      ...baseExec,
      model: {
        limits: { maxRepairs: 0, maxInputTokens: 1000, maxTokens: 100 },
        usage: { currency: 'CNY', amount: 0, metrics: {} },
        streamChainText: vi.fn(),
        context: () => ({
          documents: [],
          media: [],
          profile: {
            id: brandString<StyleProfile['id']>(scope.id),
            scope,
            summary: '意外存在',
            image: { prompt: 'x' },
            video: { prompt: 'y' },
            referenceNotes: [],
            rev: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        }),
      },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_STALE_INPUT' })
    await expect(chains.executeStyleChain({
      ...styleReq,
      intent: { description: '雨夜', current: { id: brandString<StyleProfile['id']>(scope.id), rev: 2 } },
    }, {
      ...baseExec,
      model: {
        limits: { maxRepairs: 0, maxInputTokens: 1000, maxTokens: 100 },
        usage: { currency: 'CNY', amount: 0, metrics: {} },
        streamChainText: vi.fn(),
        context: () => ({ documents: [], media: [] }),
      },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_STALE_INPUT' })
  })

  it('ChainModelStream.context 对越界工作项序号抛出 HUA_CHAIN_INVALID_INPUT', async () => {
    const env = await setup()
    const prepared = await env.quote({
      scope: env.scope, locale: 'zh-Hans', idempotencyKey: 'context-bounds', chain: 'style',
      intent: { description: '雨夜' },
    })
    const stream = new ChainModelStream({
      ctx: env.ctx,
      quote: prepared,
      session: env.session,
      policy: { price: () => rates, inputTokens: () => 600, approval: () => ({ digest: prepared.digest, ...prepared.estimate }) },
      recordUsage: vi.fn(),
    }, chains.newChainRunId(), new AbortController().signal, () => {})
    expect(stream.context(0)).toEqual(prepared.units[0].context)
    expect(() => stream.context(1)).toThrow('HUA_CHAIN_INVALID_INPUT')
  })
})

/** assets_extract 链端到端回放测试：三层提示词组装、有限修复、仅确认项写入真实引用键、同项重放幂等与冲突保护。 */
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import { ToolCallId, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as chains from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import { newCanvasId, newProjectId } from '@hua/ids'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import { createStoryAssets, STORY_ASSET_MIGRATIONS } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import * as usage from '@hua/usage'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const scope = { kind: 'project', id: newProjectId() } as const
const initiator = { author: 'person' } as const
const modelInfo: LlmResolvedModelInfo = { provider: 'mock', id: 'mock-extract', name: 'Mock Extract', inputModalities: ['text'] }
const rates = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
const tokens = { inputTokens: 120, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }

async function* textStream(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: tokens }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function makeRegistry(): chains.ChainRegistry {
  return new chains.ChainRegistry(chains.chainDefinitions.map(definition =>
    definition.key === 'assets_extract'
      ? chains.assetsExtractChain
      : {
        key: definition.key,
        protocols: {
          en: { system: 'sys', output: 'out' },
          'zh-Hans': { system: '系统', output: '输出' },
        },
        execute: async () => ({ status: 'cancelled', usage: { currency: 'CNY', amount: 0, metrics: {} }, diagnostics: [] }),
      }))
}

async function setupHost(options: {
  scriptContent?: string
  locale?: 'zh-Hans' | 'en'
  maxRepairs?: number
  seedAssets?: boolean
  withStyle?: boolean
} = {}) {
  const {
    scriptContent = '夜雨渡口。林晚拎着铜灯走到木栈桥边，少年阿舟正守在旧灯塔下，手里握着一把生锈的铜钥匙。暴雨渐大，渡口青石阶被积水淹没。',
    locale = 'zh-Hans',
    maxRepairs = 2,
    seedAssets = true,
    withStyle = true,
  } = options

  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  database.registerMigrations('story_assets', STORY_ASSET_MIGRATIONS)
  database.registerBackupTable({ table: 'story_assets', entityType: 'story_asset' })
  database.registerBackupTable({ table: 'story_asset_variants', entityType: 'story_asset_variant' })
  database.registerBackupTable({ table: 'story_asset_images', entityType: 'story_asset_image' })

  const media: Parameters<typeof createStoryAssets>[1] = {
    importFile: async () => { throw new Error('测试不导入媒体') },
    importStream: async () => { throw new Error('测试不导入媒体') },
    importUrl: async () => { throw new Error('测试不导入媒体') },
    get: () => undefined,
    open: async () => { throw new Error('测试不读取媒体') },
    ref: () => {},
    unref: () => {},
    restore: () => { throw new Error('测试不恢复媒体') },
    urlFor: () => '',
    registerOwnerKind: () => () => {},
    registerOwnerScope: () => () => {},
    projectAccess: () => false,
  }
  const storyAssets = createStoryAssets(database, media)
  const documents = createFakeDocuments()
  const styleProfiles = createFakeStyleProfiles()
  const promptPacks = createPromptPacksService(database)

  const scriptDoc = documents.create(scope, { kind: 'script', title: '第一集', content: scriptContent, author: 'person' })
  const style = withStyle
    ? styleProfiles.save(scope, { summary: '雨夜冷蓝胶片', image: { prompt: '冷蓝雨夜' }, video: { prompt: '缓慢推镜' } }, null)
    : undefined

  const existing = seedAssets
    ? {
      lin: storyAssets.upsert(scope, { type: 'character', name: '林晚', description: '清瘦，右侧眉尾有痣' }, initiator),
      ferry: storyAssets.upsert(scope, { type: 'scene', name: '渡口', description: '青石阶与木栈桥' }, initiator),
      lantern: storyAssets.upsert(scope, { type: 'prop', name: '铜灯', description: '斑驳旧铜灯' }, initiator),
    }
    : undefined

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
  await mountAgentLoopTestHarness(ctx)

  const sessionId = SessionId(`assets-extract-${newProjectId()}`)
  const handle = await ctx.agents.create({ sessionId, agentOptions: { provider: 'mock', model: 'mock-extract' } })
  const { session } = handle.agent

  let doneResolver = Promise.withResolvers<undefined>()
  const start = vi.fn((spec: JobSpec) => {
    const id = brandString<JobId>(`job-${newProjectId()}`)
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => { doneResolver.resolve(undefined) })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)

  const registry = makeRegistry()
  const services: chains.ChainInputServices = {
    documents,
    storyAssets,
    styleProfiles,
    promptPacks,
    generation: {
      spec: key => ({
        key,
        kind: 'video',
        displayName: '视频',
        apiFormats: [],
        capabilities: { outputKind: 'video' },
        pricing: { currency: 'CNY' },
      }),
    },
    chains: { get: vi.fn(), outcome: vi.fn() },
    readMedia: vi.fn(async () => []),
  }

  const canvasId = newCanvasId()
  ctx.provide('canvas', {
    canvasForSession: () => canvasId,
    get: () => ({ id: canvasId, sessionId, projectId: scope.id }),
  })
  ctx.provide('documents', documents)
  ctx.provide('styleProfiles', styleProfiles)
  ctx.provide('storyAssets', storyAssets)
  ctx.provide('generation', services.generation)
  ctx.provide('promptPacks', promptPacks)
  ctx.provide('connections', { sourceFor: () => 'byok' })
  await ctx.plugin(usage)
  await ctx.plugin(chains, { routes: [{
    provider: modelInfo.provider, model: modelInfo.id, price: rates, messageOverheadTokens: 10,
    limits: { maxRepairs, maxInputTokens: 128000, maxTokens: 4000 },
  }] })

  const targets: chains.ChainTargets = {
    documents,
    storyAssets,
    styleProfiles,
    generation: services.generation,
    resolveBinding: () => undefined,
    insertPlan: () => { throw new Error('不应调用 insertPlan') },
  }

  const request: chains.ChainRequest<'assets_extract'> = {
    scope,
    locale,
    idempotencyKey: `extract-${newProjectId()}`,
    chain: 'assets_extract',
    intent: {
      script: { documentId: scriptDoc.id, version: 1 },
      assets: {},
      ...(style && { style: { id: style.id, rev: style.rev } }),
    },
  }

  const protocols = registry.resolve('assets_extract', locale).protocols
  const limits = { maxRepairs, maxInputTokens: 20_000, maxTokens: 4_000 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn(() => 1_000)
  const quote = await chains.prepareChainQuote({ request, initiator }, {
    protocols,
    signal: new AbortController().signal,
    session,
    services,
    model: modelInfo,
    limits,
    price,
    inputTokens,
  })

  const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => ({ digest: quote.digest, ...quote.estimate }))
  const recordUsage = vi.fn()
  const store = ctx.chainStore
  const appliedEvents: chains.ChainAppliedEvent[] = []
  ctx.on('hua/chains/applied', event => { appliedEvents.push(event) })

  const appHost: chains.ChainApplicationHost = {
    authorize: () => {},
    targets,
    context: () => quote.units[0].context,
    verify: () => undefined,
  }

  const runExtraction = async (responses: readonly string[]) => {
    doneResolver = Promise.withResolvers<undefined>()
    const queue = [...responses]
    const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => {
      const next = queue.shift()
      if (next === undefined) throw new Error('模型录制响应耗尽')
      return textStream(next)
    })
    const run = ctx.chainJobs.run(quote.input, {
      registry,
      sessionId: session.id,
      currency: rates.currency,
      model: { ctx, quote, session, policy: { price, inputTokens, approval }, recordUsage },
    })
    await doneResolver.promise
    return { run, stream }
  }

  return {
    ctx,
    database,
    path,
    session,
    store,
    documents,
    storyAssets,
    styleProfiles,
    scriptDoc,
    existing,
    quote,
    request,
    appHost,
    appliedEvents,
    recordUsage,
    runExtraction,
    runProviderExtraction: async (output: string) => {
      const callId = ToolCallId('extract')
      vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue(modelInfo)
      vi.spyOn(ctx.llm, 'stream').mockImplementation(() => textStream(output))
      const spend = await ctx.chainSpend.prepareSpend(request, handle.agent, { callId, rootCallId: callId }, new AbortController().signal)
      const run = spend.dispatch(spend.digest)
      await doneResolver.promise
      const result = ctx.chains.outcome(run.id)
      if (result?.status !== 'succeeded' || result.candidate.chain !== 'assets_extract') throw new Error('提取未成功')
      const { items } = result.candidate
      return (name: string) => {
        const item = items.find(entry => entry.input.name === name)
        if (!item) throw new Error('缺少候选 ' + name)
        return ctx.chains.apply(run.id, { kind: 'asset', itemId: item.itemId }, initiator)
      }
    },
  }
}

describe('assets_extract 链运行与逐项确认回放', () => {
  it('正式 provider 从空清单依次确认两个新增项，重放第一项只返回原回执', async () => {
    const { ctx, storyAssets, runProviderExtraction } = await setupHost({ seedAssets: false, scriptContent: '小船靠近房子。' })
    const apply = await runProviderExtraction(JSON.stringify({ assets: [
      { ref: 'boat', assetType: 'prop', name: '小船', description: '木船', evidence: '小船' },
      { ref: 'house', assetType: 'scene', name: '房子', description: '木屋', evidence: '房子' },
    ] }))
    const writes = vi.spyOn(storyAssets, 'upsert')
    const boat = apply('小船')
    const house = apply('房子')
    expect(apply('小船')).toEqual(boat)
    expect(writes).toHaveBeenCalledTimes(2)
    expect(ctx.chains.outcome(boat.runId)?.receipts).toEqual([boat, house])
  })

  it.each(['资产', '剧本', '风格'])('正式 provider 确认首项后，第二项的%s变更仍阻止写入', async change => {
    const { ctx, existing, documents, scriptDoc, styleProfiles, storyAssets, runProviderExtraction } = await setupHost()
    const ferry = existing!.ferry
    const apply = await runProviderExtraction(JSON.stringify({ assets: [
      { ref: 'key', assetType: 'prop', name: '铜钥匙', description: '旧钥匙', evidence: '铜钥匙' },
      { ref: ferry.refKey, assetType: 'scene', name: '渡口', description: '积水淹没石阶', evidence: '夜雨渡口。' },
    ] }))
    const first = apply('铜钥匙')
    if (change === '资产') {
      storyAssets.upsert(scope, { id: ferry.id, name: '渡口', type: 'scene', description: '人工修改' }, initiator)
    } else if (change === '剧本') {
      documents.save(scriptDoc.id, '新剧本', { expectedVersion: 1, author: 'person', basisRefs: [] })
    } else {
      styleProfiles.save(scope, { summary: '日出', image: { prompt: '暖色' }, video: { prompt: '远景' } }, 1)
    }
    const writes = vi.spyOn(storyAssets, 'upsert')
    expect(() => apply('渡口')).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(apply('铜钥匙')).toEqual(first)
    expect(writes).not.toHaveBeenCalled()
    expect(ctx.chains.outcome(first.runId)?.receipts).toEqual([first])
  })

  it('返回角色、场景、道具差异及依据，仅确认项写入真实引用键且同项重放不重复创建', async () => {
    const { session, store, storyAssets, existing, appHost, appliedEvents, runExtraction } = await setupHost()
    const lin = existing!.lin
    const ferry = existing!.ferry
    const lantern = existing!.lantern

    const modelOutput = JSON.stringify({
      assets: [
        // 原文出场但无变化，不应出现在待确认差异中
        {
          ref: lin.refKey,
          assetType: 'character',
          name: '林晚',
          description: '清瘦，右侧眉尾有痣',
          evidence: '林晚拎着铜灯走到木栈桥边。',
        },
        // 已有场景更新描述并新增派生状态
        {
          ref: ferry.refKey,
          assetType: 'scene',
          name: '渡口',
          description: '夜雨中的青石阶与木栈桥，雨水漫过石阶',
          evidence: '夜雨渡口……暴雨渐大，渡口青石阶被积水淹没。',
          states: [
            { key: 'flooded', title: '暴雨漫阶', inheritsFrom: 'base', excerpt: '渡口青石阶被积水淹没。' },
          ],
        },
        // 已有道具更新描述（故意不确认）
        {
          ref: lantern.refKey,
          assetType: 'prop',
          name: '铜灯',
          description: '在雨夜中亮起暖黄火光的斑驳旧铜灯',
          evidence: '林晚拎着铜灯走到木栈桥边。',
        },
        // 新角色（确认）
        {
          ref: 'local_zhou',
          assetType: 'character',
          name: '阿舟',
          description: '守在旧灯塔下的少年',
          evidence: '少年阿舟正守在旧灯塔下。',
        },
        // 新场景（不确认）
        {
          ref: 'local_lighthouse',
          assetType: 'scene',
          name: '旧灯塔',
          description: '渡口尽头荒废的石砌灯塔',
          evidence: '少年阿舟正守在旧灯塔下。',
        },
        // 新道具（不确认）
        {
          ref: 'local_key',
          assetType: 'prop',
          name: '铜钥匙',
          description: '生锈的铜钥匙',
          evidence: '手里握着一把生锈的铜钥匙。',
        },
      ],
      unresolved: ['远处来船上的人影身份未明'],
    })

    const { run, stream } = await runExtraction([modelOutput])
    expect(stream).toHaveBeenCalledOnce()

    // 验证 Session 记录了完整三层提示词与冻结的剧本/AST 清单/风格
    const snapshots = await chains.readChainInputSnapshots(session)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.request.system).toContain('你是 Hua 的故事分析师')
    expect(snapshots[0]!.request.system).toContain('从剧本到参考图的决策顺序')
    expect(snapshots[0]!.request.system).toContain('## 输出协议')
    const userPayload = JSON.stringify(snapshots[0]!.request.messages[0])
    expect(userPayload).toContain(ferry.refKey)
    expect(userPayload).toContain('旧灯塔')
    expect(userPayload).toContain('雨夜冷蓝胶片')

    // 终态为成功，仅含差异项（不含未变的林晚），确认前 AST 零写入
    const outcome = store.outcome(run.id)
    expect(outcome?.status).toBe('succeeded')
    if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'assets_extract') return
    expect(outcome.diagnostics).toEqual([{ code: 'ASSET_UNRESOLVED', message: '远处来船上的人影身份未明' }])
    expect(outcome.candidate.items.map(item => [item.input.type, item.input.name, Boolean(item.input.createOnly)])).toEqual([
      ['scene', '渡口', false],
      ['prop', '铜灯', false],
      ['character', '阿舟', true],
      ['scene', '旧灯塔', true],
      ['prop', '铜钥匙', true],
    ])
    for (const item of outcome.candidate.items) {
      expect(item.evidence.trim().length).toBeGreaterThan(0)
    }
    expect(storyAssets.list(scope)).toHaveLength(3)
    expect(storyAssets.get(ferry.id).description).toBe('青石阶与木栈桥')

    // 整体确认必须被拒绝（资产只能逐项确认）
    expect(() => chains.applyStoredCandidate(store, appHost, run.id, { kind: 'all' }, initiator))
      .toThrow(expect.objectContaining({ name: 'ChainError', code: 'HUA_CHAIN_INVALID_INPUT' }))

    // 仅确认「阿舟」（新增）与「渡口」（更新）
    const ferryItem = outcome.candidate.items.find(item => item.input.name === '渡口')!
    const zhouItem = outcome.candidate.items.find(item => item.input.name === '阿舟')!
    const upsertSpy = vi.spyOn(storyAssets, 'upsert')

    const zhouReceipt = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: zhouItem.itemId }, initiator)
    expect(zhouReceipt.kind).toBe('asset')
    if (zhouReceipt.kind !== 'asset') return
    const createdZhou = storyAssets.get(zhouReceipt.assetId)
    expect(createdZhou.name).toBe('阿舟')
    expect(createdZhou.type).toBe('character')
    expect(createdZhou.refKey).toMatch(/^char_/)
    expect(zhouReceipt.refKey).toBe(createdZhou.refKey)
    expect(zhouReceipt.refKey).not.toBe('local_zhou')

    const ferryReceipt = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: ferryItem.itemId }, initiator)
    expect(ferryReceipt).toEqual({
      kind: 'asset',
      runId: run.id,
      itemId: ferryItem.itemId,
      assetId: ferry.id,
      refKey: ferry.refKey,
    })
    const updatedFerry = storyAssets.get(ferry.id)
    expect(updatedFerry.description).toBe('夜雨中的青石阶与木栈桥，雨水漫过石阶')
    expect(updatedFerry.variants.find(variant => variant.stateKey === 'flooded')).toMatchObject({
      title: '暴雨漫阶',
      inheritsFromVariantId: ferry.defaultVariantId,
    })

    // 未确认项绝对未写入 AST
    const allNames = storyAssets.list(scope).map(asset => asset.name)
    expect(allNames).toEqual(['林晚', '渡口', '铜灯', '阿舟'])
    expect(storyAssets.get(lantern.id).description).toBe('斑驳旧铜灯')
    expect(upsertSpy).toHaveBeenCalledTimes(2)

    // 同项重放：返回完全相同的原回执，不再次写入、不重复创建
    const replayZhou = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: zhouItem.itemId }, initiator)
    const replayFerry = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: ferryItem.itemId }, initiator)
    expect(replayZhou).toEqual(zhouReceipt)
    expect(replayFerry).toEqual(ferryReceipt)
    expect(upsertSpy).toHaveBeenCalledTimes(2)
    expect(storyAssets.list(scope)).toHaveLength(4)
    expect(store.outcome(run.id)?.receipts).toEqual([zhouReceipt, ferryReceipt])
    expect(appliedEvents).toHaveLength(2)
  })

  it('格式与缺少依据的语义错误通过有限修复循环修正后成功并可确认写入', async () => {
    const { session, store, storyAssets, appHost, runExtraction } = await setupHost({ seedAssets: false, withStyle: false, maxRepairs: 2 })

    const invalidJson = '{"assets": ['
    const missingEvidence = JSON.stringify({
      assets: [{ ref: 'p1', assetType: 'prop', name: '铜钥匙', description: '生锈铜钥匙' }],
    })
    const repaired = JSON.stringify({
      assets: [{ ref: 'p1', assetType: 'prop', name: '铜钥匙', description: '生锈铜钥匙', evidence: '手里握着一把生锈的铜钥匙。' }],
    })

    const { run, stream } = await runExtraction([invalidJson, missingEvidence, repaired])
    expect(stream).toHaveBeenCalledTimes(3)

    const snapshots = await chains.readChainInputSnapshots(session)
    expect(snapshots).toHaveLength(3)
    expect(snapshots[1]!.attempt).toBe(2)
    expect(snapshots[2]!.attempt).toBe(3)
    expect(JSON.stringify(snapshots[2]!.request.messages.at(-1))).toContain('assets.0.evidence')

    const outcome = store.outcome(run.id)
    expect(outcome?.status).toBe('succeeded')
    if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'assets_extract') return
    expect(outcome.usage.metrics.calls).toBe(3)
    expect(outcome.candidate.items).toHaveLength(1)

    const receipt = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: outcome.candidate.items[0]!.itemId }, initiator)
    expect(receipt.kind).toBe('asset')
    if (receipt.kind === 'asset') {
      expect(storyAssets.get(receipt.assetId).refKey).toBe(receipt.refKey)
    }
  })

  it('修复次数耗尽后失败落盘，AST 零写入', async () => {
    const { store, storyAssets, runExtraction } = await setupHost({ seedAssets: false, withStyle: false, maxRepairs: 1 })
    const bad = JSON.stringify({
      assets: [{ ref: 'p1', assetType: 'prop', name: '铜钥匙', description: '生锈铜钥匙' }],
    })

    const { run, stream } = await runExtraction([bad, bad])
    expect(stream).toHaveBeenCalledTimes(2)
    const failedOutcome = store.outcome(run.id)
    expect(failedOutcome?.status).toBe('failed')
    if (failedOutcome?.status !== 'failed') return
    expect(failedOutcome.errorCode).toBe('HUA_CHAIN_OUTPUT_INVALID')
    expect(failedOutcome.diagnostics.map(item => item.code)).toEqual(
      expect.arrayContaining(['MISSING_EVIDENCE', 'REPAIR_EXHAUSTED']),
    )
    expect(storyAssets.list(scope)).toEqual([])
  })

  it('已有资产被人工修改时仅拒绝对应更新项，其他独立新增项仍可确认；同名新建冲突释放占位', async () => {
    const { store, storyAssets, existing, appHost, runExtraction } = await setupHost()
    const ferry = existing!.ferry

    const { run } = await runExtraction([JSON.stringify({
      assets: [
        {
          ref: ferry.refKey,
          assetType: 'scene',
          name: '渡口',
          description: '模型建议的新渡口描述',
          evidence: '夜雨渡口。',
        },
        {
          ref: 'new_zhou',
          assetType: 'character',
          name: '阿舟',
          description: '守灯少年',
          evidence: '少年阿舟正守在旧灯塔下。',
        },
        {
          ref: 'new_key',
          assetType: 'prop',
          name: '铜钥匙',
          description: '老铜钥匙',
          evidence: '手里握着一把生锈的铜钥匙。',
        },
      ],
    })])

    const outcome = store.outcome(run.id)
    expect(outcome?.status).toBe('succeeded')
    if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'assets_extract') return
    const ferryItem = outcome.candidate.items.find(item => item.input.name === '渡口')!
    const zhouItem = outcome.candidate.items.find(item => item.input.name === '阿舟')!
    const keyItem = outcome.candidate.items.find(item => item.input.name === '铜钥匙')!

    // 确认前人工修改了渡口并手动新建了同名铜钥匙
    storyAssets.upsert(scope, { id: ferry.id, type: 'scene', name: '渡口', description: '人工精修版渡口' }, initiator)
    const manualKey = storyAssets.upsert(scope, { type: 'prop', name: '铜钥匙', description: '人工新建版钥匙' }, initiator)

    expect(() => chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: ferryItem.itemId }, initiator))
      .toThrow(expect.objectContaining({ name: 'ChainError', code: 'HUA_CHAIN_STALE_INPUT' }))
    expect(storyAssets.get(ferry.id).description).toBe('人工精修版渡口')

    expect(() => chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: keyItem.itemId }, initiator))
      .toThrow(expect.objectContaining({ name: 'AssetError', code: 'HUA_ASSET_CONFLICT' }))
    expect(storyAssets.get(manualKey.id).description).toBe('人工新建版钥匙')
    // 写前冲突须释放 pending 占位，消除冲突后可重试同项并写入成功
    expect(store.pendingApplications(run.id)).toEqual([])
    storyAssets.delete(manualKey.id)
    const retriedKey = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: keyItem.itemId }, initiator)
    expect(retriedKey.kind).toBe('asset')
    if (retriedKey.kind === 'asset') {
      expect(storyAssets.get(retriedKey.assetId).refKey).toBe(retriedKey.refKey)
    }

    // 独立的新增项「阿舟」不受上述冲突影响，仍可正常确认并写入 AST
    const zhouReceipt = chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: zhouItem.itemId }, initiator)
    expect(zhouReceipt.kind).toBe('asset')
    if (zhouReceipt.kind === 'asset') {
      expect(storyAssets.get(zhouReceipt.assetId).refKey).toBe(zhouReceipt.refKey)
    }
  })

  it('剧本升版后拒绝确认；英文无差异返回空列表与提示诊断；空白剧本在模型调用前报错', async () => {
    const enHost = await setupHost({ locale: 'en', seedAssets: false, withStyle: false })
    const { run: emptyRun } = await enHost.runExtraction([JSON.stringify({ assets: [], unresolved: [] })])
    const enOutcome = enHost.store.outcome(emptyRun.id)
    expect(enOutcome?.status).toBe('succeeded')
    if (enOutcome?.status !== 'succeeded' || enOutcome.candidate.chain !== 'assets_extract') return
    expect(enOutcome.candidate.items).toEqual([])
    expect(enOutcome.diagnostics).toHaveLength(1)
    expect(enOutcome.diagnostics[0]?.code).toBe('ASSET_NO_CHANGES')
    expect(enOutcome.diagnostics[0]?.message).toContain('No new or updated')

    const staleHost = await setupHost({ seedAssets: false, withStyle: false })
    const { run: staleRun } = await staleHost.runExtraction([JSON.stringify({
      assets: [{ ref: 'k', assetType: 'prop', name: '铜钥匙', description: '旧钥匙', evidence: '铜钥匙' }],
    })])
    const staleOutcome = staleHost.store.outcome(staleRun.id)
    expect(staleOutcome?.status).toBe('succeeded')
    if (staleOutcome?.status !== 'succeeded' || staleOutcome.candidate.chain !== 'assets_extract') return
    const staleItem = staleOutcome.candidate.items[0]
    expect(staleItem).toBeDefined()
    if (!staleItem) return
    staleHost.documents.save(staleHost.scriptDoc.id, '改稿后的剧本', { expectedVersion: 1, author: 'person', basisRefs: [] })
    expect(() => chains.applyStoredCandidate(staleHost.store, staleHost.appHost, staleRun.id, {
      kind: 'asset', itemId: staleItem.itemId,
    }, initiator)).toThrow(expect.objectContaining({ name: 'ChainError', code: 'HUA_CHAIN_STALE_INPUT' }))
    expect(staleHost.storyAssets.list(scope)).toEqual([])

    const blankHost = await setupHost({ scriptContent: '   \n\t  ', seedAssets: false, withStyle: false })
    const { run: blankRun, stream: blankStream } = await blankHost.runExtraction([])
    expect(blankStream).not.toHaveBeenCalled()
    expect(blankHost.store.outcome(blankRun.id)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_INVALID_INPUT',
    })
  })

  it('资产写入后回执提交中断，重启后从持久化回执补记且不重复创建资产', async () => {
    const { database, path, store, storyAssets, appHost, runExtraction } = await setupHost({ seedAssets: false, withStyle: false })
    const { run } = await runExtraction([JSON.stringify({
      assets: [{ ref: 'char_new', assetType: 'character', name: '阿舟', description: '守灯少年', evidence: '少年阿舟正守在旧灯塔下。' }],
    })])
    const outcome = store.outcome(run.id)
    if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'assets_extract') throw new Error('预期成功')
    const item = outcome.candidate.items[0]!

    database.transaction(db => {
      db.exec("CREATE TRIGGER refuse_asset_receipt BEFORE UPDATE OF receipt_json ON chain_applications BEGIN SELECT RAISE(ABORT, 'crash'); END")
    })
    expect(() => chains.applyStoredCandidate(store, appHost, run.id, { kind: 'asset', itemId: item.itemId }, initiator))
      .toThrow(expect.objectContaining({ name: 'ChainError', code: 'HUA_CHAIN_OUTCOME_UNKNOWN' }))
    expect(storyAssets.list(scope)).toHaveLength(1)
    const created = storyAssets.list(scope)[0]!

    database.transaction(db => { db.exec('DROP TRIGGER refuse_asset_receipt') })
    database.close()

    const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
    onTestFinished(() => { reopened.close() })
    reopened.registerMigrations('chains', chains.CHAIN_MIGRATIONS)
    const restoredStore = new chains.ChainStore(reopened)
    const recovered = chains.recoverStoredApplications(restoredStore, appHost, run.id)
    expect(recovered).toEqual([{
      kind: 'asset',
      runId: run.id,
      itemId: item.itemId,
      assetId: created.id,
      refKey: created.refKey,
    }])

    // 恢复后再重放同一项直接返回原回执，不重复创建
    const replay = chains.applyStoredCandidate(restoredStore, appHost, run.id, { kind: 'asset', itemId: item.itemId }, initiator)
    expect(replay).toEqual(recovered[0])
    expect(restoredStore.pendingApplications(run.id)).toEqual([])
  })

  it('执行器拒绝错误链键或缺失已审批模型流', async () => {
    const execution: chains.ChainExecution = {
      runId: chains.newChainRunId(),
      signal: new AbortController().signal,
      protocols: chains.assetsExtractProtocols['zh-Hans'],
      progress: () => {},
    }
    await expect(chains.executeAssetsExtractChain({
      scope,
      locale: 'zh-Hans',
      idempotencyKey: 'wrong-chain',
      chain: 'style',
      intent: { description: '雨夜' },
    }, execution)).rejects.toMatchObject({ name: 'ChainError', code: 'HUA_CHAIN_INVALID_INPUT' })

    const { request } = await setupHost({ seedAssets: false, withStyle: false })
    await expect(chains.executeAssetsExtractChain(request, execution))
      .rejects.toMatchObject({ name: 'ChainError', code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
  })
})

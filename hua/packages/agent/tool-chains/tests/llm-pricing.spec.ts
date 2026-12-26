/** 产品 profile（无 mock routes）装配测试与真实对话模型计价、覆盖、报价失效及边界测试。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  provideWorkingDirectoryFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JobId, type JobHooks, type JobSpec } from '@deepseek-ai/dsh-jobs'
import { LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval, { type ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import * as chains from '@hua/chains'
import * as connections from '@hua/connections'
import type { ModelKey } from '@hua/contracts'
import * as db from '@hua/db'
import * as documents from '@hua/documents'
import { newNodeId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import * as playbooks from '@hua/playbooks'
import * as policy from '@hua/policy'
import * as promptPacks from '@hua/prompt-packs'
import * as storyAssets from '@hua/story-assets'
import * as styleProfiles from '@hua/style-profiles'
import * as usage from '@hua/usage'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as toolChains from '../src/index.ts'

function loadPatch(relPath: string) {
  return loadOverlayPatches('hua-llm-price-assembly', fileURLToPath(new URL('../../../../../' + relPath, import.meta.url)))
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

class LimitTestAdapter extends LlmAdapter {
  constructor(private readonly resolver: (provider: string, model: string) => LlmResolvedModelInfo) {
    super()
  }

  override async resolveModel(provider: string, model: string) {
    return this.resolver(provider, model)
  }

  async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: '# 第一场\n渡口。' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '# 第一场\n渡口。' } }
    yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function createProductChainsAssembly() {
  const entries = composeEntries([
    loadPatch('packages/bundle/base/cordis.patch.yml'),
    loadPatch('packages/bundle/web-app/cordis.patch.yml'),
    loadPatch('hua/bundle/hua-base/cordis.patch.yml'),
  ])
  const chainsEntry = entries.find(row => row.id === 'hua-chains')
  const referenceEntry = entries.find(row => row.id === 'hua-reference-host')
  const policyEntry = entries.find(row => row.id === 'hua-policy')
  expect(chainsEntry?.config).toEqual({ routes: [] })
  expect(referenceEntry?.config).toEqual({ routes: [] })

  const home = await mkdtemp(join(tmpdir(), 'hua-price-assembly-'))
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })

  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, home)
  await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin(TokenMeter)
  await ctx.plugin(Approval)
  await ctx.plugin(db)
  ctx.provide('credentials', {
    resolve: async () => ({ source: 'keychain', value: 'fake-api-key' }),
    describe: async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••key' }),
  })
  ctx.provide('ffmpeg', {
    resolve: vi.fn(),
    probe: async () => ({ format: { duration: '4', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }),
    run: async () => 'frame:0 pts:0 pts_time:0\nref=1',
  })
  await ctx.plugin(media)
  vi.spyOn(ctx.mediaDerive, 'probe').mockResolvedValue({
    mime: 'video/mp4', durationMs: 4_000, fps: null, width: 64, height: 32, hasAudio: false,
  })
  function derive<R extends media.DeriveRequest>(id: MediaObjectId, req: R): Promise<Extract<media.MediaDerivative, { kind: R['kind'] }>>
  async function derive(id: MediaObjectId, req: media.DeriveRequest): Promise<media.MediaDerivative> {
    if (req.kind !== 'frames' || !('timesMs' in req)) throw new Error('unexpected derive request')
    const frames = req.timesMs.map(timeMs => {
      const bytes = Buffer.from(`frame-${timeMs}`)
      return { timeMs, bytes, sha256: digest(bytes) }
    })
    return {
      id: z.uuidv7().brand<'DerivationId'>().parse(uuidv7()),
      kind: 'frames',
      mediaId: id,
      frames,
      durationMs: 4_000,
      width: 64,
      height: 32,
      sha256: digest(Buffer.concat(frames.map(f => f.bytes))),
    }
  }
  vi.spyOn(ctx.mediaDerive, 'derive').mockImplementation(derive)
  ctx.provide('attachments', {
    imageLimits: {
      maxImagesPerMessage: 16, maxImageBytes: 65_536, maxMessageImageBytes: 262_144,
      maxImageDimension: 2_048, maxImagePixels: 4_000_000, mediaTypes: ['image/png'],
    },
    saveImages: async (images: readonly { readonly data: Uint8Array }[]) => images.map(({ data }) => ({
      attachmentId: AttachmentId('sha256:' + digest(data)),
      width: 64, height: 32, mediaType: 'image/png', bytes: data.length,
    })),
  })

  await ctx.plugin(kit)
  await ctx.plugin(usage)
  // Increase session budget slightly so multi-chain runs in one test do not trip the $1 session cap,
  // while keeping hua-chains' exact product `{ routes: [] }` configuration untouched.
  const basePolicyConfig = (policyEntry?.config ?? {}) as Record<string, unknown>
  await ctx.plugin(policy, {
    ...basePolicyConfig,
    sessionBudget: { USD: 5, CNY: 50 },
  })
  await ctx.plugin(documents)
  await ctx.plugin(canvas)
  await ctx.plugin(storyAssets)
  await ctx.plugin(styleProfiles)
  ctx.provide('generation', {
    spec: (key: ModelKey) => ({
      key,
      kind: 'video' as const,
      displayName: '视频模型',
      apiFormats: [],
      capabilities: { outputKind: 'video' as const },
      pricing: { currency: 'USD' },
    }),
  })
  await ctx.plugin(promptPacks)
  await ctx.plugin(connections)
  await ctx.plugin(PiAi, {
    providers: {
      openai: { apiKeyEnv: 'OPENAI_API_KEY' },
      deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
      nvidia: { apiKeyEnv: 'NVIDIA_API_KEY' },
      local: {
        apiKeyEnv: 'LOCAL_API_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:11434/v1',
        models: [{ id: 'unknown-chat', contextWindow: 32_768, maxTokens: 4_096 }],
      },
    },
  })

  const jobs: JobHooks[] = []
  const startJob = vi.fn((spec: JobSpec) => {
    const id = JobId(`${spec.kind}-${jobs.length}`)
    jobs.push(spec.run({ id, append: vi.fn(), updateProgress: vi.fn() }))
    return id
  })
  ctx.provide('jobs', { start: startJob, kill: vi.fn(), list: () => [], events: { subscribe: vi.fn() } })

  // Mount @hua/chains with the exact product profile config (`{ routes: [] }`, NO mock routes!).
  await ctx.plugin(chains, chainsEntry?.config as object)
  await ctx.plugin(playbooks)
  await mountAgentLoopTestHarness(ctx)
  ctx.on('session/flush', () => {})

  const replyText = { current: '# 第一场 雨夜渡口\n\n阿海提灯走上栈桥。' }
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* () {
    const text = replyText.current
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 60 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })

  const openSession = async (id: string, modelSelection: { provider: string; model: string }) => {
    const { agent } = await ctx.agents.create({
      sessionId: SessionId(id),
      agentOptions: modelSelection,
      setup: async scoped => {
        await scoped.plugin(toolChains)
      },
    })
    const createdCanvas = ctx.canvas.create({ title: `画布-${id}` })
    ctx.canvas.bindSession(createdCanvas.id, agent.session.id)
    return { agent, canvasId: createdCanvas.id }
  }

  let seq = 0
  const invokeTool = (agent: Awaited<ReturnType<typeof openSession>>['agent'], name: string, args: object) =>
    executeModelToolFixture(ctx, {
      agent,
      name,
      arguments: args,
      callId: ToolCallId(`call-${++seq}`),
      signal: new AbortController().signal,
    })

  const connectionsRemote: unknown = ctx.get('connectionsRemote')
  if (!(connectionsRemote instanceof connections.ConnectionsRemoteController)) {
    throw new Error('Expected ConnectionsRemoteController to be mounted')
  }

  return { ctx, home, jobs, stream, replyText, openSession, invokeTool, connectionsRemote }
}

describe('product profile LLM pricing & limits resolution without static routes', () => {
  it('会话创作缺价时仍运行，记录 token 并区分未知费用与免费', async () => {
    const { ctx, jobs, openSession } = await createProductChainsAssembly()
    const { agent, canvasId } = await openSession('unpriced', { provider: 'local', model: 'unknown-chat' })
    const callId = ToolCallId('create')
    const run = await ctx.chainSpend.run({
      scope: { kind: 'canvas', id: canvasId }, chain: 'screenplay', locale: 'zh-Hans', idempotencyKey: callId,
      intent: { instruction: '写开场', target: { kind: 'create', title: '开场' } },
    }, agent, { callId, rootCallId: callId }, new AbortController().signal)
    await jobs.at(-1)?.done
    expect(ctx.chains.outcome(run.id)).toMatchObject({
      status: 'succeeded',
      usage: { currency: 'unknown', metrics: { inputTokens: 120, outputTokens: 60, unpriced: 1 } },
    })
  })

  it('estimates non-zero USD cost, approves, and executes screenplay, style, watch chains, and playbooks on built-in catalog models', async () => {
    const { ctx, home, jobs, replyText, openSession, invokeTool } = await createProductChainsAssembly()
    const { agent, canvasId } = await openSession('builtin-gpt4o', { provider: 'openai', model: 'gpt-4o' })

    const approvalRequests: ApprovalRequest[] = []
    vi.spyOn(ctx.approval, 'request').mockImplementation(async req => {
      approvalRequests.push(req)
      return 'allowed-once'
    })

    // 1. chain_run screenplay -> non-zero built-in USD estimate, approved, and runs through fake transport.
    const screenplayRes = await invokeTool(agent, 'chain_run', {
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'builtin-screenplay-1',
      intent: {
        instruction: '写一场雨夜渡口重逢戏',
        target: { kind: 'create', title: '第一集剧本' },
      },
    })
    expect(screenplayRes.isError, JSON.stringify(screenplayRes)).toBe(false)
    const screenplayMeta = z.object({
      runId: z.string(),
      estimate: z.object({ amount: z.number(), currency: z.string() }),
    }).parse(screenplayRes.value)
    expect(screenplayMeta.estimate.currency).toBe('USD')
    expect(screenplayMeta.estimate.amount).toBeGreaterThan(0)
    expect(approvalRequests).toHaveLength(1)
    await jobs.at(-1)?.done
    expect(ctx.chains.outcome(brandString<chains.ChainRunId>(screenplayMeta.runId))?.status).toBe('succeeded')

    // 2. chain_run style on deepseek/deepseek-flash -> non-zero built-in USD estimate and succeeds.
    const dsSession = await openSession('builtin-deepseek', { provider: 'deepseek', model: 'deepseek-flash' })
    replyText.current = JSON.stringify({
      summary: '冷青霓虹雨夜',
      image: { prompt: 'cold cyan rain' },
      video: { prompt: 'slow tracking shot' },
      referenceNotes: ['高反差街灯倒影'],
    })
    const styleRes = await invokeTool(dsSession.agent, 'chain_run', {
      chain: 'style',
      locale: 'zh-Hans',
      idempotencyKey: 'builtin-style-1',
      intent: { description: '赛博雨夜高对比电影感' },
    })
    expect(styleRes.isError, JSON.stringify(styleRes)).toBe(false)
    const styleMeta = z.object({
      runId: z.string(),
      estimate: z.object({ amount: z.number(), currency: z.string() }),
    }).parse(styleRes.value)
    expect(styleMeta.estimate.currency).toBe('USD')
    expect(styleMeta.estimate.amount).toBeGreaterThan(0)
    await jobs.at(-1)?.done
    expect(ctx.chains.outcome(brandString<chains.ChainRunId>(styleMeta.runId))?.status).toBe('succeeded')

    // 3. chain_run watch (vision chain) using built-in vision capability + validated default frame sampling.
    const videoFile = join(home, 'watch.mp4')
    await writeFile(videoFile, '0000ftypmp42watch')
    const importedVideo = await ctx.mediaStore.importFile(videoFile, { purpose: 'upload' })
    vi.spyOn(ctx.canvas, 'read').mockImplementation(id => ({
      id,
      seq: 1,
      edges: [],
      nodes: id === canvasId ? [{
        id: newNodeId(),
        createdBy: 'person',
        frame: { position: { x: 0, y: 0 } },
        data: {
          nodeType: 'local_upload',
          title: '样片',
          media: { kind: 'video', mimeType: 'video/mp4', mediaObjectId: importedVideo.id },
        },
      }] : [],
    }))
    replyText.current = JSON.stringify({
      observation: '雨夜栈桥有人提灯走近',
      matches: ['雨夜环境一致'],
      differences: [],
      unknowns: [],
    })
    const watchRes = await invokeTool(agent, 'chain_run', {
      chain: 'watch',
      locale: 'zh-Hans',
      idempotencyKey: 'builtin-watch-1',
      intent: {
        segments: [{ mediaId: importedVideo.id, fromMs: 0, toMs: 2_000 }],
      },
    })
    expect(watchRes.isError, JSON.stringify(watchRes)).toBe(false)
    const watchMeta = z.object({
      runId: z.string(),
      estimate: z.object({ amount: z.number(), currency: z.string() }),
    }).parse(watchRes.value)
    expect(watchMeta.estimate.amount).toBeGreaterThan(0)
    await jobs.at(-1)?.done
    expect(ctx.chains.outcome(brandString<chains.ChainRunId>(watchMeta.runId))?.status).toBe('succeeded')

    // 4. Playbooks workbench synchronous estimate & run without static routes.
    const pbScope = { kind: 'canvas', id: dsSession.canvasId } as const
    const stageId = brandString<playbooks.StageId>('draft')
    const stepId = brandString<playbooks.StepId>('write')
    const method = ctx.playbooks.publish(pbScope, {
      name: '单集剧本',
      formatVersion: 1,
      language: 'zh-Hans',
      delivery: { stageId, stepId },
      stages: [{
        id: stageId,
        title: '初稿',
        steps: [{ id: stepId, title: '写剧本', instruction: '写成完整剧本', scope: 'series', context: [{ kind: 'source' }] }],
      }],
    })
    const srcDoc = ctx.documents.create(pbScope, { kind: 'text', title: '大纲', content: '渡口等船。', author: 'person' })
    const script = ctx.playbooks.create(pbScope, {
      title: '渡口',
      methodId: method.id,
      source: { documentId: srcDoc.id, version: 1 },
      episodes: [{ episode: 1, title: '第一集' }],
    })
    const pbQuote = ctx.playbooks.estimate({
      scriptId: script.id,
      expectedRevision: script.revision,
      ...script.focus,
    })
    expect(pbQuote.ceiling.currency).toBe('USD')
    expect(pbQuote.ceiling.amount).toBeGreaterThan(0)
  })

  it('prioritizes user-saved prices over built-in prices and invalidates existing quotes when prices change', async () => {
    const { ctx, jobs, openSession, invokeTool, connectionsRemote } = await createProductChainsAssembly()
    const { agent, canvasId } = await openSession('override-session', { provider: 'openai', model: 'gpt-4o' })

    // Save a CNY override for openai/gpt-4o via Remote.
    connectionsRemote.saveModelPrice({
      provider: 'openai',
      model: 'gpt-4o',
      currency: 'CNY',
      input: 5,
      output: 15,
    })

    // 1. Direct ChainSpend quote invalidation when user modifies price before dispatch.
    const directReq: chains.ChainRequest<'screenplay'> = {
      scope: { kind: 'canvas', id: canvasId },
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'direct-quote-1',
      intent: {
        instruction: '第一场',
        target: { kind: 'create', title: '稿一' },
      },
    }
    const prepared = await ctx.chainSpend.prepareSpend(
      directReq,
      agent,
      { callId: ToolCallId('direct-1'), rootCallId: ToolCallId('direct-1') },
      new AbortController().signal,
    )
    expect(prepared.estimate.currency).toBe('CNY')
    expect(prepared.estimate.amount).toBeGreaterThan(0)

    // Modify price -> old prepared.dispatch must reject with HUA_CHAIN_APPROVAL_REQUIRED!
    connectionsRemote.saveModelPrice({
      provider: 'openai',
      model: 'gpt-4o',
      currency: 'CNY',
      input: 8,
      output: 24,
    })
    expect(() => prepared.dispatch(prepared.digest)).toThrow(expect.objectContaining({
      code: 'HUA_CHAIN_APPROVAL_REQUIRED',
    }))

    // 2. chain_run tool invalidates stale quote if price changes during approval wait, then succeeds on re-estimation.
    let mutateDuringApproval = true
    vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
      if (mutateDuringApproval) {
        mutateDuringApproval = false
        connectionsRemote.saveModelPrice({
          provider: 'openai',
          model: 'gpt-4o',
          currency: 'CNY',
          input: 6,
          output: 18,
        })
      }
      return 'allowed-once'
    })

    const drifted = await invokeTool(agent, 'chain_run', {
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'tool-drift-1',
      intent: {
        instruction: '写第一场',
        target: { kind: 'create', title: '剧本' },
      },
    })
    expect(drifted).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })

    // Re-estimate with stable user price -> succeeds in CNY!
    const retried = await invokeTool(agent, 'chain_run', {
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'tool-drift-2',
      intent: {
        instruction: '写第一场',
        target: { kind: 'create', title: '剧本' },
      },
    })
    expect(retried.isError, JSON.stringify(retried)).toBe(false)
    expect(retried.value).toMatchObject({
      estimate: { currency: 'CNY' },
    })
    await jobs.at(-1)?.done
  })

  it('covers unknown price, catalog zero price (NO_COST), explicit 0 free price, and missing model limits with model identifiers', async () => {
    const { ctx, jobs, openSession, invokeTool, connectionsRemote } = await createProductChainsAssembly()
    vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')

    const reqArgs = (key: string) => ({
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: key,
      intent: {
        instruction: '写开场',
        target: { kind: 'create', title: `稿-${key}` },
      },
    })

    // 1. Unknown model price -> rejected with HUA_CHAIN_ESTIMATE_UNAVAILABLE naming local/unknown-chat.
    const unknownSession = await openSession('unknown-price', { provider: 'local', model: 'unknown-chat' })
    const unknownRes = await invokeTool(unknownSession.agent, 'chain_run', reqArgs('k-unknown'))
    expect(unknownRes).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } },
    })
    expect(JSON.stringify(unknownRes)).toContain('local/unknown-chat')
    // 对话卡片按这两段文字提供价格设置入口。
    expect(JSON.stringify(unknownRes)).toContain('缺少模型价格')
    expect(JSON.stringify(unknownRes)).toContain('（模型：local/unknown-chat）')

    // Also verify ChainError carries details.model directly on Host ChainSpend.
    await expect(ctx.chainSpend.prepareSpend(
      {
        scope: { kind: 'canvas', id: unknownSession.canvasId },
        chain: 'screenplay',
        locale: 'zh-Hans',
        idempotencyKey: 'k-direct-unknown',
        intent: { instruction: '开场', target: { kind: 'create', title: '稿' } },
      },
      unknownSession.agent,
      { callId: ToolCallId('c1'), rootCallId: ToolCallId('c1') },
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE',
      model: 'local/unknown-chat',
      details: { model: 'local/unknown-chat', priceMissing: true },
    })

    // 2. Built-in catalog zero price (NO_COST on nvidia/minimaxai/minimax-m3.1-flash) -> rejected as unknown, never free!
    const zeroCatalogSession = await openSession('zero-catalog', {
      provider: 'nvidia',
      model: 'minimaxai/minimax-m3.1-flash',
    })
    const zeroCatalogRes = await invokeTool(zeroCatalogSession.agent, 'chain_run', reqArgs('k-zero-catalog'))
    expect(zeroCatalogRes).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } },
    })
    expect(JSON.stringify(zeroCatalogRes)).toContain('nvidia/minimaxai/minimax-m3.1-flash')

    // 3. Explicit user 0 price -> accepted as free (amount === 0) and runs to completion!
    connectionsRemote.saveModelPrice({
      provider: 'local',
      model: 'unknown-chat',
      currency: 'CNY',
      input: 0,
      output: 0,
    })
    const freeRes = await invokeTool(unknownSession.agent, 'chain_run', reqArgs('k-explicit-zero'))
    expect(freeRes.isError, JSON.stringify(freeRes)).toBe(false)
    expect(freeRes.value).toMatchObject({
      estimate: { amount: 0, currency: 'CNY' },
    })
    await jobs.at(-1)?.done

    // 4. Model missing limits (no contextWindow or no output cap) -> rejected with model identifier!
    ctx.llm.registerAdapter(['limitless'], new LimitTestAdapter((provider, model) => (
      model === 'no-window'
        ? { provider, id: model, name: 'No Window', defaultMaxTokens: 2_048 }
        : { provider, id: model, name: 'No Output Cap', context: { contextWindow: 16_384 } }
    )))
    for (const badModel of ['no-window', 'no-output-cap']) {
      connectionsRemote.saveModelPrice({ provider: 'limitless', model: badModel, currency: 'USD', input: 1, output: 2 })
      const badSession = await openSession(`bad-${badModel}`, { provider: 'limitless', model: badModel })
      const badRes = await invokeTool(badSession.agent, 'chain_run', reqArgs(`k-${badModel}`))
      expect(badRes).toMatchObject({
        isError: true,
        error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } },
      })
      expect(JSON.stringify(badRes)).toContain(`limitless/${badModel}`)
    }
  })
})

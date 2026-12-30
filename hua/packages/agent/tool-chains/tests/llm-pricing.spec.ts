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

async function createProductChainsAssembly(sessionBudget?: { USD: number; CNY: number }) {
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
  const basePolicyConfig = (policyEntry?.config ?? {}) as Record<string, unknown>
  await ctx.plugin(policy, {
    ...basePolicyConfig,
    ...(sessionBudget && { sessionBudget }),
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
  const script = { instruction: '写开场', title: '渡口' }
  const gpt = { provider: 'openai', model: 'gpt-4o' }

  for (const direct of [false, true]) {
    const mode = direct ? '直接生成' : '生成前问我'
    it.each([0, 0.000001])(`${mode}时 write_script 在预算 %s USD 不足时停止派发`, async USD => {
      const { ctx, openSession, invokeTool, stream, jobs } = await createProductChainsAssembly({ USD, CNY: 50 })
      const { agent } = await openSession(`budget-${USD}`, gpt)
      ctx.huaPolicy.setDirect(agent.session, direct)
      const result = await invokeTool(agent, 'write_script', script)
      expect(result).toMatchObject({
        isError: true, error: { info: { name: 'HarnessError', code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
      })
      expect(JSON.stringify(result)).toContain('调整会话预算')
      expect(jobs).toHaveLength(0)
      expect(stream).not.toHaveBeenCalled()
      expect(ctx.huaUsage.summary({ sessionId: agent.session.id }).groups).toHaveLength(0)
    })
  }

  it.each([false, true])('显式预算下缺价不能派发，补价后免审批预留上限，结算后按实扣核对余额（直接生成 %s）', async direct => {
    const { ctx, openSession, connectionsRemote, invokeTool, stream } =
      await createProductChainsAssembly({ USD: 0.0082, CNY: 50 })
    const model = { provider: 'local', model: 'unknown-chat' }
    const { agent } = await openSession('budget-reservation', model)
    ctx.huaPolicy.setDirect(agent.session, direct)
    const approval = vi.spyOn(ctx.approval, 'request')
    const missing = await invokeTool(agent, 'write_script', script)
    expect(missing).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } } })
    expect(JSON.stringify(missing)).toContain('缺少模型价格')
    expect(stream).not.toHaveBeenCalled()

    // 最多两次各 4096 个输出 token。首次实扣 60 个，余额不足再次预留。
    connectionsRemote.saveModelPrice({ ...model, currency: 'USD', input: 0, output: 1 })
    const sessionId = agent.session.id
    const holds: number[] = []
    const stop = ctx.on('hua/chains/progress', () => {
      for (const hold of ctx.huaUsage.runReservations(sessionId)) holds.push(hold.amount)
    })
    const first = await invokeTool(agent, 'write_script', script)
    stop()
    expect(first.value).toMatchObject({ receipt: { kind: 'document' } })
    expect(holds).toContain(0.008192)
    expect(ctx.huaUsage.runReservations(sessionId)).toHaveLength(0)
    expect(ctx.huaUsage.summary({ sessionId }).groups).toMatchObject([{ currency: 'USD', costRef: 0.00006 }])
    const next = await invokeTool(agent, 'write_script', script)
    expect(next).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
    expect(stream).toHaveBeenCalledTimes(1)
    expect(approval).not.toHaveBeenCalled()
  })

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

  it('同一调用在风格保存后恢复原回执，参数不同则拒绝，均不重复调用模型', async () => {
    const { ctx, stream, replyText, openSession } = await createProductChainsAssembly()
    const { agent } = await openSession('style-replay', { provider: 'local', model: 'unknown-chat' })
    replyText.current = JSON.stringify({ summary: '冷色', image: { prompt: '蓝色' }, video: { prompt: '慢推' } })
    const invoke = (description: string) => executeModelToolFixture(ctx, {
      agent, name: 'set_style', arguments: { description }, callId: ToolCallId('style'), signal: new AbortController().signal,
    })
    const saved = await invoke('冷色')
    expect(saved.value).toMatchObject({ receipt: { kind: 'style', rev: 1 } })
    expect((await invoke('冷色')).value).toEqual(saved.value)
    expect(await invoke('暖色')).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_KEY_CONFLICT' } } })
    expect(stream).toHaveBeenCalledTimes(1)
  })

  it('uses actual USD costs without approval for writing, style and video observations', async () => {
    const { ctx, home, replyText, openSession, invokeTool } = await createProductChainsAssembly({ USD: 5, CNY: 50 })
    const { agent, canvasId } = await openSession('builtin-gpt4o', { provider: 'openai', model: 'gpt-4o' })

    const approvalRequests: ApprovalRequest[] = []
    vi.spyOn(ctx.approval, 'request').mockImplementation(async req => {
      approvalRequests.push(req)
      return 'allowed-once'
    })

    const screenplayRes = await invokeTool(agent, 'write_script', { instruction: '写一场雨夜渡口重逢戏', title: '第一集剧本' })
    expect(screenplayRes.value).toMatchObject({
      receipt: { kind: 'document', version: 1 }, result: { usage: { currency: 'USD' } },
    })
    expect(z.object({ result: z.object({ usage: z.object({ amount: z.number().positive() }) }) }).safeParse(screenplayRes.value).success).toBe(true)

    const dsSession = await openSession('builtin-deepseek', { provider: 'deepseek', model: 'deepseek-flash' })
    replyText.current = JSON.stringify({
      summary: '冷青霓虹雨夜',
      image: { prompt: 'cold cyan rain' },
      video: { prompt: 'slow tracking shot' },
      referenceNotes: ['高反差街灯倒影'],
    })
    const styleRes = await invokeTool(dsSession.agent, 'set_style', { description: '赛博雨夜高对比电影感' })
    expect(styleRes.value).toMatchObject({
      receipt: { kind: 'style', rev: 1 }, result: { usage: { currency: 'USD' } },
    })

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
    const watchRes = await invokeTool(agent, 'watch_video', {
      segments: [{ mediaId: importedVideo.id, fromMs: 0, toMs: 2_000 }],
    })
    expect(watchRes.value).toMatchObject({ status: 'succeeded', result: { observations: [expect.any(Object)] } })
    expect(approvalRequests).toHaveLength(0)

    // 4. Playbooks workbench synchronous estimate & run without static routes.
    const pbScope = playbooks.WRITING_SCOPE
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
    })
    await openSession(playbooks.writingSessionId(script.id), { provider: 'deepseek', model: 'deepseek-flash' })
    const pbQuote = ctx.playbooks.estimate({
      scriptId: script.id,
      expectedRevision: script.revision,
      ...script.focus,
    })
    expect(pbQuote.ceiling.currency).toBe('USD')
    expect(pbQuote.ceiling.amount).toBeGreaterThan(0)
  })

  it('prioritizes user-saved prices over built-in prices and invalidates existing quotes when prices change', async () => {
    const { ctx, openSession, invokeTool, connectionsRemote } = await createProductChainsAssembly()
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

    const approval = vi.spyOn(ctx.approval, 'request')
    const saved = await invokeTool(agent, 'write_script', { instruction: '写开场', title: '渡口' })
    expect(saved.value).toMatchObject({
      status: 'succeeded', result: { usage: { currency: 'CNY', amount: (120 * 8 + 60 * 24) / 1e6 } },
    })
    expect(approval).not.toHaveBeenCalled()
  })

  it('covers unknown price, catalog zero price (NO_COST), explicit 0 free price, and missing model limits with model identifiers', async () => {
    const { ctx, openSession, invokeTool, connectionsRemote } = await createProductChainsAssembly()
    const approval = vi.spyOn(ctx.approval, 'request')
    const reqArgs = (title: string) => ({ title, instruction: '写开场' })
    const unknownSession = await openSession('unknown-price', { provider: 'local', model: 'unknown-chat' })
    const unknownRes = await invokeTool(unknownSession.agent, 'write_script', reqArgs('k-unknown'))
    expect(unknownRes.value).toMatchObject({ status: 'succeeded', result: { usage: { metrics: { unpriced: 1 } } } })
    expect(unknownRes.value).not.toHaveProperty('result.usage.amount')
    // Only callers explicitly requesting a price need one.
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

    // Catalog placeholders differ from explicit user-configured zero rates.
    const zeroCatalogSession = await openSession('zero-catalog', {
      provider: 'nvidia',
      model: 'minimaxai/minimax-m3.1-flash',
    })
    const zeroCatalogRes = await invokeTool(zeroCatalogSession.agent, 'write_script', reqArgs('k-zero-catalog'))
    expect(zeroCatalogRes.value).toMatchObject({ status: 'succeeded', result: { usage: { metrics: { unpriced: 1 } } } })
    expect(zeroCatalogRes.value).not.toHaveProperty('result.usage.amount')

    // 3. Explicit user 0 price -> accepted as free (amount === 0) and runs to completion!
    connectionsRemote.saveModelPrice({
      provider: 'local',
      model: 'unknown-chat',
      currency: 'CNY',
      input: 0,
      output: 0,
    })
    const freeRes = await invokeTool(unknownSession.agent, 'write_script', reqArgs('k-explicit-zero'))
    expect(freeRes.value).toMatchObject({ result: { usage: { amount: 0, currency: 'CNY' } } })
    expect(approval).not.toHaveBeenCalled()

    // 4. Model missing limits (no contextWindow or no output cap) -> rejected with model identifier!
    ctx.llm.registerAdapter(['limitless'], new LimitTestAdapter((provider, model) => (
      model === 'no-window'
        ? { provider, id: model, name: 'No Window', defaultMaxTokens: 2_048 }
        : { provider, id: model, name: 'No Output Cap', context: { contextWindow: 16_384 } }
    )))
    for (const badModel of ['no-window', 'no-output-cap']) {
      connectionsRemote.saveModelPrice({ provider: 'limitless', model: badModel, currency: 'USD', input: 1, output: 2 })
      const badSession = await openSession(`bad-${badModel}`, { provider: 'limitless', model: badModel })
      const badRes = await invokeTool(badSession.agent, 'write_script', reqArgs(`k-${badModel}`))
      expect(badRes).toMatchObject({
        isError: true,
        error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } },
      })
      expect(JSON.stringify(badRes)).toContain(`limitless/${badModel}`)
    }
  })
})

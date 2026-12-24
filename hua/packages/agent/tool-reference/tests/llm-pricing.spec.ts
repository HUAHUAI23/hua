/** 无静态 routes 配置时的参考视频真实视觉模型计价、价格覆盖、旧报价失效与缺价模型标识测试。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { JobId, type JobHooks, type JobSpec } from '@deepseek-ai/dsh-jobs'
import { LlmAdapter, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import * as documents from '@hua/documents'
import { newNodeId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import * as policy from '@hua/policy'
import type { VisionHost } from '@hua/reference-video-local'
import * as usage from '@hua/usage'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as referenceHost from '../src/host.ts'
import * as referenceTools from '../src/index.ts'

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

class LimitlessVisionAdapter extends LlmAdapter {
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: 'NoContextVision', inputModalities: ['text', 'image'] as const }
  }

  async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function setupReferenceWithoutRoutes() {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  const home = await mkdtemp(join(tmpdir(), 'hua-ref-price-'))
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      cleanup()
      await rm(home, { recursive: true, force: true })
      vi.unstubAllEnvs()
    }
  })
  vi.stubEnv('HUA_HOME', home)

  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  ctx.provide('huaDb', database)
  ctx.provide('credentials', {
    resolve: async () => ({ source: 'keychain', value: 'fake-key' }),
    describe: async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••key' }),
  })
  await ctx.plugin(connections)
  await ctx.plugin(PiAi, {
    providers: {
      openai: { apiKeyEnv: 'OPENAI_API_KEY' },
      deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
      nvidia: { apiKeyEnv: 'NVIDIA_API_KEY' },
      local: {
        apiKeyEnv: 'LOCAL_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:11434/v1',
        models: [{ id: 'local-vision', contextWindow: 32_768, maxTokens: 4_096, input: ['text', 'image'] }],
      },
    },
  })
  ctx.llm.registerAdapter(['broken'], new LimitlessVisionAdapter())

  vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* () {
    const payload = JSON.stringify({
      cuts: [
        { timeMs: 0, framing: '全景', camera: '推', action: '栈桥', transition: '切', refs: [], videoPrompt: '雨夜栈桥', limitations: [] },
        { timeMs: 1_000, framing: '近景', camera: '定', action: '提灯', transition: '切', refs: [], videoPrompt: '提灯特写', limitations: [] },
      ],
    })
    yield { type: 'text-delta', index: 0, text: payload }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: payload } }
    yield { type: 'usage', usage: { inputTokens: 90, outputTokens: 30 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })

  const harness = await mountAgentLoopTestHarness(ctx)
  const sessionId = SessionId('ref-real-model')
  const agent = await harness.create(sessionId, { provider: 'openai', model: 'gpt-4o' })

  await ctx.plugin(usage)
  await ctx.plugin(kit)
  await ctx.plugin(Approval)
  await ctx.plugin(policy, { sessionBudget: { USD: 5, CNY: 50 } })
  await ctx.plugin(documents)
  await ctx.plugin(canvas)
  ctx.provide('storyAssets', { resolveRef: vi.fn(() => false) })
  ctx.provide('ffmpeg', {
    resolve: vi.fn(),
    probe: async () => ({ format: { duration: '3', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }),
    run: async () => [0, 1].map(i => `frame:${i} pts:${i * 1_000_000} pts_time:${i}\nref=1`).join('\n'),
  })
  await ctx.plugin(media)
  vi.spyOn(ctx.mediaDerive, 'probe').mockResolvedValue({
    mime: 'video/mp4', durationMs: 3_000, fps: null, width: 64, height: 32, hasAudio: false,
  })
  function derive<R extends media.DeriveRequest>(id: MediaObjectId, request: R): Promise<Extract<media.MediaDerivative, { kind: R['kind'] }>>
  async function derive(id: MediaObjectId, request: media.DeriveRequest): Promise<media.MediaDerivative> {
    if (request.kind !== 'frames' || !('timesMs' in request)) throw new Error('unexpected derive')
    const frames = request.timesMs.map(timeMs => {
      const bytes = Buffer.from(`png-${timeMs}`)
      return { timeMs, bytes, sha256: digest(bytes) }
    })
    return {
      id: z.uuidv7().brand<'DerivationId'>().parse(uuidv7()),
      kind: 'frames',
      mediaId: id,
      frames,
      durationMs: 3_000,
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
    saveImages: async images => images.map(({ data }) => ({
      attachmentId: AttachmentId('sha256:' + digest(data)),
      width: 64, height: 32, mediaType: 'image/png', bytes: data.length,
    })),
  } satisfies VisionHost['attachments'])

  const jobs: JobHooks[] = []
  const start = vi.fn((spec: JobSpec) => {
    const id = JobId(`hua-reference-${jobs.length}`)
    jobs.push(spec.run({ id, append: vi.fn(), updateProgress: vi.fn() }))
    return id
  })
  ctx.provide('jobs', { start, kill: vi.fn() })

  // Mount reference host with product default `routes: []`!
  await ctx.plugin(referenceHost, referenceHost.Config({ routes: [] }))
  await ctx.plugin(referenceTools)
  ctx.on('approval/request', async () => 'allowed-once')

  agent.session.append('turn/start', { turn: 1 })
  const { id: canvasId } = ctx.canvas.create({ title: '参考片画布' })
  ctx.canvas.bindSession(canvasId, sessionId)
  const file = join(home, 'ref.mp4')
  await writeFile(file, '0000ftypmp42video')
  const video = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  const doc = ctx.documents.create({ kind: 'canvas', id: canvasId }, {
    kind: 'storyboard', title: '分镜', content: '', author: 'person',
  })
  vi.spyOn(ctx.canvas, 'read').mockReturnValue({
    id: canvasId,
    seq: 1,
    edges: [],
    nodes: [{
      id: newNodeId(),
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 } },
      data: { nodeType: 'local_upload', title: '原片', media: { kind: 'video', mimeType: 'video/mp4', mediaObjectId: video.id } },
    }],
  })

  let seq = 0
  const invoke = (name: string, args: object) =>
    executeModelToolFixture(ctx, {
      name: `reference_${name}`,
      agent,
      callId: ToolCallId(`ref-price-${++seq}`),
      arguments: args,
      signal: new AbortController().signal,
    })

  const attached = await invoke('attach', { mediaId: video.id, documentId: doc.id })
  const { referenceId } = z.object({ referenceId: z.string() }).parse(attached.meta)
  const sampled = await invoke('sample', { referenceId, startMs: 0, endMs: 3_000 })
  const { sampleId } = z.object({ sampleId: z.string() }).parse(sampled.meta)

  const panel = ctx.referenceRemote
  Object.defineProperty(Reflect.get(panel, 'ctx'), 'invocation', {
    value: { peer: { principal: { kind: 'owner' }, signal: new AbortController().signal } },
    configurable: true,
  })

  const connectionsRemote: unknown = ctx.get('connectionsRemote')
  if (!(connectionsRemote instanceof connections.ConnectionsRemoteController)) {
    throw new Error('Expected ConnectionsRemoteController')
  }

  return { ctx, sessionId, referenceId, sampleId, jobs, invoke, panel, connectionsRemote }
}

describe('reference video analysis without static routes', () => {
  it('analyzes reference videos with built-in catalog vision models, applies user price overrides, and invalidates stale offers', async () => {
    const { sessionId, referenceId, sampleId, jobs, invoke, panel, connectionsRemote } = await setupReferenceWithoutRoutes()

    // Active vision model appears in panel catalog even when routes is empty.
    expect(panel.list(sessionId).models).toContain('openai/gpt-4o')

    // 1. Agent tool reference_analyze estimates non-zero USD cost from built-in catalog and succeeds.
    const analyzed = await invoke('analyze', {
      referenceId,
      sampleId,
      model: 'openai/gpt-4o',
      focus: ['camera'],
      instructions: '拆解镜头',
    })
    expect(analyzed.isError, JSON.stringify(analyzed)).toBe(false)
    const meta = z.object({ amount: z.number(), currency: z.string(), runId: z.string() }).parse(analyzed.meta)
    expect(meta.currency).toBe('USD')
    expect(meta.amount).toBeGreaterThan(0)
    await jobs.at(-1)?.done

    // 2. User saves CNY override -> panel estimate switches to CNY; modifying price invalidates old offer!
    connectionsRemote.saveModelPrice({
      provider: 'openai',
      model: 'gpt-4o',
      currency: 'CNY',
      input: 10,
      output: 40,
    })
    const proposal = { referenceId, sampleId, model: 'openai/gpt-4o' }
    const firstOffer = await panel.estimate(sessionId, proposal)
    expect(firstOffer.currency).toBe('CNY')
    expect(firstOffer.amount).toBeGreaterThan(0)

    connectionsRemote.saveModelPrice({
      provider: 'openai',
      model: 'gpt-4o',
      currency: 'CNY',
      input: 20,
      output: 80,
    })
    await expect(panel.analyze(sessionId, proposal, firstOffer, 'stale-offer')).rejects.toMatchObject({
      code: 'HUA_REF_APPROVAL_REQUIRED',
    })

    const freshOffer = await panel.estimate(sessionId, proposal)
    expect(freshOffer.amount).toBeGreaterThan(firstOffer.amount)
    await panel.analyze(sessionId, proposal, freshOffer, 'fresh-offer')
    await jobs.at(-1)?.done
  })

  it('reports model identifier on missing price, zero catalog price, text-only model, and missing limits, and allows explicit 0', async () => {
    const { sessionId, referenceId, sampleId, jobs, invoke, panel, connectionsRemote } = await setupReferenceWithoutRoutes()

    // 1. Unpriced custom vision model -> rejected with model identifier on both Remote and Tool.
    await expect(panel.estimate(sessionId, { referenceId, sampleId, model: 'local/local-vision' }))
      .rejects.toMatchObject({
        code: 'HUA_REF_APPROVAL_REQUIRED',
        model: 'local/local-vision',
        details: { model: 'local/local-vision', priceMissing: true },
      })
    const unpricedTool = await invoke('analyze', {
      referenceId,
      sampleId,
      model: 'local/local-vision',
      focus: ['camera'],
      instructions: '拆解',
    })
    expect(unpricedTool.isError).toBe(true)
    expect(JSON.stringify(unpricedTool)).toContain('缺少模型价格')
    expect(JSON.stringify(unpricedTool)).toContain('（模型：local/local-vision）')

    // 2. Built-in zero price / non-vision / missing limits -> rejected with model identifier.
    await expect(panel.estimate(sessionId, {
      referenceId,
      sampleId,
      model: 'nvidia/minimaxai/minimax-m3.1-flash',
    })).rejects.toMatchObject({
      model: 'nvidia/minimaxai/minimax-m3.1-flash',
      details: { model: 'nvidia/minimaxai/minimax-m3.1-flash' },
    })

    await expect(panel.estimate(sessionId, {
      referenceId,
      sampleId,
      model: 'deepseek/deepseek-v4-pro',
    })).rejects.toMatchObject({
      code: 'HUA_REF_INPUT_LIMIT',
      model: 'deepseek/deepseek-v4-pro',
      details: { model: 'deepseek/deepseek-v4-pro' },
    })

    connectionsRemote.saveModelPrice({ provider: 'broken', model: 'no-window', currency: 'USD', input: 1, output: 2 })
    await expect(panel.estimate(sessionId, {
      referenceId,
      sampleId,
      model: 'broken/no-window',
    })).rejects.toMatchObject({
      code: 'HUA_REF_INPUT_LIMIT',
      model: 'broken/no-window',
      details: { model: 'broken/no-window' },
    })

    // 3. Explicit user 0 price on local vision model -> estimates 0 and completes analysis!
    connectionsRemote.saveModelPrice({
      provider: 'local',
      model: 'local-vision',
      currency: 'CNY',
      input: 0,
      output: 0,
    })
    const freeOffer = await panel.estimate(sessionId, { referenceId, sampleId, model: 'local/local-vision' })
    expect(freeOffer.currency).toBe('CNY')
    expect(freeOffer.amount).toBe(0)
    await panel.analyze(sessionId, { referenceId, sampleId, model: 'local/local-vision' }, freeOffer, 'free-local')
    await jobs.at(-1)?.done
  })
})

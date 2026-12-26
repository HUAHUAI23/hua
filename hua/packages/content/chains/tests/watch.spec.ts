/** 看片链单元测试与真实 SQLite/Session 有序回放验证（乱序完成、缺模态、未授权、越界、取消与只读报告）。 */
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { ImageBlock, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as chains from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import { newMediaObjectId, newProjectId, type MediaObjectId } from '@hua/ids'
import {
  assemblePromptSnapshot, createPromptPacksService, getPromptPack, PROMPT_PACK_MIGRATIONS,
  type PromptLocale, type PromptModuleState,
} from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const tokens = { inputTokens: 60, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
const rates: chains.ChainPrice = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
const visionModel: LlmResolvedModelInfo = {
  provider: 'mock', id: 'mock-vision', name: 'mock-vision', inputModalities: ['text', 'image'],
}
const textOnlyModel: LlmResolvedModelInfo = {
  provider: 'mock', id: 'mock-text', name: 'mock-text', inputModalities: ['text'],
}

async function* reply(text: string, usage = tokens): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function makeAttachment(data: Uint8Array, mediaType: ImageBlock['attachment']['mediaType']): ImageBlock['attachment'] {
  const digest = createHash('sha256').update(data).digest('hex')
  return {
    attachmentId: brandString<ImageBlock['attachment']['attachmentId']>(`sha256:${digest}`),
    mediaType,
    bytes: data.byteLength,
    width: 16,
    height: 9,
  }
}

function registryWithWatch(options?: chains.WatchChainOptions): chains.ChainRegistry {
  const placeholder = { en: { system: 'sys', output: 'out' }, 'zh-Hans': { system: '系统', output: '输出' } }
  const module = options ? chains.createWatchChain(options) : chains.watchChain
  return new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => (
    key === 'watch'
      ? module
      : {
          key,
          protocols: placeholder,
          execute: async () => { throw new Error(`unexpected chain: ${key}`) },
        }
  )))
}

function createMediaFixture() {
  const records = new Map<MediaObjectId, chains.WatchMediaRecord>()
  const blobs = new Map<MediaObjectId, Uint8Array>()
  const authorized = new Map<string, Set<MediaObjectId>>()

  const scopeKey = (scope: chains.ChainScope) => `${scope.kind}:${scope.id}`

  function addMedia(
    record: Omit<chains.WatchMediaRecord, 'id'> & { id?: MediaObjectId; bytesData?: Uint8Array },
    allowedScopes: readonly chains.ChainScope[] = [],
  ): MediaObjectId {
    const id = record.id ?? newMediaObjectId()
    const { bytesData, ...meta } = record
    records.set(id, { ...meta, id })
    if (bytesData) blobs.set(id, bytesData)
    for (const scope of allowedScopes) {
      const key = scopeKey(scope)
      const set = authorized.get(key) ?? new Set<MediaObjectId>()
      set.add(id)
      authorized.set(key, set)
    }
    return id
  }

  const authorizeMedia = vi.fn((scope: chains.ChainScope, mediaId: MediaObjectId) =>
    authorized.get(scopeKey(scope))?.has(mediaId) ?? false)

  const get = vi.fn((id: MediaObjectId) => records.get(id))
  const open = vi.fn(async (id: MediaObjectId) => {
    const bytes = blobs.get(id) ?? new Uint8Array([1, 2, 3, 4])
    return {
      stream: (async function* () {
        yield bytes
      })(),
    }
  })
  const derive = vi.fn<chains.WatchMediaDeriver['derive']>(async (id, request) => ({
    frames: request.timesMs.map(timeMs => ({
      timeMs,
      bytes: new TextEncoder().encode(`frame:${id}:${timeMs}`),
    })),
  }))
  const saveImages = vi.fn<chains.WatchImageAttachmentStore['saveImages']>(async inputs =>
    inputs.map(item => makeAttachment(item.data, item.mediaType)))

  const mediaStore: chains.WatchMediaLibrary = { get, open }
  const mediaDerive: chains.WatchMediaDeriver = { derive }
  const attachments: chains.WatchImageAttachmentStore = { saveImages }

  return { addMedia, authorizeMedia, get, open, derive, saveImages, mediaStore, mediaDerive, attachments }
}

async function createWatchReplayHost(options: {
  concurrency?: number
  maxRepairs?: number
  model?: LlmResolvedModelInfo
  readMediaOverride?: chains.ChainInputServices['readMedia']
} = {}) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })

  const sessionRoot = join(dirname(path), 'sessions')
  const sessionId = SessionId('watch-replay')
  const activeModel = options.model ?? visionModel

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: sessionRoot, compression: 'none' })
  await mountAgentLoopTestHarness(ctx)

  const pendingJobs = new Map<string, Promise<undefined>>()
  let jobIndex = 0
  const start = vi.fn((spec: JobSpec) => {
    jobIndex += 1
    const id = brandString<JobId>(`job-watch-${jobIndex}`)
    const done = Promise.withResolvers<undefined>()
    pendingJobs.set(id, done.promise)
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => { done.resolve(undefined) })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)

  const handle = await ctx.agents.create({
    sessionId,
    agentOptions: { provider: activeModel.provider, model: activeModel.id },
  })
  const { session } = handle.agent

  const documents = createFakeDocuments()
  const promptPacks = createPromptPacksService(database)
  const storyAssets = createFakeStoryAssets()
  const styleProfiles = createFakeStyleProfiles()
  const media = createMediaFixture()
  const readMedia = options.readMediaOverride ?? chains.createWatchMediaReader({
    authorizeMedia: media.authorizeMedia,
    mediaStore: media.mediaStore,
    mediaDerive: media.mediaDerive,
    attachments: media.attachments,
    config: { maxFramesPerSegment: 4, frameIntervalMs: 1_000, maxSegmentDurationMs: 60_000, maxImageBytes: 1024 * 1024 },
  })
  const generation: chains.ChainInputServices['generation'] = {
    spec: key => ({
      key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' }, pricing: { currency: 'CNY' },
    }),
  }
  const services: chains.ChainInputServices = {
    documents,
    storyAssets,
    styleProfiles,
    promptPacks,
    generation,
    chains: { get: vi.fn(), outcome: vi.fn() },
    readMedia,
  }
  const targets: chains.ChainTargets = {
    documents,
    storyAssets,
    styleProfiles,
    generation,
    resolveBinding: () => undefined,
    insertPlan: () => { throw new Error('unexpected insertPlan') },
  }

  const registry = registryWithWatch(
    options.concurrency !== undefined ? { concurrency: options.concurrency } : undefined,
  )
  const limits: chains.ChainLimits = { maxRepairs: options.maxRepairs ?? 2, maxInputTokens: 8000, maxTokens: 1000 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn<chains.ChainPricing['inputTokens']>(() => 600)
  const stream = vi.spyOn(ctx.llm, 'stream')
  const recordUsage = vi.fn<chains.ChainModelBinding['recordUsage']>()
  const contexts = new Map<chains.ChainRunId, chains.ChainContext>()
  const scope = { kind: 'project', id: newProjectId() } as const
  const initiator = { author: 'person' } as const

  async function prepareQuote(request: chains.ChainRequest<'watch'>, modelOverride?: LlmResolvedModelInfo) {
    const resolved = registry.resolve('watch', request.locale)
    return chains.prepareChainQuote({ request, initiator }, {
      protocols: resolved.protocols,
      signal: new AbortController().signal,
      session,
      services,
      model: modelOverride ?? activeModel,
      limits,
      price,
      inputTokens,
    })
  }

  async function startWatch(request: chains.ChainRequest<'watch'>, modelOverride?: LlmResolvedModelInfo) {
    const quote = await prepareQuote(request, modelOverride)
    const grant = { digest: quote.digest, ...quote.estimate }
    const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => grant)
    const binding: chains.ChainJobBinding = {
      registry,
      sessionId: session.id,
      currency: rates.currency,
      model: { ctx, quote, session, policy: { price, inputTokens, approval }, recordUsage },
    }
    const run = ctx.chainJobs.run(quote.input, binding)
    contexts.set(run.id, quote.units[0].context)
    const wait = async () => {
      if (run.jobId) await pendingJobs.get(run.jobId)
      return { run: ctx.chainJobs.get(run.id), outcome: ctx.chainJobs.outcome(run.id), quote }
    }
    return { run, quote, wait }
  }

  function applyRun(runId: chains.ChainRunId): chains.ApplyReceipt {
    const host: chains.ChainApplicationHost = {
      authorize: () => {},
      targets,
      context: id => contexts.get(id) ?? { documents: [], media: [] },
      verify: () => undefined,
    }
    return chains.applyStoredCandidate(ctx.chainStore, host, runId, { kind: 'all' }, initiator)
  }

  async function restoreSessionSnapshots() {
    await handle.dispose()
    const restoredCtx = new Context()
    onTestFinished(async () => { await restoredCtx.fiber.dispose() })
    await mountAgentLoopTestDependencies(restoredCtx)
    await restoredCtx.plugin(Jsonl, { root: sessionRoot, compression: 'none' })
    await mountAgentLoopTestHarness(restoredCtx)
    const restored = await restoredCtx.agents.createFromData(
      await restoredCtx.sessionData.open(sessionId, { mode: 'write' }),
      { mode: 'restore', agentOptions: { provider: activeModel.provider, model: activeModel.id } },
    )
    const snapshots = await chains.readChainInputSnapshots(restored.agent.session)
    await restored.dispose()
    return snapshots
  }

  return {
    database,
    services,
    promptPacks,
    ctx,
    session,
    media,
    targets,
    registry,
    stream,
    start,
    recordUsage,
    scope,
    prepareQuote,
    startWatch,
    applyRun,
    restoreSessionSnapshots,
  }
}

describe('watch chain unit behavior', () => {
  it('双语协议可通过 ChainRegistry 校验并与 production.watch 提示词包完成三层组装', () => {
    const registry = registryWithWatch()
    for (const locale of ['zh-Hans', 'en'] as readonly PromptLocale[]) {
      const { execute, protocols } = registry.resolve('watch', locale)
      expect(execute).toBe(chains.watchChain.execute)
      expect(protocols).toEqual(chains.watchProtocols[locale])
      const pack = getPromptPack('production.watch', locale)
      const modules: readonly PromptModuleState[] = pack.order.map(key => ({
        ...pack.byKey[key]!,
        source: 'default',
        rev: null,
      }))
      const assembled = assemblePromptSnapshot(locale, modules, protocols)
      expect(assembled).toContain(protocols.system)
      expect(assembled).toContain(protocols.output)
      expect(assembled).toContain(chains.NO_MEDIA_MARKER)
      expect(assembled).toContain(pack.byKey['observation']!.name)
      expect(assembled).not.toContain('DeepSeek')
    }
  })

  it('inOrder 限制并发峰值并在乱序完成时严格保留输入顺序，支持中止与早停', async () => {
    const gates = Array.from({ length: 5 }, () => Promise.withResolvers<undefined>())
    const started: number[] = []
    const finished: number[] = []
    let running = 0
    let peak = 0

    const pending = chains.inOrder([0, 1, 2, 3, 4], 3, async (item, index) => {
      started.push(index)
      running += 1
      peak = Math.max(peak, running)
      await gates[index]!.promise
      running -= 1
      finished.push(index)
      return `obs-${item}`
    })

    await vi.waitFor(() => { expect(started).toEqual([0, 1, 2]) })
    expect(peak).toBe(3)

    // 乱序放行：2 -> 3 -> 1 -> 4 -> 0
    gates[2]!.resolve(undefined)
    await vi.waitFor(() => { expect(started).toEqual([0, 1, 2, 3]) })
    gates[3]!.resolve(undefined)
    await vi.waitFor(() => { expect(started).toEqual([0, 1, 2, 3, 4]) })
    gates[1]!.resolve(undefined)
    gates[4]!.resolve(undefined)
    gates[0]!.resolve(undefined)

    await expect(pending).resolves.toEqual(['obs-0', 'obs-1', 'obs-2', 'obs-3', 'obs-4'])
    expect(finished).toEqual([2, 3, 1, 4, 0])
    expect(peak).toBe(3)

    // 中止信号阻止派发后续项
    const controller = new AbortController()
    const abortGates = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
    const dispatched: number[] = []
    const aborted = chains.inOrder([0, 1, 2, 3], 2, async (_, index) => {
      dispatched.push(index)
      await abortGates[index]!.promise
      return index
    }, { signal: controller.signal })
    await vi.waitFor(() => { expect(dispatched).toEqual([0, 1]) })
    controller.abort()
    abortGates[0]!.resolve(undefined)
    abortGates[1]!.resolve(undefined)
    await expect(aborted).resolves.toEqual([0, 1, undefined, undefined])
    expect(dispatched).toEqual([0, 1])

    await expect(chains.inOrder([1], 0, async item => item)).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  })

  it('预检模态、区间边界与采样时间点，并拒绝非法采样配置', () => {
    expect(() => { chains.preflightWatchModalities(['text', 'image']) }).not.toThrow()
    expect(() => { chains.preflightWatchModalities(['text']) }).toThrow(expect.objectContaining({
      code: 'HUA_CHAIN_MODEL_UNAVAILABLE',
    }))
    expect(() => { chains.preflightWatchModalities(undefined) }).toThrow(expect.objectContaining({
      code: 'HUA_CHAIN_MODEL_UNAVAILABLE',
    }))

    const mediaId = newMediaObjectId()
    expect(() => { chains.validateWatchSegments([{ mediaId, fromMs: 0, toMs: 1000 }]) }).not.toThrow()
    expect(() => { chains.validateWatchSegments([]) }).toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
    expect(() => { chains.validateWatchSegments([{ mediaId, fromMs: 500, toMs: 500 }]) })
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
    expect(() => { chains.validateWatchSegments([{ mediaId, fromMs: -1, toMs: 100 }]) })
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))

    expect(chains.sampleWatchFrameTimes(1000, 5000, { maxFramesPerSegment: 4, frameIntervalMs: 1000 }))
      .toEqual([1000, 2333, 3666, 4999])
    expect(chains.sampleWatchFrameTimes(2000, 2500, { maxFramesPerSegment: 4, frameIntervalMs: 1000 }))
      .toEqual([2000])
    expect(chains.sampleWatchFrameTimes(100, 102, { maxFramesPerSegment: 4, frameIntervalMs: 1 }))
      .toEqual([100, 101])
    expect(() => chains.sampleWatchFrameTimes(1000, 1000, { maxFramesPerSegment: 2, frameIntervalMs: 500 }))
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
  })

  it('createWatchMediaReader 按模态、区间、权限、可用性与时长边界预检，且不泄露媒体 ID 或路径', async () => {
    const scope = { kind: 'project', id: newProjectId() } as const
    const otherScope = { kind: 'project', id: newProjectId() } as const
    const media = createMediaFixture()
    const videoId = media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 5_000, status: 'ready' }, [scope])
    const trashedId = media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 5_000, status: 'trashed' }, [scope])
    const audioId = media.addMedia({ mime: 'audio/mpeg', bytes: 2048, durationMs: 5_000, status: 'ready' }, [scope])
    const noDurationId = media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: null, status: 'ready' }, [scope])
    const stillId = media.addMedia(
      { mime: 'image/png', bytes: 12, durationMs: null, status: 'ready', bytesData: new Uint8Array([1, 2, 3, 4]) },
      [scope],
    )
    const secretOtherId = media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 5_000, status: 'ready' }, [otherScope])

    const reader = chains.createWatchMediaReader({
      authorizeMedia: media.authorizeMedia,
      mediaStore: media.mediaStore,
      mediaDerive: media.mediaDerive,
      attachments: media.attachments,
      config: { maxFramesPerSegment: 3, frameIntervalMs: 1_000, maxSegmentDurationMs: 10_000, maxImageBytes: 1024 },
    })
    const signal = new AbortController().signal

    // 1. 缺视觉模态 -> 不触碰权限与媒体库
    await expect(reader(scope, { mediaId: videoId, fromMs: 0, toMs: 2000 }, ['text'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
    expect(media.authorizeMedia).not.toHaveBeenCalled()
    expect(media.get).not.toHaveBeenCalled()

    // 2. 未授权媒体 -> 先拒绝，不查询 mediaStore.get（避免探测其他域媒体是否存在）
    await expect(reader(scope, { mediaId: secretOtherId, fromMs: 0, toMs: 2000 }, ['text', 'image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
    expect(media.get).not.toHaveBeenCalled()

    // 3. 越界区间（起点 >= 时长、终点 > 时长、超单段预算、静图非零起点）
    await expect(reader(scope, { mediaId: videoId, fromMs: 5000, toMs: 6000 }, ['image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
    await expect(reader(scope, { mediaId: videoId, fromMs: 3000, toMs: 5001 }, ['image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
    await expect(reader(scope, { mediaId: videoId, fromMs: 0, toMs: 10_001 }, ['image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
    await expect(reader(scope, { mediaId: stillId, fromMs: 500, toMs: 1000 }, ['image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })

    // 4. 不可用或非视觉媒体（已回收、音频、缺少时长）
    for (const badId of [trashedId, audioId, noDurationId]) {
      await expect(reader(scope, { mediaId: badId, fromMs: 0, toMs: 1000 }, ['image'], signal))
        .rejects.toMatchObject({ code: 'HUA_CHAIN_MEDIA_UNAVAILABLE' })
    }

    // 5. 合法视频区间 -> 抽帧严格在 [fromMs, toMs - 1] 且说明不含 mediaId
    const blocks = await reader(scope, { mediaId: videoId, fromMs: 1000, toMs: 4000 }, ['text', 'image'], signal)
    expect(media.derive).toHaveBeenCalledWith(videoId, { kind: 'frames', timesMs: [1000, 2499, 3999] }, signal)
    expect(blocks[0]).toMatchObject({ type: 'text' })
    if (blocks[0]?.type === 'text') {
      expect(blocks[0].text).toContain('1–4 s')
      expect(blocks[0].text).not.toContain(videoId)
    }
    expect(blocks.slice(1).every(block => block.type === 'image')).toBe(true)
    expect(blocks).toHaveLength(4)

    // 6. 合法静态图片（0 ms 起）
    const stillBlocks = await reader(scope, { mediaId: stillId, fromMs: 0, toMs: 1000 }, ['image'], signal)
    expect(stillBlocks).toHaveLength(2)
    expect(stillBlocks[1]).toMatchObject({ type: 'image' })

    // 7. 抽帧异常归类为媒体不可用
    media.derive.mockRejectedValueOnce(new Error('ffmpeg exited 1'))
    await expect(reader(scope, { mediaId: videoId, fromMs: 0, toMs: 1000 }, ['image'], signal))
      .rejects.toMatchObject({ code: 'HUA_CHAIN_MEDIA_UNAVAILABLE' })

    // 8. 非法配置在构造时报错
    expect(() => chains.createWatchMediaReader({
      authorizeMedia: media.authorizeMedia,
      mediaStore: media.mediaStore,
      mediaDerive: media.mediaDerive,
      attachments: media.attachments,
      config: { maxFramesPerSegment: 0, frameIntervalMs: 1000 },
    })).toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
  })

  it('parseWatchObservation 确定性解析 JSON、识别 NO_MEDIA_RECEIVED/NO_VIDEO_RECEIVED 并拒绝非法结构', () => {
    const segment = { mediaId: newMediaObjectId(), fromMs: 1000, toMs: 3500 }

    const valid = chains.parseWatchObservation(
      '```json\n{"observation":"  1.0s–3.5s：人物从左侧走向码头。 ","matches":[" 码头场景一致 "],"differences":[" 缺少马灯 "],"unknowns":[" 无法确认台词 "]}\n```',
      segment,
    )
    expect(valid).toEqual({
      ok: true,
      value: {
        ...segment,
        observation: '1.0s–3.5s：人物从左侧走向码头。',
        matches: ['码头场景一致'],
        differences: ['缺少马灯'],
        unknowns: ['无法确认台词'],
      },
    })

    for (const marker of [
      chains.NO_MEDIA_MARKER,
      chains.NO_VIDEO_MARKER,
      `{"observation":"${chains.NO_MEDIA_MARKER}","matches":[],"differences":[],"unknowns":[]}`,
    ]) {
      expect(chains.parseWatchObservation(marker, segment)).toMatchObject({
        ok: false,
        kind: 'unrepairable',
        errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
        issues: [{ code: 'NO_MEDIA_RECEIVED' }],
      })
    }

    expect(chains.parseWatchObservation('{"observation":"","matches":[],"differences":[],"unknowns":[]}', segment))
      .toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'EMPTY_OBSERVATION', path: 'observation' }] })

    expect(chains.parseWatchObservation('{"observation":"ok","matches":["  "],"differences":[],"unknowns":[]}', segment))
      .toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'EMPTY_WATCH_ITEM', path: 'matches.0' }] })

    expect(chains.parseWatchObservation('{"observation":"ok","matches":[],"differences":[],"unknowns":[],"extra":1}', segment))
      .toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'SCHEMA_INVALID' }] })

    expect(chains.parseWatchObservation(
      JSON.stringify({ observation: '画'.repeat(chains.MAX_WATCH_OBSERVATION_CHARS + 1), matches: [], differences: [], unknowns: [] }),
      segment,
    )).toMatchObject({
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      issues: [{ code: 'WATCH_OBSERVATION_TOO_LARGE' }],
    })
  })

  it('校验非 watch 请求、缺少模型流与非法并发配置', async () => {
    const scope = { kind: 'project', id: newProjectId() } as const
    const baseExec = {
      runId: chains.newChainRunId(),
      signal: new AbortController().signal,
      progress: () => {},
      protocols: chains.watchProtocols['zh-Hans'],
    }
    expect(() => chains.createWatchChain({ concurrency: 0 }))
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
    expect(() => chains.createWatchChain({ maxRepairs: -1 }))
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_INVALID_INPUT' }))
    await expect(chains.executeWatchChain(
      { scope, locale: 'zh-Hans', idempotencyKey: 'wrong', chain: 'style', intent: { description: '冷调' } },
      baseExec,
    )).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
    await expect(chains.executeWatchChain(
      {
        scope, locale: 'zh-Hans', idempotencyKey: 'no-model', chain: 'watch',
        intent: { segments: [{ mediaId: newMediaObjectId(), fromMs: 0, toMs: 1000 }] },
      },
      baseExec,
    )).rejects.toMatchObject({ code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
  })
})

describe('watch chain offline replay (out-of-order, missing modality, unauthorized, read-only)', () => {
  it.each(['切包', '编辑'])('读取第一段媒体时%s，所有看片区间仍使用报价前捕获的提示词', async change => {
    const host = await createWatchReplayHost()
    const { promptPacks, services, scope } = host
    const mediaId = host.media.addMedia({ mime: 'video/mp4', bytes: 8192, durationMs: 4000, status: 'ready' }, [scope])
    const pack = promptPacks.copyPackage('builtin', '看片', 0)
    promptPacks.activatePackage(pack.id, pack.rev, promptPacks.catalog().activeRev)
    const original = promptPacks.capture('production.watch', 'zh-Hans')
    const read = services.readMedia
    const reader = vi.spyOn(services, 'readMedia').mockImplementationOnce((...args) => {
      if (change === '切包') {
        const empty = promptPacks.createPackage({ name: '空包', description: '' })
        promptPacks.activatePackage(empty.id, empty.rev, promptPacks.catalog().activeRev)
      } else {
        expect(promptPacks.replaceModules(pack.id, 'production.watch', 'zh-Hans', [], pack.rev).status).toBe('saved')
      }
      return read(...args)
    })
    const quote = await host.prepareQuote({
      scope, locale: 'zh-Hans', idempotencyKey: 'watch-snapshot', chain: 'watch',
      intent: { segments: [{ mediaId, fromMs: 0, toMs: 2000 }, { mediaId, fromMs: 2000, toMs: 4000 }] },
    })
    expect(reader).toHaveBeenCalledTimes(2)
    expect(promptPacks.capture('production.watch', 'zh-Hans').modules).toEqual([])
    expect(quote.units).toHaveLength(2)
    for (const unit of quote.units) {
      expect(unit.packageVersion).toBe(quote.input.packDigest)
      expect(unit.prompt.source).toMatchObject({ id: pack.id, rev: pack.rev })
      expect(unit.prompt.modules).toEqual(original.modules.filter(item => item.isEnabled))
      expect(unit.request.system).toBe(quote.units[0].request.system)
    }
  })

  it('重放乱序完成、受限并发与单段修复：严格按输入顺序返回时间/匹配/差异/未知项，冷恢复 Session 并强制报告只读', async () => {
    const host = await createWatchReplayHost({ concurrency: 2, maxRepairs: 2 })
    const videoA = host.media.addMedia({ mime: 'video/mp4', bytes: 8192, durationMs: 10_000, status: 'ready' }, [host.scope])
    const videoB = host.media.addMedia({ mime: 'video/mp4', bytes: 8192, durationMs: 8_000, status: 'ready' }, [host.scope])
    const segments: readonly chains.WatchSegment[] = [
      { mediaId: videoA, fromMs: 0, toMs: 2000 },
      { mediaId: videoA, fromMs: 2000, toMs: 5000 },
      { mediaId: videoB, fromMs: 1000, toMs: 3000 },
      { mediaId: videoB, fromMs: 3000, toMs: 6000 },
    ]

    const gates = segments.map(() => Promise.withResolvers<undefined>())
    const startedUnits: number[] = []
    const finishedUnits: number[] = []
    let inFlight = 0
    let peak = 0
    let seg1Calls = 0

    host.stream.mockImplementation(request => {
      const firstBlock = request.messages[0]?.content[0]
      const payload = firstBlock?.type === 'text' ? firstBlock.text : ''
      const unitIndex = segments.findIndex(seg => payload.includes(`"fromMs":${seg.fromMs},"toMs":${seg.toMs}`))
      if (unitIndex < 0) throw new Error(`unexpected watch request payload: ${payload}`)
      return (async function* () {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        startedUnits.push(unitIndex)
        let recordFinish = false
        try {
          if (unitIndex === 1) {
            seg1Calls += 1
            if (seg1Calls === 1) {
              await gates[1]!.promise
              yield* reply('{"observation":"","matches":[],"differences":[],"unknowns":[]}')
              return
            }
            recordFinish = true
            yield* reply(JSON.stringify({
              observation: '2.0s–5.0s：人物停在栈桥中央望向水面。',
              matches: ['人物停在栈桥中央'],
              differences: ['未出现对照文本中的马灯'],
              unknowns: ['未测量音轨，无法确认雨声与台词'],
            }))
            return
          }
          await gates[unitIndex]!.promise
          recordFinish = true
          yield* reply(JSON.stringify({
            observation: `${unitIndex}号区间（${segments[unitIndex]!.fromMs / 1000}s–${segments[unitIndex]!.toMs / 1000}s）：直接可见画面。`,
            matches: [`区间 ${unitIndex} 与脚本吻合`],
            differences: unitIndex === 2 ? ['2.5s 处镜头出现轻微抖动'] : [],
            unknowns: [`区间 ${unitIndex} 画面外声音未测量`],
          }))
        } finally {
          inFlight -= 1
          if (recordFinish) finishedUnits.push(unitIndex)
        }
      })()
    })

    const { run: started, wait } = await host.startWatch({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-out-of-order-v1',
      chain: 'watch',
      intent: { segments, referenceText: '林舟提马灯走过雨夜栈桥，停在中央望向水面。' },
    })
    expect(started.application).toBe('none')
    expect(started.progress).toEqual({ completed: 0, total: 4 })

    // 并发度为 2：先派发 0 和 1
    await vi.waitFor(() => { expect(startedUnits).toEqual([0, 1]) })
    expect(peak).toBe(2)

    // 先放行 1（触发 1 次修复后完成），此时 0 仍在途，随后 2 启动并完成，再 3 启动并完成，最后 0 完成
    gates[1]!.resolve(undefined)
    await vi.waitFor(() => { expect(startedUnits).toContain(2) })
    gates[2]!.resolve(undefined)
    await vi.waitFor(() => { expect(startedUnits).toContain(3) })
    gates[3]!.resolve(undefined)
    await vi.waitFor(() => { expect(finishedUnits).toEqual([1, 2, 3]) })
    gates[0]!.resolve(undefined)

    const { run, outcome } = await wait()
    expect(peak).toBe(2)
    expect(finishedUnits).toEqual([1, 2, 3, 0])
    expect(run).toMatchObject({
      status: 'succeeded',
      application: 'none',
      stage: 'repair',
      attempt: 2,
      progress: { completed: 4, total: 4 },
    })
    expect(outcome).toMatchObject({
      status: 'succeeded',
      receipts: [],
      usage: { metrics: { calls: 5, unknownCalls: 0, inputTokens: 300, outputTokens: 150 } },
      candidate: {
        chain: 'watch',
        observations: [
          {
            mediaId: videoA,
            fromMs: 0,
            toMs: 2000,
            observation: '0号区间（0s–2s）：直接可见画面。',
            matches: ['区间 0 与脚本吻合'],
            differences: [],
            unknowns: ['区间 0 画面外声音未测量'],
          },
          {
            mediaId: videoA,
            fromMs: 2000,
            toMs: 5000,
            observation: '2.0s–5.0s：人物停在栈桥中央望向水面。',
            matches: ['人物停在栈桥中央'],
            differences: ['未出现对照文本中的马灯'],
            unknowns: ['未测量音轨，无法确认雨声与台词'],
          },
          {
            mediaId: videoB,
            fromMs: 1000,
            toMs: 3000,
            observation: '2号区间（1s–3s）：直接可见画面。',
            matches: ['区间 2 与脚本吻合'],
            differences: ['2.5s 处镜头出现轻微抖动'],
            unknowns: ['区间 2 画面外声音未测量'],
          },
          {
            mediaId: videoB,
            fromMs: 3000,
            toMs: 6000,
            observation: '3号区间（3s–6s）：直接可见画面。',
            matches: ['区间 3 与脚本吻合'],
            differences: [],
            unknowns: ['区间 3 画面外声音未测量'],
          },
        ],
      },
    })

    // 冷恢复 Session：记录全部 5 次实际请求（4 次首调 + 1 次区间 1 修复），含持久图片附件且不暴露 mediaId
    const restored = await host.restoreSessionSnapshots()
    expect(restored).toHaveLength(5)
    for (const snapshot of restored) {
      expect(snapshot.request.system).toContain(chains.watchProtocols['zh-Hans'].system)
      expect(snapshot.request.system).toContain(chains.watchProtocols['zh-Hans'].output)
      expect(JSON.stringify(snapshot.request.messages)).not.toContain(videoA)
      expect(JSON.stringify(snapshot.request.messages)).not.toContain(videoB)
      const firstMessage = snapshot.request.messages[0]
      expect(firstMessage?.role === 'user' && firstMessage.content.some(block => block.type === 'image')).toBe(true)
    }
    const repairSnapshot = restored.find(item => item.attempt === 2)
    expect(repairSnapshot).toBeDefined()
    expect(JSON.stringify(repairSnapshot?.request.messages.slice(1))).toContain('EMPTY_OBSERVATION')

    // 报告只读：applyStoredCandidate 与 ChainStore.beginApplication 均拒绝应用
    expect(() => host.applyRun(run.id)).toThrow(expect.objectContaining({ code: 'HUA_CHAIN_FORBIDDEN' }))
    expect(() => host.ctx.chainStore.beginApplication(run.id, { kind: 'all' }, { author: 'person' }))
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_FORBIDDEN' }))
    expect(host.ctx.chainStore.pendingApplications(run.id)).toEqual([])
    expect(host.ctx.chainJobs.outcome(run.id)?.receipts).toEqual([])
  })

  it('缺视觉模态或仅返回纯文本附件时立即停止，零模型调用，不按对照文本臆测画面', async () => {
    const host = await createWatchReplayHost({ model: textOnlyModel })
    const videoId = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 4_000, status: 'ready' }, [host.scope])
    const request: chains.ChainRequest<'watch'> = {
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-missing-modality',
      chain: 'watch',
      intent: { segments: [{ mediaId: videoId, fromMs: 0, toMs: 2000 }], referenceText: '雨夜渡口林舟提灯上船。' },
    }

    await expect(host.prepareQuote(request)).rejects.toMatchObject({ code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
    expect(host.media.authorizeMedia).not.toHaveBeenCalled()
    expect(host.media.get).not.toHaveBeenCalled()
    expect(host.start).not.toHaveBeenCalled()
    expect(host.stream).not.toHaveBeenCalled()
    expect(await chains.readChainInputSnapshots(host.session)).toEqual([])

    // 即使模型声明支持 image，若 readMedia 未提供任何图片附件块，也必须拦截而非继续调用模型
    const textOnlyAttachHost = await createWatchReplayHost({
      readMediaOverride: async () => [{ type: 'text', text: '仅文本降级说明，不含任何画面帧。' }],
    })
    await expect(textOnlyAttachHost.prepareQuote({
      ...request,
      scope: textOnlyAttachHost.scope,
      idempotencyKey: 'watch-no-image-block',
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_MEDIA_UNAVAILABLE' })
    expect(textOnlyAttachHost.start).not.toHaveBeenCalled()
    expect(textOnlyAttachHost.stream).not.toHaveBeenCalled()
  })

  it('未授权媒体与越界区间在预检阶段即拒绝，不泄露其他作用域媒体且不产生调用', async () => {
    const host = await createWatchReplayHost()
    const otherScope = { kind: 'project', id: newProjectId() } as const
    const foreignVideo = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 6_000, status: 'ready' }, [otherScope])
    const ownVideo = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 3_000, status: 'ready' }, [host.scope])

    // 未授权媒体 -> HUA_CHAIN_FORBIDDEN，且不调用 mediaStore.get
    await expect(host.prepareQuote({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-unauthorized',
      chain: 'watch',
      intent: { segments: [{ mediaId: foreignVideo, fromMs: 0, toMs: 2000 }] },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
    expect(host.media.get).not.toHaveBeenCalled()

    // 越界区间（超出 3000 ms 实际时长）-> HUA_CHAIN_INVALID_INPUT
    await expect(host.prepareQuote({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-range-outside',
      chain: 'watch',
      intent: { segments: [{ mediaId: ownVideo, fromMs: 2000, toMs: 3500 }] },
    })).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })

    expect(host.start).not.toHaveBeenCalled()
    expect(host.stream).not.toHaveBeenCalled()
    expect(await chains.readChainInputSnapshots(host.session)).toEqual([])
  })

  it('模型返回 NO_MEDIA_RECEIVED 时立即停止并拒绝修复，不再派发排队分段', async () => {
    const host = await createWatchReplayHost({ concurrency: 1, maxRepairs: 2 })
    const videoId = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 6_000, status: 'ready' }, [host.scope])
    host.stream.mockImplementation(() => reply(chains.NO_MEDIA_MARKER))

    const { wait } = await host.startWatch({
      scope: host.scope,
      locale: 'en',
      idempotencyKey: 'watch-no-media-marker',
      chain: 'watch',
      intent: {
        segments: [
          { mediaId: videoId, fromMs: 0, toMs: 2000 },
          { mediaId: videoId, fromMs: 2000, toMs: 4000 },
        ],
        referenceText: 'A lantern on the dock.',
      },
    })

    const { run, outcome } = await wait()
    expect(run.status).toBe('failed')
    expect(outcome).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      usage: { metrics: { calls: 1, unknownCalls: 0 } },
      diagnostics: [{ code: 'NO_MEDIA_RECEIVED' }],
    })
    expect(outcome).not.toHaveProperty('candidate')
    expect(host.stream).toHaveBeenCalledTimes(1)
  })

  it('分段修复耗尽后以 HUA_CHAIN_OUTPUT_INVALID 失败并停止派发后续分段，且不泄露动态字段', async () => {
    const host = await createWatchReplayHost({ concurrency: 1, maxRepairs: 1 })
    const videoId = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 6_000, status: 'ready' }, [host.scope])
    host.stream
      .mockImplementationOnce(() => reply('{"observation":"ok","matches":[],"differences":[],"unknowns":[],"secret_token_xyz":1}'))
      .mockImplementationOnce(() => reply('{"observation":"still bad","matches":[],"differences":[],"unknowns":[],"secret_token_999":2}'))

    const { wait } = await host.startWatch({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-repair-exhausted',
      chain: 'watch',
      intent: {
        segments: [
          { mediaId: videoId, fromMs: 0, toMs: 2000 },
          { mediaId: videoId, fromMs: 2000, toMs: 4000 },
        ],
      },
    })

    const { run, outcome } = await wait()
    expect(run).toMatchObject({ status: 'failed', stage: 'repair', attempt: 2 })
    expect(outcome).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      usage: { metrics: { calls: 2, unknownCalls: 0 } },
      diagnostics: [
        { code: 'SCHEMA_INVALID' },
        { code: 'REPAIR_EXHAUSTED' },
      ],
    })
    expect(outcome).not.toHaveProperty('candidate')
    expect(host.stream).toHaveBeenCalledTimes(2)
    const row = host.database.read(db => db.get('SELECT outcome_json FROM chain_runs WHERE id=?', [run.id]))
    expect(String(row?.outcome_json ?? '')).not.toContain('secret_token')
  })

  it('运行中取消会中止在途分段并阻止派发后续分段，终态为 cancelled', async () => {
    const host = await createWatchReplayHost({ concurrency: 2 })
    const videoId = host.media.addMedia({ mime: 'video/mp4', bytes: 4096, durationMs: 8_000, status: 'ready' }, [host.scope])
    const entered: AbortSignal[] = []
    const hold = Promise.withResolvers<undefined>()

    host.stream.mockImplementation(request => (async function* () {
      entered.push(request.signal!)
      yield { type: 'text-delta', index: 0, text: '{' }
      await hold.promise
      yield* reply('{"observation":"late","matches":[],"differences":[],"unknowns":[]}')
    })())

    const { run: initial, wait } = await host.startWatch({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'watch-cancel-midflight',
      chain: 'watch',
      intent: {
        segments: [
          { mediaId: videoId, fromMs: 0, toMs: 2000 },
          { mediaId: videoId, fromMs: 2000, toMs: 4000 },
          { mediaId: videoId, fromMs: 4000, toMs: 6000 },
          { mediaId: videoId, fromMs: 6000, toMs: 8000 },
        ],
      },
    })

    await vi.waitFor(() => { expect(entered).toHaveLength(2) })
    host.ctx.chainJobs.cancel(initial.id)
    hold.resolve(undefined)

    const { run, outcome } = await wait()
    expect(entered.every(signal => signal.aborted)).toBe(true)
    expect(host.stream).toHaveBeenCalledTimes(2)
    expect(run.status).toBe('cancelled')
    expect(outcome).toMatchObject({ status: 'cancelled', receipts: [] })
    expect(outcome).not.toHaveProperty('candidate')
  })

  it('支持英文协议静态图看片并在 fake 链服务中同样强制报告只读', async () => {
    const host = await createWatchReplayHost()
    const stillId = host.media.addMedia(
      { mime: 'image/png', bytes: 16, durationMs: null, status: 'ready', bytesData: new Uint8Array([9, 8, 7, 6]) },
      [host.scope],
    )
    host.stream.mockImplementationOnce(() => reply(JSON.stringify({
      observation: '0s: Wide shot of an empty stone pier under fog; no visible text.',
      matches: ['Empty stone pier in fog'],
      differences: [],
      unknowns: ['Off-screen sound cannot be verified from a still image'],
    })))

    const { wait } = await host.startWatch({
      scope: host.scope,
      locale: 'en',
      idempotencyKey: 'watch-still-en',
      chain: 'watch',
      intent: { segments: [{ mediaId: stillId, fromMs: 0, toMs: 1000 }], referenceText: 'Empty stone pier in fog.' },
    })

    const { run, outcome } = await wait()
    expect(run.status).toBe('succeeded')
    expect(outcome).toMatchObject({
      status: 'succeeded',
      candidate: {
        chain: 'watch',
        observations: [{
          mediaId: stillId,
          fromMs: 0,
          toMs: 1000,
          observation: '0s: Wide shot of an empty stone pier under fog; no visible text.',
          matches: ['Empty stone pier in fog'],
          differences: [],
          unknowns: ['Off-screen sound cannot be verified from a still image'],
        }],
      },
    })
    expect(() => host.applyRun(run.id)).toThrow(expect.objectContaining({ code: 'HUA_CHAIN_FORBIDDEN' }))

    // 在 createFakeChains 中同样报告只读
    const fake = chains.createFakeChains({
      registry: new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => ({
        key,
        protocols: key === 'watch' ? chains.watchProtocols : { en: { system: 's', output: 'o' }, 'zh-Hans': { system: '系', output: '出' } },
        execute: async () => ({
          status: 'succeeded',
          usage: { currency: 'CNY', amount: 0, metrics: {} },
          diagnostics: [],
          candidate: {
            chain: 'watch',
            observations: [{ mediaId: stillId, fromMs: 0, toMs: 1000, observation: '0s: pier', matches: [], differences: [], unknowns: [] }],
          },
        }),
      }))),
      targets: host.targets,
      canAccess: () => true,
      quote: () => ({ currency: 'CNY', amount: 1, metrics: { units: 1 } }),
      approved: () => true,
    })
    const fakeRun = fake.chains.run({
      scope: host.scope,
      locale: 'en',
      idempotencyKey: 'fake-watch-ro',
      chain: 'watch',
      intent: { segments: [{ mediaId: stillId, fromMs: 0, toMs: 1000 }] },
    })
    await vi.waitFor(() => { expect(fake.chains.get(fakeRun.id).status).toBe('succeeded') })
    expect(fake.chains.get(fakeRun.id).application).toBe('none')
    expect(() => fake.chains.apply(fakeRun.id, { kind: 'all' }, { author: 'person' }))
      .toThrow(expect.objectContaining({ code: 'HUA_CHAIN_FORBIDDEN' }))
  })
})

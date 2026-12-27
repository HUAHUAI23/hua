/** 视觉分析编排的端到端、并发防重、取消、迟到响应、请求发出后中断、启动对账与契约测试。 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobHooks, JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import * as documents from '@hua/documents'
import { newCanvasId, newProjectId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import { z } from 'zod'
import {
  type AnalysisInput, type Approval, type ReferenceVideo, type RefProgress, type RefRunId, type RequestId,
} from '@hua/reference-video'
import { referenceVideoContract } from '../../reference-video/tests/contract.ts'
import * as local from '@hua/reference-video-local'
import { createFakeRestartGuard } from '@hua/restart-guard'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { input as baseInput, route } from './vision-fixture.ts'

const agentOptions = { provider: route.model.provider, model: route.model.id }
const reqKey = (tag = uuidv7()) => brandString<RequestId>(tag)

interface DeferredSignal {
  readonly promise: Promise<undefined>
  readonly resolve: () => void
}

function deferredSignal(): DeferredSignal {
  let resolve!: () => void
  const promise = new Promise<undefined>(done => {
    resolve = () => { done(undefined) }
  })
  return { promise, resolve }
}

interface ScriptedStep {
  readonly run: (options: GenerateOptions) => AsyncIterable<StreamChunk>
}

class ScriptedVisionAdapter extends LlmAdapter {
  calls: GenerateOptions[] = []
  steps: ScriptedStep[] = []
  defaultReply?: (options: GenerateOptions, callIndex: number) => AsyncIterable<StreamChunk>

  override async resolveModel() {
    return route.model
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const index = this.calls.length
    this.calls.push(options)
    const step = this.steps.shift()
    if (step) {
      yield* step.run(options)
      return
    }
    if (this.defaultReply) {
      yield* this.defaultReply(options, index)
      return
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function cut(timeMs: number, overrides: Partial<Record<'framing' | 'camera' | 'action' | 'transition' | 'videoPrompt', string>> = {}) {
  return {
    timeMs,
    framing: overrides.framing ?? '中景',
    camera: overrides.camera ?? '固定',
    action: overrides.action ?? `动作 ${timeMs}`,
    transition: overrides.transition ?? '切',
    refs: [],
    videoPrompt: overrides.videoPrompt ?? `提示词 ${timeMs}`,
    limitations: [],
  }
}

function jsonStream(
  cuts: ReturnType<typeof cut>[],
  usage = { inputTokens: 100, outputTokens: 50 },
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ cuts }) }
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

interface StubJobRecord {
  readonly id: JobId
  readonly spec: JobSpec
  readonly hooks: JobHooks
  readonly progressLines: string[]
}

function createStubJobs(interrupt?: 'before' | 'after') {
  const records = new Map<JobId, StubJobRecord>()
  const order: StubJobRecord[] = []
  const killed: Array<{ id: JobId; caller?: SessionId; reason?: string }> = []

  const start = vi.fn((spec: JobSpec): JobId => {
    if (interrupt === 'before') throw new Error('job controller unavailable')
    const id = brandString<JobId>(`${spec.kind}-${uuidv7().replaceAll('-', '').slice(-16)}`)
    const progressLines: string[] = []
    const hooks = spec.run({
      id,
      append() {},
      updateProgress(line) { progressLines.push(line) },
    })
    const record: StubJobRecord = { id, spec, hooks, progressLines }
    records.set(id, record)
    order.push(record)
    if (interrupt === 'after') throw new Error('job registration failed after start')
    return id
  })

  const kill = vi.fn((id: JobId, caller?: SessionId, reason?: string): 'requested' | 'already-finished' => {
    killed.push({ id, ...(caller && { caller }), ...(reason && { reason }) })
    const record = records.get(id)
    if (!record) return 'already-finished'
    record.hooks.cancel(reason)
    return 'requested'
  })

  async function waitJob(id: JobId): Promise<JobOutcome> {
    const record = records.get(id)
    if (!record) throw new Error(`missing stub job ${id}`)
    return await record.hooks.done
  }

  return { jobs: { start, kill }, records, order, killed, start, kill, waitJob }
}

async function createHostFixture(options: {
  database?: HuaDb
  home?: string
  restore?: boolean
  durationMs?: number
  frameTimes?: readonly number[]
  interrupt?: 'before' | 'after'
  visionRoute?: local.VisionRoute
  accounting?: NonNullable<local.ReferenceAnalysisOptions['accounting']>
  onBeforeJobStart?: (spec: JobSpec) => void
} = {}) {
  const ownTemp = !options.home
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'hua-ref-analysis-'))
  const dbFixture = options.database ? undefined : openTestDatabase()
  const database = options.database ?? dbFixture!.database
  const durationMs = options.durationMs ?? 5000
  const frameTimes = options.frameTimes ?? [0, 1000, 2000, 3000]

  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (dbFixture) dbFixture.cleanup()
    if (ownTemp) await rm(home, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))

  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  const adapter = new ScriptedVisionAdapter()
  ctx.llm.registerAdapter([agentOptions.provider], adapter)
  await mountAgentLoopTestHarness(ctx)

  const defaultSessionId = SessionId('ref-analysis-session')
  const handles = new Map<SessionId, Awaited<ReturnType<typeof ctx.agents.create>>>()
  let closed = false
  async function openSession(id: SessionId, restore = false): Promise<Session> {
    const existing = handles.get(id)
    if (existing) return existing.agent.session
    const handle = restore
      ? await ctx.agents.createFromData(await ctx.sessionData.open(id, { mode: 'write' }), { mode: 'restore', agentOptions })
      : await ctx.agents.create({ sessionId: id, agentOptions })
    handles.set(id, handle)
    return handle.agent.session
  }
  async function close() {
    if (closed) return
    closed = true
    for (const handle of handles.values()) await handle.dispose()
    handles.clear()
    await ctx.fiber.dispose()
  }
  onTestFinished(close)
  let currentSession = await openSession(defaultSessionId, options.restore)

  const stubJobs = createStubJobs(options.interrupt)
  if (options.onBeforeJobStart) {
    const inner = stubJobs.jobs.start
    stubJobs.jobs.start = vi.fn((spec: JobSpec) => {
      options.onBeforeJobStart!(spec)
      return inner(spec)
    })
  }

  ctx.provide('huaDb', database)
  ctx.provide('restartGuard', createFakeRestartGuard())
  const probe = vi.fn(async (): Promise<unknown> => ({
    format: { duration: String(durationMs / 1000), format_name: 'mp4' },
    streams: [{ codec_type: 'video', width: 64, height: 32 }],
  }))
  const runFfmpeg = vi.fn(async () => frameTimes
    .map((time, index) => `frame:${index} pts:${time * 1000} pts_time:${(time / 1000).toFixed(3)}\nref=1`)
    .join('\n'))
  ctx.provide('ffmpeg', { resolve: vi.fn(), run: runFfmpeg, probe })
  await ctx.plugin(documents)
  await ctx.plugin(media)
  await ctx.plugin(local)

  vi.spyOn(ctx.mediaDerive, 'probe').mockImplementation(async () => ({
    mime: 'video/mp4', width: 64, height: 32, durationMs, fps: null, hasAudio: false,
  }))
  function deriveFrames<R extends media.DeriveRequest>(
    id: MediaObjectId,
    request: R,
  ): Promise<Extract<media.MediaDerivative, { kind: R['kind'] }>>
  function deriveFrames(id: MediaObjectId, request: media.DeriveRequest): Promise<media.MediaDerivative> {
    if (request.kind !== 'frames' || !('timesMs' in request)) throw new Error('unexpected derive kind')
    const frames = request.timesMs.map(timeMs => {
      const bytes = Buffer.from(`png-frame-${timeMs}`)
      return { timeMs, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
    return Promise.resolve({
      id: z.uuidv7().brand<'DerivationId'>().parse(uuidv7()),
      mediaId: id,
      width: 64,
      height: 32,
      durationMs,
      kind: 'frames' as const,
      frames,
      sha256: createHash('sha256').update(frames.map(frame => frame.sha256).join('')).digest('hex'),
    })
  }
  vi.spyOn(ctx.mediaDerive, 'derive').mockImplementation(deriveFrames)

  const scope = { kind: 'project', id: newProjectId() } as const
  let currentScope: documents.DocumentScope = scope
  const revokedMedia = new Set<MediaObjectId>()

  const storage = local.createReferenceStorage(ctx, {
    current: () => currentScope,
    canReadMedia: (_s, id) => !revokedMedia.has(id),
  })

  const attachments: local.VisionHost['attachments'] = {
    imageLimits: {
      maxImagesPerMessage: 8, maxImageBytes: 1024 * 1024, maxMessageImageBytes: 4 * 1024 * 1024,
      maxImageDimension: 2048, maxImagePixels: 4_000_000, mediaTypes: ['image/png'],
    },
    saveImages: vi.fn<local.VisionHost['attachments']['saveImages']>(async images => images.map(({ data }) => ({
      attachmentId: AttachmentId('sha256:' + createHash('sha256').update(data).digest('hex')),
      width: 64, height: 32, mediaType: 'image/png' as const, bytes: data.length,
    }))),
  }

  const evaluate = vi.fn<local.VisionHost['huaPolicy']['evaluate']>(() => ({ kind: 'allow' }))
  const progressEvents: RefProgress[] = []
  ctx.on('hua/reference/progress', event => { progressEvents.push(event) })

  const activeRoute = options.visionRoute ?? route
  const analysis = local.createReferenceAnalysis(
    ctx,
    {
      huaDb: ctx.huaDb,
      jobs: stubJobs.jobs,
      llm: ctx.llm,
      sessions: ctx.sessions,
      attachments,
      huaPolicy: { evaluate },
      logger: ctx.logger,
    },
    storage,
    { current: () => currentScope, session: () => currentSession },
    () => activeRoute,
    options.accounting ? { accounting: options.accounting } : {},
  )

  async function importVideo(tag: string) {
    const file = join(home, `${tag}.mp4`)
    await writeFile(file, `0000ftypmp42video-${tag}`)
    return ctx.mediaStore.importFile(file, { purpose: 'upload' })
  }

  async function prepareRun(overrideScope?: documents.DocumentScope, range = { startMs: 0, endMs: durationMs }) {
    const targetScope = overrideScope ?? currentScope
    const doc = ctx.documents.create(targetScope, { kind: 'storyboard', title: '分镜', content: '', author: 'person' })
    const video = await importVideo(uuidv7())
    const ref = storage.attach(targetScope, doc.id, video.id)
    const sample = await storage.sample(ref.referenceId, range)
    const input: AnalysisInput = {
      referenceId: ref.referenceId,
      sampleId: sample.sampleId,
      focus: ['style', 'camera'],
      model: baseInput.model,
      instructions: '保留节奏',
    }
    const quote = analysis.estimate(input)
    const key = reqKey()
    const approval: Approval = {
      sessionId: currentSession.id, key, fingerprint: quote.fingerprint, budget: quote.cost,
    }
    return { doc, video, ref, sample, input, quote, key, approval }
  }

  return {
    ctx, database, home, adapter, stubJobs, storage, analysis, progressEvents, evaluate, scope,
    revokedMedia, importVideo, prepareRun, openSession, close,
    selectScope: (next: documents.DocumentScope) => { currentScope = next },
    selectSession: async (id: SessionId) => { currentSession = await openSession(id); return currentSession },
    currentSession: () => currentSession,
  }
}

it('端到端分批派发、解析模型流、合并切点并持久化候选与用量', async () => {
  const host = await createHostFixture({ durationMs: 5000, frameTimes: [0, 1000, 2000, 3000] })
  const { ref, input, key, approval } = await host.prepareRun()
  // route.maxFrames = 3 -> 两批：[0, 1000, 2000] 和 [2000, 3000]，2000 毫秒为共享帧，后批覆盖描述。
  host.adapter.steps.push(
    { run: () => jsonStream([cut(0, { action: '开场' }), cut(1000), cut(2000, { action: '前批描述' })], { inputTokens: 200, outputTokens: 80 }) },
    { run: () => jsonStream([cut(2000, { action: '后批覆盖' }), cut(3000, { action: '尾镜' })], { inputTokens: 150, outputTokens: 60 }) },
  )

  const run = host.analysis.analyze(input, key, approval)
  expect(run).toMatchObject({ state: 'queued', seq: 1, done: 0, total: 2 })
  expect(host.ctx.restartGuard.inspect()).toEqual([{ kind: 'compose', count: 1 }])
  expect(host.stubJobs.start).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'hua-reference', owner: host.currentSession().id,
  }))
  // 登记后才进入异步执行
  expect(host.adapter.calls).toHaveLength(0)

  const outcome = await host.stubJobs.waitJob(run.jobId)
  expect(host.ctx.restartGuard.inspect()).toEqual([])
  expect(outcome).toMatchObject({ status: 'completed' })
  expect(host.adapter.calls).toHaveLength(2)

  // 验证单调递增的进度事件：queued(1) -> running(2) -> batch1(3) -> succeeded(4)
  expect(host.progressEvents.map(({ seq, state, done, total }) => ({ seq, state, done, total }))).toEqual([
    { seq: 1, state: 'queued', done: 0, total: 2 },
    { seq: 2, state: 'running', done: 0, total: 2 },
    { seq: 3, state: 'running', done: 1, total: 2 },
    { seq: 4, state: 'succeeded', done: 2, total: 2 },
  ])
  expect(host.stubJobs.order[0]?.progressLines).toEqual(['running 0/2', 'running 1/2'])

  // 通过 storage.read 翻页读取持久化候选
  const page1 = host.storage.read(ref.referenceId, { runId: run.runId, limit: 2 })
  expect(page1.run).toMatchObject({ runId: run.runId, state: 'succeeded', done: 2, total: 2, seq: 4 })
  expect(page1.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 1000], [1000, 2000]])
  if (!page1.nextCursor) throw new Error('缺少下一页游标')
  const page2 = host.storage.read(ref.referenceId, { runId: run.runId, limit: 2, cursor: page1.nextCursor })
  expect(page2.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[2000, 3000], [3000, 5000]])
  expect(page2.shots[0]?.action).toBe('后批覆盖')
  expect(page2.nextCursor).toBeUndefined()

  // 验证用量与 Session 请求回放记录
  const detail = host.analysis.getRun(run.runId)
  expect(detail).toMatchObject({
    state: 'succeeded',
    pendingBatch: null,
    unknownSpend: false,
    usage: {
      inputTokens: 350,
      outputTokens: 140,
      batchesSent: 2,
      batchesCompleted: 2,
      unknownSpend: false,
    },
  })
  expect(host.analysis.findRunByKey(host.scope, key)?.runId).toBe(run.runId)
  const logged = await local.readVisionRequests(host.currentSession())
  expect(logged).toHaveLength(2)
})

it('单批非法输出或截断时保留成功批次预览缺口，标记 failed 且不自动重发', async () => {
  const host = await createHostFixture({ durationMs: 5000, frameTimes: [0, 1000, 2000, 3000] })
  const { ref, input, key, approval } = await host.prepareRun()
  host.adapter.steps.push(
    { run: () => jsonStream([cut(0), cut(1000)]) },
    {
      run: async function* () {
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ cuts: [cut(2500)] }) } // 虚构切点 2500
        yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 30 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  )

  const run = host.analysis.analyze(input, key, approval)
  expect(await host.stubJobs.waitJob(run.jobId)).toMatchObject({ status: 'failed', detail: 'HUA_REF_INVALID_OUTPUT' })
  expect(host.ctx.restartGuard.inspect()).toEqual([])
  expect(host.adapter.calls).toHaveLength(2)

  const page = host.storage.read(ref.referenceId, { runId: run.runId, limit: 10 })
  expect(page.run).toMatchObject({ state: 'failed', errorCode: 'HUA_REF_INVALID_OUTPUT', done: 1, total: 2 })
  expect(page.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 1000], [1000, 2000]])

  const detail = host.analysis.getRun(run.runId)
  expect(detail.unknownSpend).toBe(false)
  expect(detail.limitations.join(' ')).toContain('第 2 批分析失败')
})

it('同键并发与重放只派发一次，异参冲突优先于忙碌，跨作用域可复用同键', async () => {
  const deferred = deferredSignal()
  let reentrantRun: ReturnType<typeof host.analysis.analyze> | undefined

  const host = await createHostFixture({
    durationMs: 2000,
    frameTimes: [0, 1000],
  })
  const prepared = await host.prepareRun()
  host.adapter.steps.push({
    run: async function* () {
      await deferred.promise
      yield* jsonStream([cut(0), cut(1000)])
    },
  })

  // 在首个进度事件同步回调中重入同键分析，验证不重复派发
  host.ctx.on('hua/reference/progress', event => {
    if (event.seq === 1 && !reentrantRun) {
      reentrantRun = host.analysis.analyze(
        { ...prepared.input, focus: ['camera', 'style', 'camera'] },
        prepared.key,
        prepared.approval,
      )
    }
  })

  const first = host.analysis.analyze(prepared.input, prepared.key, prepared.approval)
  expect(reentrantRun).toEqual(first)
  expect(host.stubJobs.start).toHaveBeenCalledOnce()

  // 异参冲突优先于忙碌（当前 first 仍为活跃运行）
  expect(() => host.analysis.analyze({ ...prepared.input, instructions: '改为暗调' }, prepared.key, prepared.approval))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_KEY_CONFLICT' }))
  const otherKey = reqKey()
  expect(() => host.analysis.analyze(prepared.input, otherKey, { ...prepared.approval, key: otherKey }))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_BUSY' }))

  deferred.resolve()
  await host.stubJobs.waitJob(first.jobId)
  expect(host.adapter.calls).toHaveLength(1)
  expect(host.analysis.analyze(prepared.input, prepared.key, prepared.approval)).toMatchObject({
    runId: first.runId, jobId: first.jobId, state: 'succeeded',
  })

  // 另一作用域可使用相同 key
  const otherScope = { kind: 'canvas', id: newCanvasId() } as const
  host.selectScope(otherScope)
  const other = await host.prepareRun(otherScope)
  host.adapter.steps.push({ run: () => jsonStream([cut(0), cut(1000)]) })
  const otherApproval: Approval = { ...other.approval, key: prepared.key }
  const second = host.analysis.analyze(other.input, prepared.key, otherApproval)
  expect(second.runId).not.toBe(first.runId)
  await host.stubJobs.waitJob(second.jobId)
})

it('取消阻止后续批次，迟到响应不得发布候选但仍核对用量，终态取消幂等', async () => {
  const host = await createHostFixture({ durationMs: 5000, frameTimes: [0, 1000, 2000, 3000] })
  const { ref, input, key, approval } = await host.prepareRun()
  const batch0Started = deferredSignal()
  const releaseLate = deferredSignal()

  host.adapter.steps.push({
    run: async function* () {
      batch0Started.resolve()
      await releaseLate.promise
      // 模拟无视 AbortSignal 的迟到成功响应与真实用量
      yield* jsonStream([cut(0), cut(1000), cut(2000)], { inputTokens: 210, outputTokens: 90 })
    },
  })

  const run = host.analysis.analyze(input, key, approval)
  await batch0Started.promise
  expect(host.ctx.restartGuard.inspect()).toEqual([{ kind: 'compose', count: 1 }])

  const cancelling = host.analysis.cancel(run.runId)
  expect(cancelling.state).toBe('cancelling')
  expect(host.ctx.restartGuard.inspect()).toEqual([{ kind: 'compose', count: 1 }])
  // 幂等重复取消不递增 seq
  expect(host.analysis.cancel(run.runId)).toEqual(cancelling)
  // cancelling 期间仍禁止解除绑定
  expect(() => { host.storage.detach(ref.referenceId) }).toThrow(expect.objectContaining({ code: 'HUA_REF_BUSY' }))

  releaseLate.resolve()
  expect(await host.stubJobs.waitJob(run.jobId)).toMatchObject({ status: 'killed' })
  expect(host.ctx.restartGuard.inspect()).toEqual([])
  // 第 2 批绝不派发
  expect(host.adapter.calls).toHaveLength(1)

  const page = host.storage.read(ref.referenceId, { runId: run.runId, limit: 10 })
  expect(page.shots).toEqual([])
  expect(page.run).toMatchObject({ runId: run.runId, state: 'cancelled', done: 0, total: 2 })
  expect(host.analysis.cancel(run.runId)).toEqual(page.run)

  // 迟到响应的用量仍然落库核对
  const detail = host.analysis.getRun(run.runId)
  expect(detail).toMatchObject({
    state: 'cancelled',
    unknownSpend: false,
    pendingBatch: null,
    usage: { inputTokens: 210, outputTokens: 90, batchesSent: 1, batchesCompleted: 0 },
  })
  host.storage.detach(ref.referenceId)
})

it('排队中取消零模型调用，且取消时若流异常中断无用量则标记未知费用', async () => {
  const host = await createHostFixture({ durationMs: 2000, frameTimes: [0, 1000] })
  const firstPrep = await host.prepareRun()
  const queued = host.analysis.analyze(firstPrep.input, firstPrep.key, firstPrep.approval)
  const cancelling = host.analysis.cancel(queued.runId)
  expect(cancelling.state).toBe('cancelling')
  expect(await host.stubJobs.waitJob(queued.jobId)).toMatchObject({ status: 'killed' })
  expect(host.adapter.calls).toHaveLength(0)
  expect(host.analysis.getRun(queued.runId)).toMatchObject({
    state: 'cancelled', unknownSpend: false, pendingBatch: null, usage: { batchesSent: 0 },
  })

  // 运行中取消且流按 signal 中止未返回 usage -> 标记 unknownSpend
  const secondPrep = await host.prepareRun()
  const entered = deferredSignal()
  host.adapter.steps.push({
    run: async function* (opts) {
      entered.resolve()
      await new Promise<void>((_, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
  })
  const running = host.analysis.analyze(secondPrep.input, secondPrep.key, secondPrep.approval)
  await entered.promise
  host.analysis.cancel(running.runId)
  expect(await host.stubJobs.waitJob(running.jobId)).toMatchObject({ status: 'killed' })
  expect(host.analysis.getRun(running.runId)).toMatchObject({
    state: 'cancelled', unknownSpend: true, pendingBatch: 0, usage: { batchesSent: 1, unknownSpend: true },
  })
})

it('请求发出后流中断标记未知费用，停止后续批次且同键绝不重发', async () => {
  const host = await createHostFixture({ durationMs: 5000, frameTimes: [0, 1000, 2000, 3000] })
  const { ref, input, key, approval } = await host.prepareRun()
  host.adapter.steps.push(
    { run: () => jsonStream([cut(0), cut(1000), cut(2000)], { inputTokens: 120, outputTokens: 40 }) },
    {
      run: async function* () {
        // 第 2 批发出后连接断开，未返回 finish 与 usage
        yield { type: 'text-delta', index: 0, text: '{"cuts":[' }
        throw new Error('ECONNRESET')
      },
    },
  )

  const run = host.analysis.analyze(input, key, approval)
  expect(await host.stubJobs.waitJob(run.jobId)).toMatchObject({ status: 'failed', detail: 'HUA_REF_OUTCOME_UNKNOWN' })
  expect(host.adapter.calls).toHaveLength(2)

  const detail = host.analysis.getRun(run.runId)
  expect(detail).toMatchObject({
    state: 'failed',
    errorCode: 'HUA_REF_OUTCOME_UNKNOWN',
    unknownSpend: true,
    pendingBatch: 1,
    done: 1,
    total: 2,
    usage: { inputTokens: 120, outputTokens: 40, batchesSent: 2, batchesCompleted: 1, unknownSpend: true },
  })
  // 第 1 批成功部分仍可只读预览
  const preview = host.storage.read(ref.referenceId, { runId: run.runId, limit: 10 })
  expect(preview.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 1000], [1000, 2000]])

  // 原键重放直接返回终态，不重发请求
  expect(host.analysis.analyze(input, key, approval)).toMatchObject({
    runId: run.runId, state: 'failed', errorCode: 'HUA_REF_OUTCOME_UNKNOWN',
  })
  expect(host.adapter.calls).toHaveLength(2)
})

it.each(['before', 'after'] as const)('job 派发中断（%s）时不调用模型且保留请求键防重', async stage => {
  const host = await createHostFixture({ durationMs: 2000, frameTimes: [0, 1000], interrupt: stage })
  const { input, key, approval } = await host.prepareRun()

  if (stage === 'before') {
    expect(() => host.analysis.analyze(input, key, approval)).toThrow(expect.objectContaining({ code: 'HUA_REF_STORAGE_FAILED' }))
    const recorded = host.analysis.findRunByKey(host.scope, key)
    expect(recorded).toMatchObject({ state: 'interrupted', jobId: null, unknownSpend: false })
    expect(() => host.analysis.analyze(input, key, approval)).toThrow(expect.objectContaining({ code: 'HUA_REF_OUTCOME_UNKNOWN' }))
  } else {
    const run = host.analysis.analyze(input, key, approval)
    expect(run).toMatchObject({ state: 'interrupted' })
    expect(host.analysis.analyze(input, key, approval)).toEqual(run)
  }
  expect(host.ctx.restartGuard.inspect()).toEqual([])

  await Promise.resolve()
  expect(host.adapter.calls).toHaveLength(0)
})

it('启动对账覆盖入队、请求发出、响应落库与终态四种中断点，重启后不自动重发', async () => {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const home = await mkdtemp(join(tmpdir(), 'hua-ref-restart-'))
  onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })

  // 第一次启动：构造 4 个绑定，分别停在 4 个状态点
  const first = await createHostFixture({ database, home, accounting: { quotaSource: () => 'cloud', record: vi.fn() } })
  const pQueued = await first.prepareRun()
  const pSent = await first.prepareRun()
  const pPartial = await first.prepareRun()
  const pDone = await first.prepareRun()

  // 1) 已终结成功运行
  first.adapter.steps.push(
    { run: () => jsonStream([cut(0), cut(1000), cut(2000)]) },
    { run: () => jsonStream([cut(2000), cut(3000)]) },
  )
  const doneRun = first.analysis.analyze(pDone.input, pDone.key, pDone.approval)
  await first.stubJobs.waitJob(doneRun.jobId)

  // 2) 请求发出后（running, pending_batch = 0）
  const sentEntered = deferredSignal()
  first.adapter.steps.push({ run: async function* () { sentEntered.resolve(); await new Promise(() => {}) } })
  const sentRun = first.analysis.analyze(pSent.input, pSent.key, pSent.approval)
  await sentEntered.promise

  // 3) 第 1 批响应落库后、第 2 批发出前（running, done = 1, pending_batch = NULL, 已有预览候选）
  const partialBatch1 = deferredSignal()
  first.adapter.steps.push(
    { run: () => jsonStream([cut(0), cut(1000), cut(2000)], { inputTokens: 90, outputTokens: 30 }) },
    { run: async function* () { partialBatch1.resolve(); await new Promise(() => {}) } },
  )
  const partialRun = first.analysis.analyze(pPartial.input, pPartial.key, pPartial.approval)
  await partialBatch1.promise
  // 清除第 2 批 pending_batch 模拟刚好停在两批之间
  database.transaction(db => {
    db.run('UPDATE reference_runs SET pending_batch=NULL WHERE id=?', [partialRun.runId])
  })

  // 4) 入队中（在备份快照前同步登记，尚未进入微任务执行）
  const queuedRun = first.analysis.analyze(pQueued.input, pQueued.key, pQueued.approval)

  // 不调用 first.analysis.dispose()，通过备份/重开同一 SQLite 文件模拟进程硬崩溃重启
  const backupPath = database.backup()
  const reopened = HuaDatabase.open({ ...Config({}), path: backupPath, backupDirectory: join(home, 'reopened-backups') })
  onTestFinished(() => { reopened.close() })
  // 释放旧实例并归还 Session 写锁
  first.analysis.dispose()
  await first.close()

  const record = vi.fn<NonNullable<local.ReferenceAnalysisOptions['accounting']>['record']>()
  const second = await createHostFixture({ database: reopened, home, restore: true, accounting: { quotaSource: () => 'byok', record } })
  second.selectScope(first.scope)

  // 对账已自动在 createReferenceAnalysis 启动时完成，不产生任何模型调用
  expect(second.adapter.calls).toHaveLength(0)
  expect(second.analysis.reconcile()).toEqual([])
  expect(record).toHaveBeenCalledTimes(2)
  const partial = record.mock.calls.find(([, entry]) => entry.runId === partialRun.runId)
  expect(partial?.[0]).toEqual(expect.anything())
  expect(partial?.[1]).toMatchObject({
    runId: partialRun.runId, sessionId: pPartial.approval.sessionId, model: pPartial.input.model,
    state: 'interrupted', source: 'cloud', usage: { inputTokens: 90, outputTokens: 30 },
  })

  // 1) 终态运行保持原样
  expect(second.analysis.getRun(doneRun.runId)).toMatchObject({ state: 'succeeded', seq: 4, done: 2, total: 2, unknownSpend: false })
  expect(second.storage.read(pDone.ref.referenceId, { runId: doneRun.runId, limit: 10 }).shots).toHaveLength(4)

  // 2) 入队中断：标 interrupted，无未知费用
  const reconciledQueued = second.analysis.getRun(queuedRun.runId)
  expect(reconciledQueued).toMatchObject({
    state: 'interrupted', unknownSpend: false, pendingBatch: null,
  })
  expect(reconciledQueued.errorCode).toBeUndefined()

  // 3) 请求发出后中断：标 interrupted + HUA_REF_OUTCOME_UNKNOWN + unknownSpend: true
  expect(second.analysis.getRun(sentRun.runId)).toMatchObject({
    state: 'interrupted', errorCode: 'HUA_REF_OUTCOME_UNKNOWN', unknownSpend: true, pendingBatch: 0,
  })

  // 4) 首批落库后中断：标 interrupted，无未知费用，保留首批只读候选
  const reconciledPartial = second.analysis.getRun(partialRun.runId)
  expect(reconciledPartial).toMatchObject({
    state: 'interrupted', unknownSpend: false, done: 1, total: 2,
  })
  expect(reconciledPartial.errorCode).toBeUndefined()
  expect(second.storage.read(pPartial.ref.referenceId, { runId: partialRun.runId, limit: 10 }).shots).toHaveLength(2)

  // 旧审批 + 旧键重放绝不自动重发
  expect(second.analysis.analyze(pSent.input, pSent.key, pSent.approval)).toMatchObject({
    runId: sentRun.runId, state: 'interrupted', errorCode: 'HUA_REF_OUTCOME_UNKNOWN',
  })
  expect(second.adapter.calls).toHaveLength(0)

  // 用户确认后用新采样和新键可发起新运行
  const freshSample = await second.storage.sample(pSent.ref.referenceId, { startMs: 0, endMs: 5000 })
  const freshInput: AnalysisInput = { ...pSent.input, sampleId: freshSample.sampleId }
  const freshQuote = second.analysis.estimate(freshInput)
  const freshKey = reqKey()
  const freshApproval: Approval = {
    sessionId: second.currentSession().id, key: freshKey, fingerprint: freshQuote.fingerprint, budget: freshQuote.cost,
  }
  second.adapter.steps.push(
    { run: () => jsonStream([cut(0), cut(1000), cut(2000)]) },
    { run: () => jsonStream([cut(2000), cut(3000)]) },
  )
  const freshRun = second.analysis.analyze(freshInput, freshKey, freshApproval)
  expect(freshRun.runId).not.toBe(sentRun.runId)
  expect(await second.stubJobs.waitJob(freshRun.jobId)).toMatchObject({ status: 'completed' })
  void path
})

it('宿主销毁与第二批派发前超预算均立即止损并准确区分未知费用', async () => {
  // 1) owner disposed 发生在请求发出后：立即结算 interrupted + HUA_REF_OUTCOME_UNKNOWN，不阻塞 teardown
  const teardownHost = await createHostFixture({ durationMs: 2000, frameTimes: [0, 1000] })
  const prep1 = await teardownHost.prepareRun()
  const sent = deferredSignal()
  teardownHost.adapter.steps.push({
    run: async function* () {
      sent.resolve()
      await new Promise(() => {})
    },
  })
  const run1 = teardownHost.analysis.analyze(prep1.input, prep1.key, prep1.approval)
  await sent.promise
  teardownHost.stubJobs.records.get(run1.jobId)?.hooks.cancel('owner disposed')
  expect(await teardownHost.stubJobs.waitJob(run1.jobId)).toMatchObject({ status: 'failed', detail: 'HUA_REF_OUTCOME_UNKNOWN' })
  expect(teardownHost.analysis.getRun(run1.runId)).toMatchObject({
    state: 'interrupted', errorCode: 'HUA_REF_OUTCOME_UNKNOWN', unknownSpend: true, pendingBatch: 0,
  })

  // 2) 第 1 批成功后、第 2 批派发前预算不足：停止第 2 批，零未知费用，保留第 1 批只读候选
  const budgetHost = await createHostFixture({ durationMs: 5000, frameTimes: [0, 1000, 2000, 3000] })
  const prep2 = await budgetHost.prepareRun()
  let batch0Done = false
  budgetHost.adapter.steps.push({
    run: () => {
      batch0Done = true
      return jsonStream([cut(0), cut(1000), cut(2000)], { inputTokens: 100, outputTokens: 40 })
    },
  })
  budgetHost.evaluate.mockImplementation(() => batch0Done
    ? { kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' }
    : { kind: 'allow' })
  const run2 = budgetHost.analysis.analyze(prep2.input, prep2.key, prep2.approval)
  expect(await budgetHost.stubJobs.waitJob(run2.jobId)).toMatchObject({ status: 'failed', detail: 'HUA_REF_APPROVAL_REQUIRED' })
  expect(budgetHost.adapter.calls).toHaveLength(1)
  expect(budgetHost.analysis.getRun(run2.runId)).toMatchObject({
    state: 'failed', errorCode: 'HUA_REF_APPROVAL_REQUIRED', unknownSpend: false, pendingBatch: null, done: 1, total: 2,
  })
  expect(budgetHost.storage.read(prep2.ref.referenceId, { runId: run2.runId, limit: 10 }).shots).toHaveLength(2)

  // 3) max-tokens 截断记为坏批次 HUA_REF_INVALID_OUTPUT，不自动重发
  const truncHost = await createHostFixture({ durationMs: 2000, frameTimes: [0, 1000] })
  const prep3 = await truncHost.prepareRun()
  truncHost.adapter.steps.push({
    run: async function* () {
      yield { type: 'text-delta', index: 0, text: '{"cuts":[{"timeMs":0' }
      yield { type: 'usage', usage: { inputTokens: 90, outputTokens: 200 } }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    },
  })
  const run3 = truncHost.analysis.analyze(prep3.input, prep3.key, prep3.approval)
  expect(await truncHost.stubJobs.waitJob(run3.jobId)).toMatchObject({ status: 'failed', detail: 'HUA_REF_INVALID_OUTPUT' })
  expect(truncHost.adapter.calls).toHaveLength(1)
  expect(truncHost.analysis.getRun(run3.runId)).toMatchObject({
    state: 'failed', errorCode: 'HUA_REF_INVALID_OUTPUT', unknownSpend: false, pendingBatch: null,
  })
})

describe('referenceVideoContract（本地存储 + 分析编排）', () => {
  referenceVideoContract(async () => {
    const host = await createHostFixture({
      durationMs: 2000,
      frameTimes: [0, 1000],
      visionRoute: { ...route, maxFrames: 4 },
    })
    const homeScope = host.scope
    const otherScope = { kind: 'canvas', id: newCanvasId() } as const
    const homeDoc = host.ctx.documents.create(homeScope, { kind: 'storyboard', title: '主分镜', content: '', author: 'person' })
    const otherDoc = host.ctx.documents.create(otherScope, { kind: 'storyboard', title: '他域分镜', content: '', author: 'person' })
    const homeMedia = await host.importVideo('home-main')
    const secondMedia = await host.importVideo('home-second')
    const otherMedia = await host.importVideo('other-main')

    const allowedByScope = new Map<string, Set<MediaObjectId>>([
      [`${homeScope.kind}:${homeScope.id}`, new Set([homeMedia.id, secondMedia.id])],
      [`${otherScope.kind}:${otherScope.id}`, new Set([otherMedia.id])],
    ])
    let activeScope: documents.DocumentScope = homeScope
    let activeSession = host.currentSession()

    const scopedStorage = local.createReferenceStorage(host.ctx, {
      current: () => activeScope,
      canReadMedia: (scope, id) => allowedByScope.get(`${scope.kind}:${scope.id}`)?.has(id) ?? false,
    })

    const attachments: local.VisionHost['attachments'] = {
      imageLimits: {
        maxImagesPerMessage: 8, maxImageBytes: 1024 * 1024, maxMessageImageBytes: 4 * 1024 * 1024,
        maxImageDimension: 2048, maxImagePixels: 4_000_000, mediaTypes: ['image/png'],
      },
      saveImages: async images => images.map(({ data }) => ({
        attachmentId: AttachmentId('sha256:' + createHash('sha256').update(data).digest('hex')),
        width: 64, height: 32, mediaType: 'image/png' as const, bytes: data.length,
      })),
    }

    const scopedAnalysis = local.createReferenceAnalysis(
      host.ctx,
      {
        huaDb: host.ctx.huaDb,
        jobs: host.stubJobs.jobs,
        llm: host.ctx.llm,
        sessions: host.ctx.sessions,
        attachments,
        huaPolicy: { evaluate: () => ({ kind: 'allow' }) },
        logger: host.ctx.logger,
      },
      scopedStorage,
      { current: () => activeScope, session: () => activeSession },
      () => ({ ...route, maxFrames: 4 }),
    )

    // 控制每个运行的模型流：start 等待进入流，finish 放行两镜成功响应
    const gates = new Map<RefRunId, { entered: DeferredSignal; release: DeferredSignal; jobId: JobId }>()
    const pendingRuns: RefRunId[] = []

    host.adapter.defaultReply = () => {
      const runId = pendingRuns.shift()
      const gate = runId ? gates.get(runId) : undefined
      return (async function* () {
        gate?.entered.resolve()
        if (gate) await gate.release.promise
        yield* jsonStream([cut(0), cut(1000)])
      })()
    }

    const service: ReferenceVideo = {
      list: scope => scopedStorage.list(scope),
      attach: (scope, documentId, mediaId) => scopedStorage.attach(scope, documentId, mediaId),
      read: (id, query) => scopedStorage.read(id, query),
      sample: (id, range) => scopedStorage.sample(id, range),
      estimate: input => scopedAnalysis.estimate(input),
      analyze: (input, key, approval) => {
        const run = scopedAnalysis.analyze(input, key, approval)
        if (run.state === 'queued' && !gates.has(run.runId)) {
          gates.set(run.runId, {
            entered: deferredSignal(),
            release: deferredSignal(),
            jobId: run.jobId,
          })
          pendingRuns.push(run.runId)
        }
        return run
      },
      cancel: runId => scopedAnalysis.cancel(runId),
      detach: id => { scopedStorage.detach(id) },
      save: scopedStorage.save,
    }

    // 预建 'other' 会话供契约测试切换
    const otherSession = await host.openSession(SessionId('other'))
    const sessionsById = new Map<SessionId, Session>([
      [activeSession.id, activeSession],
      [otherSession.id, otherSession],
    ])

    return {
      service,
      documents: host.ctx.documents,
      home: { scope: homeScope, documentId: homeDoc.id, mediaId: homeMedia.id },
      other: { scope: otherScope, documentId: otherDoc.id, mediaId: otherMedia.id },
      secondMediaId: secondMedia.id,
      sessionId: activeSession.id,
      model: baseInput.model,
      select: scope => { activeScope = scope },
      selectSession: id => {
        const found = sessionsById.get(id)
        if (!found) throw new Error(`unexpected session ${id}`)
        activeSession = found
      },
      start: async runId => {
        const gate = gates.get(runId)
        if (gate) await gate.entered.promise
      },
      finish: async runId => {
        const gate = gates.get(runId)
        if (!gate) return
        gate.release.resolve()
        await host.stubJobs.waitJob(gate.jobId)
      },
    }
  })
})

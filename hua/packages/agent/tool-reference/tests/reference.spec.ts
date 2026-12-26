/** 无密钥的真实工具、审批、分批分析和 Session 回放。 */
import { verifyHandoff } from './handoff.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { JobId, type JobHooks, type JobSpec } from '@deepseek-ai/dsh-jobs'
import { createToolResultMessage, LlmAdapter, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import type {} from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import * as documents from '@hua/documents'
import { newMediaObjectId, newNodeId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import * as policy from '@hua/policy'
import { readVisionRequests, type VisionHost } from '@hua/reference-video-local'
import * as usage from '@hua/usage'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as host from '../src/host.ts'
import * as tools from '../src/index.ts'

const sessionId = SessionId('ref-session')
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const route = { provider: 'recorded', model: 'vision', maxFrames: 3, maxOutputTokens: 512,
  tokensPerFrame: 100, messageOverheadTokens: 20, currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2 } as const
function cut(timeMs: number) {
  return { timeMs, framing: '中景', camera: '固定', action: '推门', transition: '切', refs: [], videoPrompt: '推门进屋', limitations: [] }
}

class Vision extends LlmAdapter {
  calls = 0
  bad = false
  beforeReply?: () => Promise<void>
  override async resolveModel() {
    return { provider: route.provider, id: route.model, name: 'Vision', inputModalities: ['image'] as const, context: { contextWindow: 8192 } }
  }

  async * stream(): AsyncIterable<StreamChunk> {
    await this.beforeReply?.()
    const cuts = this.calls++ === 0 ? [cut(0), cut(1000)] : [cut(this.bad ? 2500 : 2000)]
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ cuts }) }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 25 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function setup(content = '', sampleFromPanel = false, sessionBudget = 10) {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  const home = await mkdtemp(join(tmpdir(), 'hua-419-'))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    cleanup()
    await rm(home, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })
  vi.stubEnv('HUA_HOME', home)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  const vision = new Vision()
  ctx.llm.registerAdapter([route.provider], vision)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  ctx.provide('huaDb', database)
  await ctx.plugin(usage)
  await ctx.plugin(kit)
  await ctx.plugin(Approval)
  await ctx.plugin(policy, { sessionBudget })
  await ctx.plugin(documents)
  await ctx.plugin(canvas)
  ctx.provide('storyAssets', { resolveRef: vi.fn((_scope, token) => token === '@char_lin') })
  ctx.provide('connections', { sourceFor: () => 'byok', resolveSource: () => 'byok' })
  ctx.provide('ffmpeg', {
    resolve: vi.fn(),
    probe: async () => ({ format: { duration: '6', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }),
    run: async () => [0, 1, 2, 3].map(i => `frame:${i} pts:${i * 1000000} pts_time:${i}\nref=1`).join('\n'),
  })
  await ctx.plugin(media)
  const cache = new Map<number, Buffer>()
  const metadata = { mime: 'video/mp4', durationMs: 6000, fps: null, width: 64, height: 32, hasAudio: false } as const
  const probe = vi.spyOn(ctx.mediaDerive, 'probe').mockResolvedValue(metadata)
  function derive<R extends media.DeriveRequest>(id: MediaObjectId, request: R): Promise<Extract<media.MediaDerivative, { kind: R['kind'] }>>
  async function derive(id: MediaObjectId, request: media.DeriveRequest): Promise<media.MediaDerivative> {
    if (request.kind !== 'frames' || !('timesMs' in request)) throw new Error('unexpected derive')
    const frames = request.timesMs.map(timeMs => {
      const bytes = Buffer.from(`png-${timeMs}`)
      cache.set(timeMs, bytes)
      return { timeMs, bytes, sha256: digest(bytes) }
    })
    return { id: z.uuidv7().brand<'DerivationId'>().parse(uuidv7()), kind: 'frames', mediaId: id, frames,
      durationMs: 6000, width: 64, height: 32, sha256: digest(Buffer.concat(frames.map(frame => frame.bytes))) }
  }
  vi.spyOn(ctx.mediaDerive, 'derive').mockImplementation(derive)
  const attachments = new Map<string, Uint8Array>()
  ctx.provide('attachments', {
    imageLimits: { maxImagesPerMessage: 8, maxImageBytes: 4096, maxMessageImageBytes: 8192,
      maxImageDimension: 2048, maxImagePixels: 4000000, mediaTypes: ['image/png'] },
    saveImages: async images => images.map(({ data }) => {
      const attachmentId = AttachmentId('sha256:' + digest(data))
      attachments.set(attachmentId, Buffer.from(data))
      return { attachmentId, width: 64, height: 32, mediaType: 'image/png', bytes: data.length }
    }),
  } satisfies VisionHost['attachments'])
  const jobs: JobHooks[] = []
  const start = vi.fn((spec: JobSpec) => {
    const id = JobId(`hua-reference-${jobs.length}`)
    jobs.push(spec.run({ id, append: vi.fn(), updateProgress: vi.fn() }))
    return id
  })
  ctx.provide('jobs', { start, kill: vi.fn() })
  await ctx.plugin(host, { routes: [route] })
  await ctx.plugin(tools)
  const approval = vi.fn<() => Promise<'allowed-once' | 'rejected'>>().mockResolvedValue('allowed-once')
  ctx.on('approval/request', approval)
  agent.session.append('turn/start', { turn: 1 })
  const { id } = ctx.canvas.create({ title: '分镜' })
  ctx.canvas.bindSession(id, sessionId)
  const file = join(home, 'reference.mp4')
  await writeFile(file, '0000ftypmp42video')
  const video = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  const doc = ctx.documents.create({ kind: 'canvas', id }, { kind: 'storyboard', title: '分镜', content, author: 'person' })
  const mediaId = video.id
  const readCanvas = vi.spyOn(ctx.canvas, 'read').mockReturnValue({ id, seq: 1, edges: [], nodes: [{
    id: newNodeId(), createdBy: 'person', frame: { position: { x: 0, y: 0 } },
    data: { nodeType: 'local_upload', title: '原片', media: { kind: 'video', mimeType: 'video/mp4', mediaObjectId: mediaId } },
  }] })
  let seq = 0
  async function invoke(name: string, args: object) {
    const callId = ToolCallId(`ref-${seq++}`)
    const result = await executeModelToolFixture(ctx, { name: name.endsWith('_task') ? name : 'reference_' + name, agent, callId, arguments: args, signal: new AbortController().signal })
    const message = createToolResultMessage({ callId, content: result.content, isError: result.isError })
    agent.session.append('tool/result', { turn: 1, step: seq, message, ...result.meta && { meta: result.meta } }, { surfaceOp: 'append' })
    return result
  }
  const attached = await invoke('attach', { mediaId, documentId: doc.id })
  expect(attached.isError, JSON.stringify(attached)).toBe(false)
  const { referenceId } = z.object({ referenceId: z.string() }).parse(attached.meta)
  const sampled = sampleFromPanel
    ? { meta: await ownerPanel(ctx).sample(sessionId, referenceId, 0, 6000) }
    : await invoke('sample', { referenceId, startMs: 0, endMs: 6000 })
  expect(sampled.meta).toMatchObject(sampleFromPanel ? { times: [0, 1000, 2000, 3000] } : { frameCount: 4, timesMs: [0, 1000, 2000, 3000] })
  const { sampleId } = z.object({ sampleId: z.string() }).parse(sampled.meta)
  const input = { referenceId, sampleId, model: 'recorded/vision', focus: ['camera'], instructions: '保留节奏' }
  async function replay() {
    const events = structuredClone(await agent.session.readEvents())
    expect(cache.size).toBe(4)
    cache.clear()
    const fixture = ctx.isolate('sessionData')
    await fixture.plugin(MemorySessionDataService)
    const restored = replaySessionFixture(fixture, { id: sessionId, events, eventState: 'detached', inheritedEventCount: SessionLogOffset(0),
      header: { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: 1, cwd: '/test', isSeeded: false } })
    const results = (await restored.readEvents()).filter(event => event.type === 'tool/result')
    for (const result of results) expect(restored.deriveMessages()).toContainEqual(result.data.message)
    const requests = await readVisionRequests(restored)
    for (const request of requests) {
      for (const frame of request.frames) expect(digest(attachments.get('sha256:' + frame.sha256)!)).toBe(frame.sha256)
    }
    expect(cache.size).toBe(0)
    return { results, requests }
  }
  return { canvasId: id, ctx, agent, invoke, input, referenceId, probe, metadata, doc, jobs, start, vision, approval, replay, readCanvas }
}

it('拒绝越权媒体、模型注入的审批与拒批，清缓存后保留拒绝摘要', async () => {
  const { invoke, input, doc, start, approval, vision, replay } = await setup()
  expect((await invoke('attach', { mediaId: newMediaObjectId(), documentId: doc.id })).isError).toBe(true)
  expect((await invoke('analyze', { ...input, approval: {} })).isError).toBe(true)
  expect(approval).not.toHaveBeenCalled()
  approval.mockResolvedValue('rejected')
  const denied = await invoke('analyze', input)
  expect(denied.isError).toBe(true)
  expect(approval).toHaveBeenCalledOnce()
  expect(start).not.toHaveBeenCalled()
  const { results, requests } = await replay()
  expect(results.at(-1)?.data.message.content).toEqual(denied.content)
  expect(JSON.stringify(denied.content)).toContain('拒绝')
  expect(requests).toHaveLength(0)
  expect(vision.calls).toBe(0)
})

it('参考片工具返回后首批仍在等待，第二次超预算分析不审批、不派发', async () => {
  const budget = 0.004068
  const { ctx, agent, invoke, input, jobs, vision, approval, start } = await setup('', false, budget)
  const reply = Promise.withResolvers<undefined>()
  const waiting = vi.fn(() => reply.promise)
  vision.beforeReply = waiting
  const submitted = await invoke('analyze', input)
  expect(submitted.meta).toMatchObject({ amount: budget, currency: 'CNY' })
  await vi.waitFor(() => { expect(waiting).toHaveBeenCalledOnce() })
  const evaluate = (amount: number) => ctx.huaPolicy.evaluate(agent.session, 'chain_run', { amount, currency: 'CNY', metrics: {} }).kind
  expect(evaluate(budget)).toBe('deny_budget')
  expect(ctx.huaUsage.summary({ sessionId }).groups).toEqual([])
  expect(await invoke('analyze', input)).toMatchObject({
    isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
  })
  expect(approval).toHaveBeenCalledOnce()
  expect(start).toHaveBeenCalledOnce()
  expect(waiting).toHaveBeenCalledOnce()
  reply.resolve(undefined)
  await jobs[0]!.done
  expect(vision.calls).toBe(2)
  expect(ctx.huaUsage.summary({ sessionId }).groups).toMatchObject([{ calls: 1, costRef: 0.0003 }])
  expect(evaluate(0.003768)).toBe('require_approval')
  expect(evaluate(0.003769)).toBe('deny_budget')
})

it.each([false, true])('三镜录制回复，坏批=%s，清缓存后保留审批、请求和工具卡片', async bad => {
  const { ctx, agent, invoke, input, referenceId, jobs, vision, replay } = await setup()
  vision.bad = bad
  const submitted = await invoke('analyze', input)
  expect(submitted.isError, JSON.stringify(submitted)).toBe(false)
  expect(submitted.meta).toMatchObject({ frameCount: 5, currency: 'CNY' })
  const { runId, summary } = z.object({ runId: z.string(), amount: z.number(), summary: z.string() }).parse(submitted.meta)
  expect(summary).toContain('不发送原片或音轨')
  const approval = (await agent.session.readEvents()).find(event => event.type === 'hua/approval')
  expect(approval?.data.target).toContain('5 张静帧')
  expect(approval?.data.estimate).toMatchObject({ currency: 'CNY' })
  await jobs[0]!.done
  expect(ctx.huaUsage.summary({ sessionId }).groups).toMatchObject([{ currency: 'CNY', costRef: 0.0003, quantity: 250 }])
  const page = await invoke('read', { referenceId, runId })
  expect(page.meta).toMatchObject({ run: bad ? { state: 'failed', done: 1, errorCode: 'HUA_REF_INVALID_OUTPUT' } : { state: 'succeeded', done: 2 } })
  if (bad) {
    const { run } = z.object({ run: z.object({ limitations: z.array(z.string()) }) }).parse(page.meta)
    expect(run.limitations).toContainEqual(expect.stringContaining('第 2 批分析失败'))
  }
  expect(z.object({ shots: z.array(z.object({})) }).parse(page.meta).shots).toHaveLength(bad ? 2 : 3)
  const { results, requests } = await replay()
  expect(requests).toHaveLength(2)
  expect(results.at(-2)?.data.meta).toEqual(submitted.meta)
  expect(results.at(-1)?.data.meta).toEqual(page.meta)
  expect(vision.calls).toBe(2)
  expect(await invoke('check_task', { taskId: runId })).toMatchObject({
    isError: false, value: {
      taskId: runId, kind: 'reference', status: bad ? 'failed' : 'succeeded',
      resultIds: [referenceId], progress: { completed: bad ? 1 : 2, total: 2 },
      cost: { currency: 'CNY', amount: 0.0003 },
    },
  })
})

it.each(['failed', 'interrupted'] as const)('首批后撤权或在调用外释放作业，%s 仍只结算原会话首批', async terminal => {
  const { ctx, invoke, input, jobs, vision, readCanvas } = await setup()
  const disposeOwner = AsyncLocalStorage.bind(() => { jobs[0]!.cancel('owner disposed') })
  const states: string[] = []
  ctx.on('hua/reference/progress', ({ state, done }) => {
    states.push(state)
    if (state !== 'running' || done !== 1) return
    if (terminal === 'failed') {
      readCanvas.mockImplementation(id => ({ id, seq: 2, edges: [], nodes: [] }))
    } else {
      vi.spyOn(ctx.connections, 'sourceFor').mockReturnValue('cloud')
      disposeOwner()
    }
  })
  const submitted = await invoke('analyze', input)
  expect(submitted.isError).toBe(false)
  await jobs[0]!.done
  expect(states.at(-1)).toBe(terminal)
  expect(vision.calls).toBe(1)
  disposeOwner()
  expect(ctx.huaUsage.summary({ sessionId }).groups).toMatchObject([
    { calls: 1, quantity: 125, costRef: 0.00015, currency: 'CNY' },
  ])
  expect(ctx.huaUsage.breakdown({ sessionId }).rows).toMatchObject([
    { modelKey: input.model, source: 'byok', calls: 1, [terminal === 'failed' ? 'failed' : 'unknown']: 1 },
  ])
})

it('草稿版本、五镜游标与按镜全文，解除后保留 DOC', async () => {
  const { invoke, referenceId, doc, ctx, approval } = await setup()
  expect((await invoke('read', {})).meta).toMatchObject({ bindings: [{ referenceId }] })
  const videoPrompt = '长提示'.repeat(500)
  const edits = Array.from({ length: 6 }, (_, i) => {
    const { timeMs, ...fields } = cut(i * 1000)
    return { kind: 'add', shot: { ...fields, startMs: timeMs, endMs: timeMs + 1000, frameMs: [timeMs], videoPrompt } }
  })
  const saved = await invoke('save', { referenceId, expectedVersion: 1, edits })
  expect(saved.meta, JSON.stringify(saved)).toMatchObject({ documentId: doc.id, version: 2 })
  expect((await invoke('save', { referenceId, expectedVersion: 1, edits })).isError).toBe(true)
  expect((await invoke('read', { referenceId, limit: 6 })).isError).toBe(true)
  const page = await invoke('read', { referenceId })
  const { shots, nextCursor } = z.object({ shots: z.array(z.object({ shotId: z.string(), truncated: z.literal(true) })), nextCursor: z.string() }).parse(page.meta)
  expect(shots).toHaveLength(5)
  expect(JSON.stringify(page.content)).not.toContain(videoPrompt)
  const last = await invoke('read', { referenceId, cursor: nextCursor })
  expect(last.meta).toMatchObject({ shots: [{ truncated: true }] })
  expect((await invoke('read', { referenceId, shotId: shots[0]!.shotId })).meta).toMatchObject({ shots: [{ videoPrompt }] })
  expect((await invoke('detach', { referenceId })).meta).toMatchObject({ retainedDocumentId: doc.id })
  expect(ctx.documents.read(doc.id).version).toBe(2)
  expect(approval).not.toHaveBeenCalled()
})

it('获批前换帧后停止，重新审批的运行可取消且不会再请求花费', async () => {
  const { invoke, referenceId, input, approval, vision, start } = await setup()
  let replacement = ''
  approval.mockImplementationOnce(async () => {
    const sample = await invoke('sample', { referenceId, startMs: 0, endMs: 3000 })
    replacement = z.object({ sampleId: z.string() }).parse(sample.meta).sampleId
    return 'allowed-once'
  })
  expect((await invoke('analyze', input)).isError).toBe(true)
  expect(vision.calls).toBe(0)
  expect(start).not.toHaveBeenCalled()
  const approved = await invoke('analyze', { ...input, sampleId: replacement })
  const { runId } = z.object({ runId: z.string() }).parse(approved.meta)
  const cancelled = await invoke('cancel_task', { taskId: runId })
  expect(cancelled.meta).toMatchObject({ taskId: runId, cost: { currency: 'CNY' } })
  expect(z.object({ status: z.string() }).parse(cancelled.meta).status).toMatch(/^cancell(ing|ed)$/)
  expect(approval).toHaveBeenCalledTimes(2)
})

function ownerPanel(ctx: Context) {
  const panel = ctx.referenceRemote
  Object.defineProperty(Reflect.get(panel, 'ctx'), 'invocation', {
    value: { peer: { principal: { kind: 'owner' }, signal: new AbortController().signal } }, configurable: true,
  })
  return panel
}

it('普通 CHN 分镜可估价并读取候选，原稿不变', async () => {
  const content = '#shot 1 [sh_a1b2] - 渡口清晨\nduration: 6s\nsource: 剧本第1场\n---\n渡船靠岸\n--- keyframe ---\n渡口'
  const { ctx, input, doc, jobs } = await setup(content)
  const panel = ownerPanel(ctx)
  expect(panel.read(sessionId, input.referenceId)).toMatchObject({ unreadableDraft: true, shots: [] })
  await panel.analyze(sessionId, input, await panel.estimate(sessionId, input), 'chn')
  await jobs[0]!.done
  const snapshot = panel.read(sessionId, input.referenceId)
  expect(snapshot.run?.state).toBe('succeeded')
  expect(snapshot.shots.length).toBeGreaterThan(0)
  expect(ctx.documents.read(doc.id)).toMatchObject({ version: 1, content })
})

it('运行中修改正文后重新读取进度并取消，保留修改', async () => {
  const { ctx, input, doc, jobs, vision } = await setup()
  const panel = ownerPanel(ctx)
  const content = '未完成的分镜'
  ctx.on('hua/reference/progress', ({ state, done }) => {
    if (state !== 'running' || done !== 1) return
    ctx.documents.save(doc.id, content, { expectedVersion: 1, author: 'person' })
    const snapshot = panel.read(sessionId, input.referenceId)
    if (snapshot.unreadableDraft && snapshot.run?.done === 1) panel.cancel(sessionId, snapshot.run.id)
  })
  await panel.analyze(sessionId, input, await panel.estimate(sessionId, input), 'edit')
  await jobs[0]!.done
  expect(panel.read(sessionId, input.referenceId).run?.state).toBe('cancelled')
  expect(vision.calls).toBe(1)
  expect(ctx.documents.read(doc.id)).toMatchObject({ version: 2, content })
})

it('面板仅允许本机所有者复用工具采样，拒绝变价且不伪造工具调用', async () => {
  const { ctx, input, jobs, start } = await setup()
  const panel = ctx.referenceRemote
  expect(() => panel.list(sessionId)).toThrow('HUA_REF_NOT_FOUND')
  ownerPanel(ctx)
  expect(panel.list(sessionId).bindings[0]?.id).toBe(input.referenceId)
  const stop = new AbortController()
  const stream = panel.watch(sessionId, stop.signal)[Symbol.asyncIterator]()
  expect(await stream.next()).toEqual({ value: 'catalog', done: false })
  const offer = await panel.estimate(sessionId, input)
  await expect(panel.analyze(sessionId, input, { ...offer, amount: offer.amount + 1 }, 'key')).rejects.toThrow('HUA_REF_APPROVAL_REQUIRED')
  expect(start).not.toHaveBeenCalled()
  await panel.analyze(sessionId, input, offer, 'key')
  expect(await stream.next()).toEqual({ value: 'progress', done: false })
  stop.abort()
  expect((await stream.next()).done).toBe(true)
  expect(start.mock.calls[0]?.[0].toolCall).toBeUndefined()
  await jobs[0]!.done
  expect(panel.read(sessionId, input.referenceId).run).toMatchObject({ state: 'succeeded' })
})

it('工具分析期间拒绝面板换区间和较早发起的采样写回，两批仍使用已审批采样', async () => {
  const { ctx, input, invoke, jobs, vision, probe, metadata } = await setup()
  const panel = ownerPanel(ctx)
  const probing = Promise.withResolvers<undefined>()
  const resume = Promise.withResolvers<undefined>()
  probe.mockImplementationOnce(async () => {
    probing.resolve(undefined)
    await resume.promise
    return metadata
  })
  const pending = panel.sample(sessionId, input.referenceId, 1000, 6000)
  await probing.promise
  const sending = Promise.withResolvers<undefined>()
  const reply = Promise.withResolvers<undefined>()
  vision.beforeReply = () => { sending.resolve(undefined); return reply.promise }
  try {
    expect((await invoke('analyze', input)).isError).toBe(false)
    await sending.promise
    resume.resolve(undefined)
    await expect(pending).rejects.toThrow('HUA_REF_BUSY')
    const calls = probe.mock.calls.length
    await expect(panel.sample(sessionId, input.referenceId, 1000, 6000)).rejects.toThrow('HUA_REF_BUSY')
    expect(probe).toHaveBeenCalledTimes(calls)
  } finally {
    resume.resolve(undefined)
    reply.resolve(undefined)
    await jobs[0]?.done
  }
  expect(vision.calls).toBe(2)
  expect(panel.read(sessionId, input.referenceId).run).toMatchObject({ state: 'succeeded', done: 2 })
  expect((await panel.sample(sessionId, input.referenceId, 1000, 6000)).sampleId).not.toBe(input.sampleId)
})

it('参考片三镜从面板采样、Agent 分析到人改、插入、独立运行与重编', async () => {
  const { ctx, canvasId, input, invoke, jobs, vision, referenceId, readCanvas } = await setup('', true)
  const panel = ownerPanel(ctx)
  const submitted = await invoke('analyze', input)
  expect(submitted.isError, JSON.stringify(submitted)).toBe(false)
  await jobs[0]!.done
  const candidate = panel.readEditor(sessionId, referenceId)
  const { runId, shots } = candidate
  if (!runId || !shots[1]) throw new Error('未收到候选')
  expect(shots).toHaveLength(3)
  const version = panel.save(sessionId, referenceId, candidate.version, [
    ...shots.map(({ shotId }) => ({ kind: 'adopt' as const, shotId, runId })),
    ...shots.map(({ shotId }) => ({ kind: 'update' as const, shotId, fields: { imagePrompt: '港口' } })),
    { kind: 'update', shotId: shots[1].shotId, fields: { refs: ['@char_lin'], imagePrompt: '@char_lin 侧脸', videoPrompt: '雨夜推近' } },
  ])
  const draft = panel.readEditor(sessionId, referenceId)
  expect(draft).toMatchObject({ source: 'document', version })
  readCanvas.mockRestore()
  await verifyHandoff(ctx, canvasId, draft)
  expect(jobs).toHaveLength(1)
  expect(vision.calls).toBe(2)
})

it.runIf(process.env.HUA_REF_BENCH === '1')('参考片热缓存 500 镜首屏与分析入队 P95', async () => {
  const { ctx, jobs, invoke, referenceId, input } = await setup()
  const edits = Array.from({ length: 500 }, (_, i) => {
    const { timeMs, ...fields } = cut(i * 12)
    return { kind: 'add', shot: { ...fields, startMs: timeMs, endMs: timeMs + 12, frameMs: [timeMs] } }
  })
  const saved = await invoke('save', { referenceId, expectedVersion: 1, edits })
  expect(saved.isError, JSON.stringify(saved)).toBe(false)
  const reads: number[] = []
  const toolsMs: number[] = []
  const read = ctx.referenceVideo.read.bind(ctx.referenceVideo)
  vi.spyOn(ctx.referenceVideo, 'read').mockImplementation((...args) => {
    const start = performance.now()
    const page = read(...args)
    reads.push(performance.now() - start)
    return page
  })
  const starts: number[] = []
  const analyze = ctx.referenceVideo.analyze.bind(ctx.referenceVideo)
  vi.spyOn(ctx.referenceVideo, 'analyze').mockImplementation((...args) => {
    const start = performance.now()
    const run = analyze(...args)
    starts.push(performance.now() - start)
    return run
  })
  for (let i = 0; i <= 20; i++) {
    const start = performance.now()
    const page = await invoke('read', { referenceId })
    toolsMs.push(performance.now() - start)
    expect(page.meta).toMatchObject({ shots: Array.from({ length: 5 }, () => ({})) })
    const submitted = await invoke('analyze', input)
    expect(submitted.isError, JSON.stringify(submitted)).toBe(false)
    await jobs[i]!.done
  }
  expect(reads).toHaveLength(21)
  expect(starts).toHaveLength(21)
  const p95 = (values: number[]) => values.slice(1).sort((a, b) => a - b)[18]!
  console.info({ toolMs: p95(toolsMs), readMs: p95(reads), analyzeMs: p95(starts) })
  expect(p95(reads)).toBeLessThanOrEqual(100)
  expect(p95(starts)).toBeLessThanOrEqual(200)
}, 30000)

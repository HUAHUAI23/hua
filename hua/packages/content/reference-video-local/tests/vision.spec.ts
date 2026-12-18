/** 通过实际 LLM 注册和 Session 刷盘验证所有外发前置条件。 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import MediaAttachmentStore from '@hua/attachments-media'
import * as db from '@hua/db'
import * as documents from '@hua/documents'
import * as media from '@hua/media-store'
import type { Approval, RequestId } from '@hua/reference-video'
import * as local from '@hua/reference-video-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { managed } from '../../../media/ffmpeg/tests/managed.ts'
import { input, reference, route, sample } from './vision-fixture.ts'

const sessionId = SessionId('reference-vision')
const key = brandString<RequestId>('one')
const signal = new AbortController().signal
const denied = { code: 'HUA_REF_APPROVAL_REQUIRED' }
const agentOptions = { provider: route.model.provider, model: route.model.id }

class Adapter extends LlmAdapter {
  info = route.model
  calls: GenerateOptions[] = []

  override async resolveModel() {
    return this.info
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const { signal: _signal, ...request } = options
    this.calls.push(request)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function homeDirectory() {
  const home = await mkdtemp(join(tmpdir(), 'hua-ref-vision-'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))
  return home
}

async function open(home: string, restore = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  const adapter = new Adapter()
  ctx.llm.registerAdapter([agentOptions.provider], adapter)
  await mountAgentLoopTestHarness(ctx)
  const handle = restore
    ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), { mode: 'restore', agentOptions })
    : await ctx.agents.create({ sessionId, agentOptions })
  return { ctx, adapter, session: handle.agent.session, close: async () => {
    await handle.dispose()
    await ctx.fiber.dispose()
  } }
}

async function consume(stream: AsyncIterable<StreamChunk>) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  expect(chunks.at(-1)?.type).toBe('finish')
}

async function fixture() {
  const { ctx, adapter, session } = await open(await homeDirectory())
  const source = {
    currentSample: vi.fn(() => ({ reference: { ...reference, previewAvailable: true }, sample })),
    preview: vi.fn(async (_id: string, token: string) => Buffer.from(token)),
  }
  const evaluate = vi.fn<local.VisionHost['huaPolicy']['evaluate']>(() => ({ kind: 'require_approval' }))
  const saveImages = vi.fn<local.VisionHost['attachments']['saveImages']>(async images => images.map(({ data }) => ({
    attachmentId: AttachmentId('sha256:' + createHash('sha256').update(data).digest('hex')),
    width: 1, height: 1, mediaType: 'image/png' as const, bytes: data.length,
  })))
  const attachments: local.VisionHost['attachments'] = {
    imageLimits: {
      maxImagesPerMessage: 3, maxImageBytes: 10, maxMessageImageBytes: 12,
      maxImageDimension: 1, maxImagePixels: 1, mediaTypes: ['image/png'],
    },
    saveImages,
  }
  const resolve = vi.fn(() => route)
  const vision = local.createReferenceVision({
    llm: ctx.llm, sessions: ctx.sessions, attachments, huaPolicy: { evaluate },
  }, source, resolve)
  const { fingerprint, cost: budget } = vision.estimate(input)
  const approval: Approval = { key, sessionId, fingerprint, budget }
  const prepare = (grant: Approval | null) => vision.prepare(session, input, key, grant)
  return { ctx, session, adapter, source, evaluate, saveImages, resolve, approval, prepare }
}

it('拒绝、串会话、换键、改指纹、币种不符或额度不足均不读取图片或调用模型', async () => {
  const { approval, prepare, adapter, source, evaluate } = await fixture()
  for (const grant of [
    null, { ...approval, key: brandString<RequestId>('two') }, { ...approval, sessionId: SessionId('other') },
    { ...approval, fingerprint: brandString<Approval['fingerprint']>('other') },
    ...[0, NaN, Infinity].map(amount => ({ ...approval, budget: { amount, currency: 'CNY' } })),
    { ...approval, budget: { ...approval.budget, currency: 'USD' } },
  ]) expect(() => prepare(grant)).toThrow(expect.objectContaining(denied))
  evaluate.mockImplementationOnce(() => { throw new Error('用量不可用') })
  expect(() => prepare(approval)).toThrow(expect.objectContaining(denied))
  expect(source.preview).not.toHaveBeenCalled()
  expect(adapter.calls).toHaveLength(0)
})

it('换帧、变价、连接丧失视觉能力时在外发前停止', async () => {
  const { approval, prepare, adapter, source, resolve, saveImages } = await fixture()
  const run = prepare(approval)
  source.preview.mockResolvedValueOnce(Buffer.from('换帧'))
  await expect(run.sendNext(signal).next()).rejects.toMatchObject({ code: 'HUA_REF_SAMPLE_FAILED' })
  resolve.mockReturnValueOnce({ ...route, outputPerMillion: 5 })
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(denied)
  adapter.info = { ...route.model, inputModalities: ['text'] }
  await expect(run.sendNext(signal).next()).rejects.toMatchObject({ code: 'HUA_REF_INPUT_LIMIT' })
  expect(saveImages).not.toHaveBeenCalled()
  expect(adapter.calls).toHaveLength(0)
})

it('保存附件、追加事件、刷盘任一步失败均不派发', async () => {
  const { approval, prepare, adapter, ctx, session, saveImages } = await fixture()
  const run = prepare(approval)
  const failure = { code: 'HUA_REF_LOG_FAILED', batch: 0 }
  saveImages.mockRejectedValueOnce(new Error('无法保存附件'))
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(failure)
  vi.spyOn(session, 'append').mockImplementationOnce(() => { throw new Error('无法追加事件') })
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(failure)
  const flush = vi.spyOn(ctx.sessions, 'flush')
  flush.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('写盘失败'))
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(failure)
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(failure)
  expect(adapter.calls).toHaveLength(0)
})

it('刷盘时会话额度耗尽或取消均零调用，并发派发不能占用同一批', async () => {
  const { approval, prepare, adapter, ctx, evaluate } = await fixture()
  const run = prepare(approval)
  const flush = vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
    evaluate.mockReturnValueOnce({ kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' })
    return true
  })
  const pending = run.sendNext(signal).next()
  await expect(run.sendNext(signal).next()).rejects.toMatchObject({ code: 'HUA_REF_BUSY' })
  await expect(pending).rejects.toMatchObject(denied)
  const controller = new AbortController()
  flush.mockImplementationOnce(async () => { controller.abort(); return true })
  await expect(run.sendNext(controller.signal).next()).rejects.toMatchObject({ name: 'AbortError' })
  expect(adapter.calls).toHaveLength(0)
})

it('下一批重新检查重叠帧和剩余预算，不会重发上一批', async () => {
  const { approval, prepare, adapter, source, evaluate } = await fixture()
  const run = prepare(approval)
  await consume(run.sendNext(signal))
  evaluate.mockReturnValueOnce({ kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' })
  await expect(run.sendNext(signal).next()).rejects.toMatchObject(denied)
  source.preview.mockResolvedValueOnce(Buffer.from('已变更'))
  await expect(run.sendNext(signal).next()).rejects.toMatchObject({ code: 'HUA_REF_SAMPLE_FAILED', batch: 1 })
  expect(source.preview).toHaveBeenLastCalledWith(input.referenceId, '2000')
  expect(adapter.calls).toHaveLength(1)
})

it.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))(
  '带音轨原片仅发送静帧与文字，冷启动从 Session 和持久附件复原两批请求', async () => {
    const home = await homeDirectory()
    const ffmpeg = await managed(home)
    async function mount(restore = false) {
      const host = await open(home, restore)
      const { ctx } = host
      ctx.provide('ffmpeg', ffmpeg)
      await ctx.plugin(db)
      await ctx.plugin(media)
      await ctx.plugin(MediaAttachmentStore, {})
      return host
    }
    const { ctx, session, adapter, close } = await mount()
    await ctx.plugin(documents)
    await ctx.plugin(local)
    const file = join(home, 'original.mp4')
    await ffmpeg.run([
      '-f', 'lavfi', '-i', 'testsrc2=s=64x32:r=2:d=2', '-f', 'lavfi', '-i', 'sine=duration=2',
      '-c:v', 'mpeg4', '-c:a', 'aac', file,
    ])
    const original = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
    const { scope } = reference
    const storage = local.createReferenceStorage(ctx, { current: () => scope, canReadMedia: () => true })
    const doc = ctx.documents.create(scope, { kind: 'storyboard', title: '镜头', content: '', author: 'person' })
    const { referenceId } = storage.attach(scope, doc.id, original.id)
    const { sampleId } = await storage.sample(referenceId, { startMs: 0, endMs: 2000 })
    const request = { ...input, referenceId, sampleId }
    const vision = local.createReferenceVision({
      llm: ctx.llm, sessions: ctx.sessions, attachments: ctx.attachments, huaPolicy: { evaluate: () => ({ kind: 'allow' }) },
    }, storage, () => route)
    const { fingerprint, cost: budget } = vision.estimate(request)
    const run = vision.prepare(session, request, key, { key, sessionId, fingerprint, budget })
    expect(run.total).toBe(2)
    await consume(run.sendNext(signal))
    await consume(run.sendNext(signal))
    await expect(run.sendNext(signal).next()).rejects.toMatchObject({ code: 'HUA_REF_BUSY' })
    expect(adapter.calls).toHaveLength(2)
    await close()

    const cold = await mount(true)
    const derive = vi.spyOn(cold.ctx.mediaDerive, 'derive')
    const records = await local.readVisionRequests(cold.session)
    expect(records.map(record => record.request)).toEqual(adapter.calls)
    expect(records.map(record => record.frames.map(frame => frame.timeMs))).toEqual([[0, 500, 1000], [1000, 1500]])
    expect(JSON.stringify(records)).not.toContain(original.id)
    expect(JSON.stringify(records)).not.toContain(file)
    for (const record of records) {
      const [message] = record.request.messages
      if (message?.role !== 'user') throw new Error('缺少用户请求')
      expect(message.content.map(block => block.type)).toEqual(['text', ...record.frames.map(() => 'image')])
      const first = message.content[0]
      expect(first?.type === 'text' && first.text).toContain(input.instructions)
      for (const block of message.content) {
        if (block.type === 'image') expect((await cold.ctx.attachments.readImage(block.attachment)).data.length).toBeGreaterThan(0)
      }
    }
    expect(derive).not.toHaveBeenCalled()
    expect(cold.adapter.calls).toHaveLength(0)
  }, 30_000,
)

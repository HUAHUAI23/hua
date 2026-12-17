/** 使用内存 DOC、固定预览帧和手动完成的 job 运行 REF 共用用例。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { createFakeDocuments, type DocumentScope } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import {
  createFakeReferenceVideo, type AnalysisInput, type FramePreview, type ReferenceChanged, type RefProgress, type RefRunId, type RequestId, type Shot,
} from '@hua/reference-video'
import { describe, expect, it, onTestFinished } from 'vitest'
import { referenceVideoContract } from './contract.ts'

const model = ModelKeySchema.parse('test-vision')
const sessionId = SessionId('local')
const candidates: Shot[] = [0, 1000].map((startMs, index) => ({
  shotId: ShotIdSchema.parse('sh_000' + String(index)), startMs, endMs: startMs + 1000, frameMs: [startMs],
  framing: '近景', camera: '固定', action: '招手', transition: '切', videoPrompt: '向镜头挥手', refs: [], limitations: [],
}))

function setup() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const documents = createFakeDocuments()
  function domain(scope: DocumentScope) {
    const doc = documents.create(scope, { kind: 'storyboard', title: '分镜', content: '', author: 'person' })
    return { scope, documentId: doc.id, mediaId: newMediaObjectId() }
  }
  const home = domain({ kind: 'project', id: newProjectId() })
  const other = domain({ kind: 'canvas', id: newCanvasId() })
  const secondMediaId = newMediaObjectId()
  let scope = home.scope
  let currentSessionId = sessionId
  const frames = [1999, 1000, 0, 0, 2000].map(timeMs => ({
    timeMs, sha256: timeMs.toString(16).padStart(64, '0'), preview: brandString<FramePreview>('frame-' + String(timeMs)),
  }))
  const source = { durationMs: 2000, sha256: 'a'.repeat(64), hasVideo: true, frames }
  let readable = true
  const changed: ReferenceChanged[] = []
  const progress: RefProgress[] = []
  const fake = createFakeReferenceVideo({
    current: () => ({ scope, sessionId: currentSessionId }),
    documents,
    media: (owner, id) => {
      if (owner.id === home.scope.id && (id === secondMediaId || (readable && id === home.mediaId))) return source
      if (owner.id === other.scope.id && id === other.mediaId) return source
    },
    model: key => key === model ? { maxFrames: 3, maxOutputTokens: 4096, cost: { amount: 2, currency: 'CNY' } } : undefined,
    changed: event => { changed.push(event) },
    progress: event => { progress.push(event) },
  })
  ctx.provide('referenceVideo', fake)
  return {
    service: ctx.referenceVideo, fake, documents, home, other, secondMediaId, sessionId, model, source,
    changed, progress, select: (value: DocumentScope) => { scope = value },
    selectSession: (value: SessionId) => { currentSessionId = value },
    revoke: () => { readable = false },
    start: (id: RefRunId) => { fake.start(id) },
    finish: (id: RefRunId) => { fake.settle(id, { state: 'succeeded', shots: candidates }) },
  }
}

describe('ctx.referenceVideo 内存服务', () => {
  referenceVideoContract(setup)
})

it('采样在请求发起时核对调用域，不能借用随后切回的项目权限', async () => {
  const { service, home, other, select } = setup()
  const { referenceId } = service.attach(home.scope, home.documentId, home.mediaId)
  select(other.scope)
  const sample = service.sample(referenceId, { startMs: 0, endMs: 2000 })
  select(home.scope)
  await expect(sample).rejects.toMatchObject({ code: 'HUA_REF_NOT_FOUND' })
})

it('媒体权限收回后，列表和换源均不透露旧绑定', () => {
  const { service, home, revoke, secondMediaId } = setup()
  service.attach(home.scope, home.documentId, home.mediaId)
  revoke()
  expect(service.list(home.scope)).toEqual([])
  expect(() => service.attach(home.scope, home.documentId, secondMediaId))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_NOT_FOUND' }))
})

async function enqueue() {
  const fixture = setup()
  const { service, home: { scope, documentId, mediaId } } = fixture
  const { referenceId } = service.attach(scope, documentId, mediaId)
  const { sampleId } = await service.sample(referenceId, { startMs: 0, endMs: 2000 })
  const input: AnalysisInput = { referenceId, sampleId, model, focus: ['cast'], instructions: '替换角色' }
  const { fingerprint, cost } = service.estimate(input)
  const key = brandString<RequestId>(uuidv7())
  const { runId } = service.analyze(input, key, { key, fingerprint, budget: cost, sessionId })
  return { ...fixture, referenceId, runId, input }
}

it('只在绑定修订和状态提交后通知，重复操作不增加修订号或序号', async () => {
  const { service, home, changed, progress, start, finish, referenceId, runId } = await enqueue()
  const { scope, documentId, mediaId } = home
  service.attach(scope, documentId, mediaId)
  start(runId)
  service.cancel(runId)
  service.cancel(runId)
  finish(runId)
  finish(runId)
  service.detach(referenceId)
  service.detach(referenceId)
  expect(changed).toEqual([
    { scope, referenceId, documentId, rev: 1, operation: 'attach' },
    { scope, referenceId, documentId, rev: 2, operation: 'detach' },
  ])
  expect(progress).toEqual(['queued', 'running', 'cancelling', 'cancelled'].map((state, index) => ({
    scope, referenceId, runId, state, seq: index + 1, done: 0, total: 1,
  })))
})

it('排队后帧内容变化会中止出队，旧采样不可复用', async () => {
  const { source, service, start, runId, referenceId, input } = await enqueue()
  source.frames = source.frames.map(frame => ({ ...frame, sha256: 'b'.repeat(64) }))
  start(runId)
  expect(service.read(referenceId, { runId, limit: 1 }).run).toMatchObject({
    state: 'failed', errorCode: 'HUA_REF_SAMPLE_FAILED',
  })
  expect(() => service.estimate(input)).toThrow(expect.objectContaining({ code: 'HUA_REF_SAMPLE_FAILED' }))
  const again = await service.sample(referenceId, { startMs: 0, endMs: 2000 })
  expect(again.sampleId).not.toBe(input.sampleId)
})

it('拒绝无视频流的原件，对单帧选段提示无法判断运镜', async () => {
  const { service, home: { scope, documentId, mediaId }, source } = setup()
  source.hasVideo = false
  expect(() => service.attach(scope, documentId, mediaId)).toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_SOURCE' }))
  source.hasVideo = true
  const { referenceId } = service.attach(scope, documentId, mediaId)
  const sample = await service.sample(referenceId, { startMs: 0, endMs: 1000 })
  expect(sample.frames.map(frame => frame.timeMs)).toEqual([0])
  expect(sample.limitations).toContain('只有一帧，无法判断运镜')
  await expect(service.sample(referenceId, { startMs: 1, endMs: 500 })).rejects.toMatchObject({ code: 'HUA_REF_SAMPLE_FAILED' })
})

it('中断运行可预览已有结果，禁止采纳', async () => {
  const { service, fake, start, runId, referenceId } = await enqueue()
  start(runId)
  fake.settle(runId, { state: 'interrupted', shots: candidates.slice(0, 1), errorCode: 'HUA_REF_OUTCOME_UNKNOWN' })
  const [shot] = service.read(referenceId, { runId, limit: 1 }).shots
  if (!shot) throw new Error('缺少可预览的候选')
  const adopt = { kind: 'adopt', runId, shotId: shot.shotId } as const
  expect(() => service.save(referenceId, 1, [adopt], 'agent')).toThrow(
    expect.objectContaining({ code: 'HUA_REF_INVALID_SHOT', shotId: shot.shotId }),
  )
  expect(service.read(referenceId, { limit: 1 })).toMatchObject({ shots: [], version: 1 })
})

it('拆分、移动分界与合并保留左镜号，帧按半开区间重新归属', () => {
  const { service, home: { scope, documentId, mediaId } } = setup()
  const { referenceId } = service.attach(scope, documentId, mediaId)
  const shot = {
    startMs: 0, endMs: 2000, frameMs: [0, 1000, 1999], framing: '近景', camera: '固定', action: '挥手',
    transition: '切', refs: ['@char_lin'], videoPrompt: '挥手', limitations: [],
  }
  const read = () => service.read(referenceId, { limit: 3 }).shots
  service.save(referenceId, 1, [{ kind: 'add', shot }], 'person')
  const [original] = read()
  if (!original) throw new Error('缺少新增镜头')
  const left = original.shotId
  service.save(referenceId, 2, [{ kind: 'split', shotId: left, atMs: 1000 }], 'person')
  const [first, second] = read()
  if (!second) throw new Error('缺少拆分后的右镜')
  const right = second.shotId
  expect(left).not.toBe(right)
  expect(first).toMatchObject({ shotId: left, frameMs: [0], endMs: 1000 })
  expect(second).toMatchObject({ frameMs: [1000, 1999], startMs: 1000 })
  service.save(referenceId, 3, [{ kind: 'boundary', left, right, atMs: 1200 }], 'person')
  expect(read()).toMatchObject([{ shotId: left, frameMs: [0, 1000] }, { shotId: right, frameMs: [1999] }])
  service.save(referenceId, 4, [{ kind: 'merge', left, right }], 'person')
  expect(read()).toEqual([original])
})

it('批内重叠、空提示词、帧越界和不可解析的正文都不会产生部分写入', () => {
  const { service, documents, home: { scope, documentId, mediaId } } = setup()
  const { referenceId } = service.attach(scope, documentId, mediaId)
  const shot = {
    startMs: 0, endMs: 1000, frameMs: [0], framing: '中景', camera: '', action: '坐下',
    transition: '切', refs: [], videoPrompt: '坐下', limitations: [],
  }
  for (const patch of [{ startMs: 999 }, { videoPrompt: ' ' }, { frameMs: [2000] }]) {
    const next = { ...shot, startMs: 1000, endMs: 2000, frameMs: [1000], ...patch }
    expect(() => service.save(referenceId, 1, [{ kind: 'add', shot }, { kind: 'add', shot: next }], 'person'))
      .toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_SHOT' }))
  }
  const edited = documents.save(documentId, '外部手改原文', { expectedVersion: 1, author: 'person' })
  expect(() => service.save(referenceId, edited.version, [{ kind: 'add', shot }], 'agent'))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_SHOT' }))
  expect(documents.read(documentId)).toMatchObject(edited)
  expect(documents.history(documentId)).toHaveLength(2)
})

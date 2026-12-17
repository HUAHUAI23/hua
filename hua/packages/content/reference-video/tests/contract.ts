/** 内存服务和 Host provider 共用的行为用例。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelKey } from '@hua/contracts'
import type { DocumentId, Documents, DocumentScope } from '@hua/documents'
import { isUuidV7, uuidv7, type MediaObjectId } from '@hua/ids'
import type {
  AnalysisInput, Approval, ReferenceId, ReferenceVideo, RefRunId, RequestId, ShotEdit,
} from '@hua/reference-video'
import { expect, it } from 'vitest'

interface Domain {
  readonly scope: DocumentScope
  readonly documentId: DocumentId
  readonly mediaId: MediaObjectId
}

interface Fixture {
  readonly service: ReferenceVideo
  readonly documents: Documents
  readonly home: Domain
  readonly other: Domain
  readonly secondMediaId: MediaObjectId
  readonly sessionId: SessionId
  readonly model: ModelKey
  readonly select: (scope: DocumentScope) => void
  readonly selectSession: (sessionId: SessionId) => void
  readonly start: (id: RefRunId) => void | Promise<void>
  readonly finish: (id: RefRunId) => void | Promise<void>
}

const notFound = { code: 'HUA_REF_NOT_FOUND', message: 'HUA_REF_NOT_FOUND' }
const busy = { code: 'HUA_REF_BUSY' }
const invalidRange = { code: 'HUA_REF_INVALID_RANGE' }
const approvalRequired = { code: 'HUA_REF_APPROVAL_REQUIRED' }
const range = { startMs: 0, endMs: 2000 }
const key = () => brandString<RequestId>(uuidv7())

function attach({ service, home }: Fixture): ReferenceId {
  return service.attach(home.scope, home.documentId, home.mediaId).referenceId
}

function add(startMs: number, endMs: number): ShotEdit {
  return {
    kind: 'add',
    shot: {
      startMs, endMs, frameMs: [startMs], framing: '中景', camera: '推近', action: '抬头',
      transition: '切', videoPrompt: '人物抬头', refs: [], limitations: [],
    },
  }
}

async function prepare(fixture: Fixture, referenceId = attach(fixture), request = key()) {
  const { service, sessionId, model } = fixture
  const sample = await service.sample(referenceId, range)
  const input: AnalysisInput = { referenceId, sampleId: sample.sampleId, focus: ['style', 'camera'], model, instructions: '保留节奏' }
  const quote = service.estimate(input)
  const approval: Approval = { key: request, sessionId, budget: quote.cost, fingerprint: quote.fingerprint }
  return { input, approval, referenceId, request }
}

/**
 * @param setup - 每例从两个互不可见的域和空分镜开始，当前域有两支视频，主片长 2000 ms。
 *   start 启动作业，finish 提交含至少两镜的成功回复。
 */
export function referenceVideoContract(setup: () => Fixture | Promise<Fixture>): void {
  it('同文档同源复用绑定，换源先解除，重复解除保留文档', async () => {
    const fixture = await setup()
    const { service, documents, home: { scope, documentId, mediaId }, secondMediaId } = fixture
    const first = service.attach(scope, documentId, mediaId)
    expect(isUuidV7(first.referenceId)).toBe(true)
    expect(first).toMatchObject({ documentId, mediaId, durationMs: 2000 })
    expect(service.attach(scope, documentId, mediaId)).toEqual(first)
    expect(() => service.attach(scope, documentId, secondMediaId)).toThrow(expect.objectContaining(busy))
    expect(service.list(scope)).toEqual([first])
    const saved = service.save(first.referenceId, 1, [add(0, 1000)], 'person')
    service.detach(first.referenceId)
    service.detach(first.referenceId)
    expect(service.list(scope)).toEqual([])
    expect(documents.read(documentId)).toMatchObject(saved)
    const next = service.attach(scope, documentId, secondMediaId)
    expect(next.referenceId).not.toBe(first.referenceId)
    expect(() => service.read(first.referenceId, { limit: 1 })).toThrow(expect.objectContaining(notFound))
  })

  it('跨域文档、媒体、绑定和运行与缺失资源返回相同错误', async () => {
    const fixture = await setup()
    const { service, home, other } = fixture
    expect(() => service.attach(home.scope, other.documentId, home.mediaId)).toThrow(expect.objectContaining(notFound))
    expect(() => service.attach(home.scope, home.documentId, other.mediaId)).toThrow(expect.objectContaining(notFound))
    const { input, approval, referenceId, request } = await prepare(fixture)
    const run = service.analyze(input, request, approval)
    fixture.select(other.scope)
    expect(service.list(other.scope)).toEqual([])
    expect(() => service.attach(home.scope, home.documentId, home.mediaId)).toThrow(expect.objectContaining(notFound))
    expect(() => service.read(referenceId, { limit: 1 })).toThrow(expect.objectContaining(notFound))
    expect(() => service.read(brandString<ReferenceId>(uuidv7()), { limit: 1 })).toThrow(expect.objectContaining(notFound))
    await expect(service.sample(referenceId, range)).rejects.toMatchObject({ code: 'HUA_REF_NOT_FOUND' })
    expect(() => service.estimate(input)).toThrow(expect.objectContaining(notFound))
    expect(() => service.analyze(input, request, approval)).toThrow(expect.objectContaining(notFound))
    expect(() => service.cancel(run.runId)).toThrow(expect.objectContaining(notFound))
    expect(() => service.save(referenceId, 1, [add(0, 1000)], 'agent')).toThrow(expect.objectContaining(notFound))
    expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(notFound))
    const second = service.attach(other.scope, other.documentId, other.mediaId)
    expect(() => service.read(second.referenceId, { runId: run.runId, limit: 1 })).toThrow(expect.objectContaining(notFound))
    expect(() => service.estimate({ ...input, referenceId: second.referenceId })).toThrow(expect.objectContaining(notFound))
    const otherRequest = await prepare(fixture, second.referenceId, request)
    expect(service.analyze(otherRequest.input, request, otherRequest.approval).runId).not.toBe(run.runId)
  })

  it('按原片整数毫秒采样，拒绝空区间、小数和越界', async () => {
    const fixture = await setup()
    const id = attach(fixture)
    const { service } = fixture
    for (const [startMs, endMs] of [[-1, 1], [1, 1], [1, 0], [0.5, 2], [0, 2001]] as const) {
      await expect(service.sample(id, { startMs, endMs })).rejects.toMatchObject({ code: 'HUA_REF_INVALID_RANGE' })
    }
    const sample = await service.sample(id, range)
    const times = sample.frames.map(frame => frame.timeMs)
    expect(times.length).toBeGreaterThan(0)
    expect(times.every(time => Number.isSafeInteger(time) && time >= 0 && time < 2000)).toBe(true)
    expect(times).toEqual([...new Set(times)].sort((a, b) => a - b))
    expect((await service.sample(id, range)).frames).toEqual(sample.frames)
  })

  it('同一版本只写入一次，旧游标失效，按镜号可读胜出稿', async () => {
    const fixture = await setup()
    const { service, documents, home } = fixture
    const id = attach(fixture)
    const saved = service.save(id, 1, [add(0, 1000), add(1000, 2000)], 'agent')
    expect(saved).toMatchObject({ documentId: home.documentId, version: 2, author: 'agent', basisRefs: [] })
    const page = service.read(id, { limit: 1 })
    const first = page.shots[0]
    if (!page.nextCursor || !first) throw new Error('缺少首页或下一页游标')
    const next = { cursor: page.nextCursor, limit: 1 }
    expect(service.read(id, next)).toMatchObject({ version: 2, shots: [{ startMs: 1000 }] })
    expect(service.read(id, next).nextCursor).toBeUndefined()
    const update: ShotEdit = { kind: 'update', shotId: first.shotId, fields: { videoPrompt: '手改' } }
    const winner = service.save(id, page.version, [update], 'person')
    expect(() => service.save(id, page.version, [update], 'agent')).toThrow(
      expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: winner.version }),
    )
    expect(() => service.read(id, next)).toThrow(expect.objectContaining(invalidRange))
    expect(service.read(id, { shotId: first.shotId })).toMatchObject({ version: 3, shots: [{ ...first, videoPrompt: '手改' }] })
    expect(documents.history(home.documentId)).toHaveLength(3)
  })

  it('同键等价侧重重放原运行，异参冲突优先于忙碌，终态重放也不新建', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request } = await prepare(fixture)
    const run = service.analyze(input, request, approval)
    const equivalent: AnalysisInput = { ...input, focus: ['camera', 'style', 'camera'] }
    expect(service.estimate(equivalent).fingerprint).toBe(approval.fingerprint)
    expect(service.analyze(equivalent, request, approval)).toEqual(run)
    for (const changed of [{ instructions: '换风格' }, { focus: ['cast'] }] as const) {
      expect(() => service.analyze({ ...input, ...changed }, request, approval)).toThrow(
        expect.objectContaining({ code: 'HUA_REF_KEY_CONFLICT' }),
      )
    }
    const next = key()
    expect(() => service.analyze(input, next, { ...approval, key: next })).toThrow(expect.objectContaining(busy))
    await fixture.start(run.runId)
    await fixture.finish(run.runId)
    expect(service.analyze(input, request, approval)).toMatchObject({ runId: run.runId, jobId: run.jobId, state: 'succeeded' })
    expect(() => service.analyze(input, next, approval)).toThrow(expect.objectContaining(approvalRequired))
    expect(service.analyze(input, next, { ...approval, key: next }).runId).not.toBe(run.runId)
  })

  it('同键重放须匹配原审批的会话、请求键、指纹和预算', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request } = await prepare(fixture)
    const run = service.analyze(input, request, approval)
    const { budget } = approval
    const changes = [
      { sessionId: SessionId('other') },
      { key: key() },
      { fingerprint: service.estimate({ ...input, instructions: '换风格' }).fingerprint },
      { budget: { ...budget, amount: budget.amount - 1 } },
      { budget: { ...budget, amount: budget.amount + 1 } },
      { budget: { ...budget, currency: budget.currency + '-other' } },
    ]
    for (const change of changes) {
      expect(() => service.analyze(input, request, { ...approval, ...change })).toThrow(expect.objectContaining(approvalRequired))
    }
    expect(service.analyze(input, request, approval)).toEqual(run)
  })

  it('同域切换会话后，原审批和新会话的审批都不能重放已完成的运行', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request } = await prepare(fixture)
    const { runId } = service.analyze(input, request, approval)
    await fixture.start(runId)
    await fixture.finish(runId)
    const sessionId = SessionId('other')
    fixture.selectSession(sessionId)
    expect(() => service.analyze(input, request, approval)).toThrow(expect.objectContaining(approvalRequired))
    expect(() => service.analyze(input, request, { ...approval, sessionId })).toThrow(expect.objectContaining(approvalRequired))
    fixture.selectSession(approval.sessionId)
    expect(service.analyze(input, request, approval)).toMatchObject({ runId, state: 'succeeded' })
  })

  it('拒绝错会话、改指令和超预算的审批，拒绝后可用原键提交', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request } = await prepare(fixture)
    expect(() => service.analyze(input, request, { ...approval, sessionId: SessionId('other') })).toThrow(expect.objectContaining(approvalRequired))
    expect(() => service.analyze({ ...input, instructions: '新要求' }, request, approval)).toThrow(expect.objectContaining(approvalRequired))
    const budget = { ...approval.budget, amount: approval.budget.amount - 1 }
    expect(() => service.analyze(input, request, { ...approval, budget })).toThrow(expect.objectContaining(approvalRequired))
    expect(service.analyze(input, request, approval).state).toBe('queued')
  })

  it('取消和资源释放之间禁止解除，迟到的成功不能发布候选', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request, referenceId } = await prepare(fixture)
    const { runId } = service.analyze(input, request, approval)
    await fixture.start(runId)
    expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(busy))
    const cancelling = service.cancel(runId)
    expect(cancelling.state).toBe('cancelling')
    expect(service.cancel(runId)).toEqual(cancelling)
    expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(busy))
    await fixture.finish(runId)
    const page = service.read(referenceId, { runId, limit: 10 })
    expect(page).toMatchObject({ shots: [], run: { runId, state: 'cancelled' } })
    expect(service.cancel(runId)).toEqual(page.run)
    service.detach(referenceId)
  })

  it('成功候选和当前稿分开翻页，只采纳指定镜头', async () => {
    const fixture = await setup()
    const { service } = fixture
    const { input, approval, request, referenceId } = await prepare(fixture)
    const { runId } = service.analyze(input, request, approval)
    await fixture.start(runId)
    await fixture.finish(runId)
    const first = service.read(referenceId, { runId, limit: 1 })
    if (!first.nextCursor) throw new Error('缺少候选游标')
    const next = { cursor: first.nextCursor, limit: 1 }
    expect(() => service.read(referenceId, next)).toThrow(expect.objectContaining(invalidRange))
    const shot = service.read(referenceId, { runId, ...next }).shots[0]
    if (!shot) throw new Error('缺少候选镜头')
    expect(service.read(referenceId, { limit: 1 })).toMatchObject({ shots: [], version: 1, run: { runId, state: 'succeeded' } })
    service.save(referenceId, 1, [{ kind: 'adopt', runId, shotId: shot.shotId }], 'person')
    expect(service.read(referenceId, { limit: 10 }).shots).toEqual([shot])
    expect(service.cancel(runId)).toEqual(first.run)
  })
}

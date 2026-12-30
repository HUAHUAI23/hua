/** 关闭并重开同一 SQLite 文件，保留 CHN、DOC 和 PLY 各自已提交的数据。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  applyStoredCandidate, CHAIN_MIGRATIONS, ChainJobs, ChainStore, recoverStoredApplications,
  type ChainApplicationHost, type PlaybookChains,
} from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createDocumentsService, DOCUMENT_MIGRATIONS } from '@hua/documents'
import { newCanvasId, uuidv7 } from '@hua/ids'
import {
  createPlaybookRunner, PlaybookError, PLAYBOOK_MIGRATIONS, type RequestId, type StageId, type StepId,
} from '@hua/playbooks'
import { expect, it, onTestFinished, vi } from 'vitest'

const person = { author: 'person' } as const
const usage = { amount: 1, currency: 'CNY', metrics: { calls: 1 } }
const session = brandString<Parameters<ChainStore['reserve']>[1]>('session')
const stageId = brandString<StageId>('draft')
const stepId = brandString<StepId>('write')

function unused(): never {
  throw new Error('不应调用其他目标')
}

function setup(automatic = false) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const dispatch = vi.fn()
  const apply = vi.fn()
  const checkpoint = vi.fn()

  function open(connection: HuaDatabase) {
    connection.registerMigrations('documents', DOCUMENT_MIGRATIONS)
    connection.registerMigrations('chains', CHAIN_MIGRATIONS)
    connection.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
    for (const entityType of ['document', 'document_version', 'script_method', 'script', 'script_checkpoint']) {
      connection.registerBackupTable({ table: `${entityType}s`, entityType })
    }
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', connection)
    const documents = createDocumentsService(ctx)
    const store = new ChainStore(connection, event => { ctx.emit('hua/chains/applied', event) })
    ctx.provide('chainStore', store)
    const jobs = new ChainJobs(ctx)
    const host: ChainApplicationHost = {
      authorize: () => {},
      verify: () => undefined,
      targets: {
        documents, storyAssets: { get: unused, manifest: unused, upsert: unused },
        styleProfiles: { read: unused, save: unused }, generation: { spec: unused },
        resolveBinding: unused, insertPlan: unused,
      },
      context(id) {
        const { request } = store.get(id)
        if (request.chain !== 'screenplay' || !request.intent.source) return unused()
        const source = request.intent.source
        const { content } = documents.read(source.documentId, { version: source.version })
        return { documents: [{ ...source, content }], media: [] }
      },
    }
    const playbookChains: PlaybookChains = {
      run(playbookRunId, request) {
        dispatch()
        return store.reserve({ playbookRunId, request, initiator: person, packDigest: 'test' }, session, usage.currency).run
      },
      apply(owner, id, origin) {
        apply()
        const receipt = applyStoredCandidate(store, host, id, { kind: 'all' }, origin, owner)
        if (receipt.kind !== 'document') return unused()
        return receipt
      },
    }
    const runner = createPlaybookRunner({
      ctx, database: connection, documents, playbookChains, recoverOnStart: true,
      chains: {
        estimate: () => usage, get: id => jobs.get(id), findByKey: (s, key) => jobs.findByKey(s, key),
        outcome: id => jobs.outcome(id), cancel: id => jobs.cancel(id),
      },
      approved: () => true, canAccess: s => s.kind === scope.kind && s.id === scope.id, origin: () => person,
      onCheckpoint: checkpoint,
    })
    function sql(statement: string) {
      connection.transaction(db => { db.exec(statement) })
    }
    async function restart() {
      await ctx.fiber.dispose()
      connection.close()
      const next = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
      onTestFinished(() => { next.close() })
      return open(next)
    }
    return { documents, store, host, runner, sql, restart }
  }

  const first = open(database)
  const method = first.runner.publish(scope, {
    name: '全剧', language: 'zh-Hans', formatVersion: automatic ? 2 : 1, delivery: { stageId, stepId },
    stages: [{ id: stageId, title: '初稿', steps: [{
      ...(automatic && { checkpoint: 'auto_if_ready' as const }),
      id: stepId, title: '剧本', instruction: '写全剧', scope: 'series', context: [{ kind: 'source' }],
    }] }],
  })
  const doc = first.documents.create(scope, { kind: 'text', title: '原文', content: '雨夜', ...person })
  const source = { documentId: doc.id, version: 1 }
  const work = first.runner.create(scope, {
    methodId: method.id, title: '相遇', source,
  })
  const step = { ...(automatic && { authorRequest: '写雨夜' }), scriptId: work.id, expectedRevision: work.revision, ...work.focus }
  const quote = first.runner.estimate(step)
  const key = brandString<RequestId>(uuidv7())
  const started = first.runner.run(step, quote.id, key)
  function settle(diagnostics: { code: string; message: string }[] = []) {
    first.store.settle(started.chainRunId!, {
      status: 'succeeded', usage, diagnostics,
      candidate: { chain: 'screenplay', content: '雨夜相遇。', basisRefs: [source] },
    })
  }
  return { first, work, step, settle, started, dispatch, apply, checkpoint }
}

it('带诊断的成功候选仍须确认，反复核对不自动写稿', async () => {
  const { first, settle, started, apply } = setup(true)
  settle([{ code: 'CHECK', message: '核对结构' }])
  const second = await first.restart()
  expect(second.runner.reconcile(started.id).state).toBe('awaiting_checkpoint')
  expect(apply).not.toHaveBeenCalled()
})

it('重启时只自动采纳一次，使用原授权并拒绝替换本轮要求', async () => {
  const { first, work, step, settle, started, dispatch, apply } = setup(true)
  settle()
  const second = await first.restart()
  expect(second.runner.read(work.id)).toMatchObject({ revision: 2, activeRun: null })
  const third = await second.restart()
  expect(third.runner.run(step, started.quoteId, started.requestId).state).toBe('adopted')
  expect(() => third.runner.run({ ...step, authorRequest: '写晴天' }, started.quoteId, started.requestId))
    .toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT' }))
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledTimes(1)
})

it('重启前候选尚未提交，由 CHN 确认中断，原请求重放不再次派发', async () => {
  const { first, work, step, started, dispatch, apply } = setup()
  const { runner } = await first.restart()
  expect(runner.read(work.id).activeRun).toBeNull()
  expect(runner.run(step, started.quoteId, started.requestId)).toMatchObject({ id: started.id, state: 'interrupted' })
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(apply).not.toHaveBeenCalled()
})

it('DOC 提交前中断且没有唯一回执时保留未知状态，不再次写入', async () => {
  const { first, work, step, settle, started, dispatch, apply, checkpoint } = setup()
  const id = started.chainRunId!
  settle()
  first.runner.reconcile(started.id)
  first.sql("CREATE TRIGGER stop_doc BEFORE INSERT ON document_versions BEGIN SELECT RAISE(ABORT, 'offline'); END")
  expect(() => first.runner.decide(step, started.id, 'adopt')).toThrow('HUA_PLY_OUTCOME_UNKNOWN')
  first.sql('DROP TRIGGER stop_doc')
  const next = await first.restart()
  expect(recoverStoredApplications(next.store, next.host, id)).toEqual([])
  expect(next.runner.reconcile(started.id).state).toBe('unknown')
  expect(next.runner.read(work.id)).toMatchObject({ revision: 1, actions: ['reconcile'], checkpoints: [] })
  expect(() => next.runner.estimate(step)).toThrow('HUA_PLY_BUSY')
  expect(next.documents.list(work.scope, { kind: 'script' })).toEqual([])
  expect(checkpoint).not.toHaveBeenCalled()
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledTimes(1)
})

it('候选、DOC 回执和检查点分次中断，反复重启仅计费一次并提交一份稿件和一个检查点', async () => {
  const { first, work, step, settle, started, dispatch, apply, checkpoint } = setup()
  const id = started.chainRunId!
  settle()
  first.sql(`CREATE TRIGGER stop_candidate BEFORE UPDATE ON script_runs WHEN NEW.state='awaiting_checkpoint'
    BEGIN SELECT RAISE(ABORT, 'offline'); END`)
  expect(() => first.runner.reconcile(started.id)).toThrow('HUA_PLY_STORAGE_FAILED')
  first.sql('DROP TRIGGER stop_candidate')
  const second = await first.restart()
  expect(second.runner.read(work.id).activeRun).toMatchObject({ state: 'awaiting_checkpoint', usage })

  second.sql(`CREATE TRIGGER stop_receipt BEFORE UPDATE ON chain_applications WHEN NEW.state='applied'
    BEGIN SELECT RAISE(ABORT, 'offline'); END`)
  expect(() => second.runner.decide(step, started.id, 'adopt')).toThrow('HUA_PLY_OUTCOME_UNKNOWN')
  second.sql('DROP TRIGGER stop_receipt')
  const third = await second.restart()
  expect(third.runner.read(work.id)).toMatchObject({ revision: 1, activeRun: { state: 'unknown' }, actions: ['reconcile'] })
  expect(() => third.runner.decide(step, started.id, 'adopt')).toThrow('HUA_PLY_BUSY')
  expect(third.documents.list(work.scope, { kind: 'script' })).toHaveLength(1)

  third.sql(`CREATE TRIGGER stop_checkpoint AFTER UPDATE ON script_runs WHEN NEW.state='adopted'
    BEGIN SELECT RAISE(ABORT, 'offline'); END`)
  expect(recoverStoredApplications(third.store, third.host, id)).toHaveLength(1)
  expect(() => third.runner.reconcile(started.id)).toThrow('HUA_PLY_OUTCOME_UNKNOWN')
  expect(third.runner.read(work.id)).toMatchObject({ revision: 1, activeRun: { state: 'unknown' }, checkpoints: [] })
  expect(checkpoint).not.toHaveBeenCalled()
  third.sql('DROP TRIGGER stop_checkpoint')
  const fourth = await third.restart()
  expect(fourth.runner.read(work.id)).toMatchObject({ revision: 2, activeRun: null, checkpoints: [{ runId: started.id }] })

  const last = await fourth.restart()
  expect(last.runner.reconcile(started.id).state).toBe('adopted')
  expect(last.runner.decide(step, started.id, 'adopt').checkpoints).toHaveLength(1)
  expect(last.runner.run(step, started.quoteId, started.requestId).id).toBe(started.id)
  expect(last.store.outcome(id)).toMatchObject({ usage, receipts: [{ kind: 'document', version: 1 }] })
  expect(last.documents.list(work.scope, { kind: 'script' })).toEqual([expect.objectContaining({ currentVersion: 1 })])
  expect(checkpoint).toHaveBeenCalledTimes(1)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledTimes(1)
})

function autoFixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const dispatch = vi.fn()
  const apply = vi.fn()
  const price = { ...usage }
  const settled = vi.fn()
  const route = { provider: 'mock', model: 'model', mode: 'work' as 'work' | 'fallback' }
  const binding = { session: 'original' }
  const cancel = vi.fn<() => boolean>()
  const budget = vi.fn<() => void>()

  function open(connection: HuaDatabase) {
    connection.registerMigrations('documents', DOCUMENT_MIGRATIONS)
    connection.registerMigrations('chains', CHAIN_MIGRATIONS)
    connection.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
    for (const entityType of ['document', 'document_version', 'script_method', 'script', 'script_checkpoint']) {
      connection.registerBackupTable({ table: `${entityType}s`, entityType })
    }
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', connection)
    const documents = createDocumentsService(ctx)
    const store = new ChainStore(connection, event => { ctx.emit('hua/chains/applied', event) })
    ctx.provide('chainStore', store)
    const jobs = new ChainJobs(ctx)
    const host: ChainApplicationHost = {
      authorize: () => {},
      verify: () => undefined,
      targets: {
        documents, storyAssets: { get: unused, manifest: unused, upsert: unused },
        styleProfiles: { read: unused, save: unused }, generation: { spec: unused },
        resolveBinding: unused, insertPlan: unused,
      },
      context(id) {
        const { request } = store.get(id)
        if (request.chain !== 'screenplay') return unused()
        const refs = [...(request.intent.source ? [request.intent.source] : []), ...(request.intent.continuity ?? [])]
        return {
          documents: refs.map(ref => ({ ...ref, content: documents.read(ref.documentId, { version: ref.version }).content })),
          media: [],
        }
      },
    }
    const playbookChains: PlaybookChains = {
      run(playbookRunId, request) {
        dispatch()
        return store.reserve({ playbookRunId, request, initiator: person, packDigest: 'test' }, session, usage.currency).run
      },
      apply(owner, id, origin) {
        apply()
        const receipt = applyStoredCandidate(store, host, id, { kind: 'all' }, origin, owner)
        if (receipt.kind !== 'document') return unused()
        return receipt
      },
    }
    const runner = createPlaybookRunner({
      ctx, database: connection, documents, playbookChains, recoverOnStart: true,
      chains: {
        estimate: () => price, get: id => jobs.get(id), findByKey: (s, key) => jobs.findByKey(s, key),
        outcome: id => jobs.outcome(id), cancel: id => cancel() ? jobs.get(id) : jobs.cancel(id),
      },
      resolveRoute: () => route, autoWriteStamp: () => binding.session,
      onAutoWriteSettled: settled, checkAutoWriteBudget: budget,
      approved: () => true, canAccess: s => s.kind === scope.kind && s.id === scope.id, origin: () => person,
    })
    async function restart() {
      await ctx.fiber.dispose()
      connection.close()
      const next = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
      onTestFinished(() => { next.close() })
      return open(next)
    }
    return { ctx, documents, store, runner, restart }
  }

  const first = open(database)
  const method = first.runner.publish(scope, {
    name: '分集短剧', language: 'zh-Hans', formatVersion: 2, delivery: { stageId, stepId },
    stages: [{
      id: stageId, title: '分集剧本',
      episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
      steps: [{ id: stepId, title: '正文', instruction: '写分集', scope: 'episode', checkpoint: 'required', context: [{ kind: 'source' }, { kind: 'continuity', stageId, count: 1 }] }],
    }],
  })
  const doc = first.documents.create(scope, { kind: 'text', title: '原文', content: '雨夜', ...person })
  const source = { documentId: doc.id, version: 1 }
  const created = first.runner.create(scope, { methodId: method.id, title: '雨夜', source })
  const work = first.runner.update({ scriptId: created.id, expectedRevision: created.revision }, {
    kind: 'setEpisodeCount', count: 3, confirmed: false,
  })

  const request = { scriptId: work.id, expectedRevision: work.revision, stageId, toEpisode: 3 }
  function start() {
    const quote = first.runner.estimateAutoWrite(request)
    return first.runner.startAutoWrite(request, quote.id, brandString<RequestId>(uuidv7()))
  }
  function complete() {
    const run = first.runner.read(work.id).activeRun!
    first.store.settle(run.chainRunId!, {
      status: 'succeeded', usage, diagnostics: [],
      candidate: { chain: 'screenplay', content: '第 1 集正文', basisRefs: [source] },
    })
    first.ctx.emit('hua/chains/settled', { scope, runId: run.chainRunId!, seq: 1, state: 'succeeded' })
  }
  return { first, work, scope, source, dispatch, apply, database, price, settled, route, binding, cancel, budget, start, complete }
}

it.each([
  ['QUOTA', 'failed', 'writeQuota'],
  ['TIMEOUT', 'unknown', 'writeTimeout'],
  ['TRANSPORT', 'unknown', 'writeOffline'],
  ['STREAM_CLOSED', 'unknown', 'writeOffline'],
] as const)('分集连写 %s 后只结算一次，重启仍按原运行读取诊断', async (code, status, reason) => {
  const { first, work, scope, start, settled, dispatch } = autoFixture()
  const auto = start()
  const run = first.runner.read(work.id).activeRun!
  first.store.settle(run.chainRunId!, {
    status, usage, diagnostics: [{ code, message: '模型服务诊断' }],
    errorCode: status === 'failed' ? 'HUA_CHAIN_MODEL_UNAVAILABLE' : 'HUA_CHAIN_OUTCOME_UNKNOWN',
  })
  first.ctx.emit('hua/chains/settled', { scope, runId: run.chainRunId!, seq: 1, state: status })
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledOnce() })
  const expected = { id: auto.id, currentRunId: run.id, state: 'paused', reason }
  expect(settled.mock.calls[0]?.[0]).toMatchObject(expected)
  const second = await first.restart()
  expect(second.runner.read(work.id)).toMatchObject({ autoWrite: expected, stoppedRun: { runId: run.id, reason } })
  expect(second.runner.reconcileAutoWrite!(auto.id)).toMatchObject(expected)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(settled).toHaveBeenCalledOnce()
})

it.each(['提价', '切换模型', '回退', '会话变化', '推进异常'])('分集连写%s后不派发第二集，结算一次', async change => {
  const { first, work, start, complete, price, route, binding, settled, dispatch, database } = autoFixture()
  start()
  if (change === '提价') price.amount = 100
  if (change === '切换模型') route.model = 'other'
  if (change === '回退') route.mode = 'fallback'
  if (change === '会话变化') binding.session = 'other'
  if (change === '推进异常') database.transaction(db => {
    db.exec("CREATE TRIGGER stop_next BEFORE INSERT ON script_runs BEGIN SELECT RAISE(ABORT, 'offline'); END")
  })
  complete()
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledTimes(1) })
  expect(first.runner.read(work.id).autoWrite).toMatchObject({ state: 'paused', completedSteps: 1, position: { episode: 2 } })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('分集连写首步派发前再次检查预算', () => {
  const { budget, dispatch, start, settled } = autoFixture()
  budget.mockImplementation(() => { throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED') })
  expect(start).toThrow('HUA_PLY_BUDGET_EXCEEDED')
  expect(dispatch).not.toHaveBeenCalled()
  expect(settled.mock.calls[0]?.[0]).toMatchObject({ state: 'paused', pauseReason: 'budget_exceeded' })
})

it.each(['手改', '回执未决'])('分集连写发生%s时即时暂停，保留当前稿和核对入口', async failure => {
  const { first, work, source, start, complete, database, dispatch, settled } = autoFixture()
  const auto = start()
  if (failure === '手改') first.documents.save(source.documentId, '保留手改', { ...person, expectedVersion: 1 })
  else database.transaction(db => {
    db.exec("CREATE TRIGGER stop_doc BEFORE INSERT ON document_versions BEGIN SELECT RAISE(ABORT, 'offline'); END")
  })
  complete()
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledTimes(1) })
  const view = first.runner.read(work.id)
  expect(view.autoWrite).toMatchObject({
    id: auto.id, currentRunId: auto.currentRunId, state: 'paused',
    pauseReason: failure === '手改' ? 'checkpoint' : 'outcome_unknown',
  })
  if (failure === '手改') {
    expect(view.actions).toContain('reject')
    expect(first.documents.read(source.documentId).content).toBe('保留手改')
  } else expect(view.actions).toContain('reconcile')
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('分集连写首集回执到达后立即停止，迟到的重复回执不派发下一集', async () => {
  const { first, work, scope, start, complete, dispatch, settled, apply } = autoFixture()
  const auto = start()
  const runId = first.runner.read(work.id).activeRun!.chainRunId!
  complete()
  first.runner.stopAutoWrite(work.id, auto.id)
  first.ctx.emit('hua/chains/settled', { scope, runId, seq: 1, state: 'succeeded' })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(first.runner.read(work.id).autoWrite).toBeUndefined()
  expect(settled).toHaveBeenCalledOnce()
  expect(dispatch).toHaveBeenCalledOnce()
  expect(apply).toHaveBeenCalledOnce()
})

it('分集连写重放第一集取消不会停止下一集，取消未生效时不会报已停止', async () => {
  const { first, work, start, complete, dispatch, cancel } = autoFixture()
  const auto = start()
  complete()
  await vi.waitFor(() => { expect(dispatch).toHaveBeenCalledTimes(2) })
  const current = first.runner.read(work.id).activeRun!
  expect(first.runner.cancel(auto.currentRunId!).state).toBe('adopted')
  expect(cancel).not.toHaveBeenCalled()
  cancel.mockReturnValue(true)
  expect(() => first.runner.stopAutoWrite(work.id, auto.id)).toThrow('HUA_PLY_BUSY')
  expect(first.runner.read(work.id).autoWrite).toMatchObject({ id: auto.id, state: 'running', currentRunId: current.id })
})

it('分集连写进程重启后核对已完成与中断运行，不重复派发或覆盖手改稿', async () => {
  const { first, work, scope, source, dispatch } = autoFixture()
  const req = { scriptId: work.id, expectedRevision: work.revision, stageId, toEpisode: 3 }
  const quote = first.runner.estimateAutoWrite(req)
  first.runner.startAutoWrite(req, quote.id, brandString<RequestId>(uuidv7()))
  expect(dispatch).toHaveBeenCalledTimes(1)

  // 第 1 集完成并自动推进到第 2 集，第 2 集仍在运行时进程重启。
  const run1 = first.runner.read(work.id).activeRun!
  first.store.settle(run1.chainRunId!, {
    status: 'succeeded', usage, diagnostics: [],
    candidate: { chain: 'screenplay', content: '第 1 集正文', basisRefs: [source] },
  })
  first.ctx.emit('hua/chains/settled', { scope, runId: run1.chainRunId!, seq: 1, state: 'succeeded' })
  await vi.waitFor(() => { expect(dispatch).toHaveBeenCalledTimes(2) })

  const second = await first.restart()
  // 重启核对不会自动重新派发付费调用。
  expect(dispatch).toHaveBeenCalledTimes(2)
  const pausedView = second.runner.read(work.id)
  expect(pausedView.autoWrite).toMatchObject({
    state: 'paused',
    pauseReason: 'interrupted',
    fromEpisode: 1,
    toEpisode: 3,
    writtenEpisodes: [1],
    position: { stageId, stepId, episode: 2 },
  })
  expect(second.documents.read(second.runner.handoff(work.id, 1).documentId).content).toBe('第 1 集正文')

  // 继续连写到第 2 集，若第 2 集在重启前已在 CHN 完成，重启时自动补记并结束连写。
  const resumeReq = { scriptId: work.id, expectedRevision: pausedView.revision, stageId, toEpisode: 2 }
  const resumeQuote = second.runner.estimateAutoWrite(resumeReq)
  second.runner.startAutoWrite(resumeReq, resumeQuote.id, brandString<RequestId>(uuidv7()))
  expect(dispatch).toHaveBeenCalledTimes(3)
  const run2 = second.runner.read(work.id).activeRun!
  const ep1 = second.runner.handoff(work.id, 1)
  // 模拟进程在 CHN 已落库候选后、PLY 收到通知前退出：
  second.store.settle(run2.chainRunId!, {
    status: 'succeeded', usage, diagnostics: [],
    candidate: { chain: 'screenplay', content: '第 2 集正文', basisRefs: [source, ep1] },
  })
  const third = await second.restart()
  expect(dispatch).toHaveBeenCalledTimes(3)
  expect(third.runner.read(work.id).autoWrite).toBeUndefined()
  expect(third.documents.read(third.runner.handoff(work.id, 2).documentId).content).toBe('第 2 集正文')

  // 若重写期间作者在重启前手改了第 2 集文档，重启恢复不会覆盖手改稿，而是停在待处理状态。
  const ep2 = third.runner.handoff(work.id, 2)
  const reopenPreview = third.runner.previewReopen({
    scriptId: work.id,
    expectedRevision: third.runner.read(work.id).revision,
    position: { stageId, stepId, episode: 2 },
    checkpointId: third.runner.read(work.id, { stageId, stepId, episode: 2 }).checkpoints[0]!.id,
    mode: 'redo',
  })
  const reopened = third.runner.reopen({
    scriptId: work.id,
    expectedRevision: third.runner.read(work.id).revision,
    position: { stageId, stepId, episode: 2 },
    checkpointId: third.runner.read(work.id, { stageId, stepId, episode: 2 }).checkpoints[0]!.id,
    mode: 'redo',
  }, reopenPreview.fingerprint, 'person')
  const redoReq = { scriptId: work.id, expectedRevision: reopened.revision, stageId, toEpisode: 3 }
  const redoQuote = third.runner.estimateAutoWrite(redoReq)
  third.runner.startAutoWrite(redoReq, redoQuote.id, brandString<RequestId>(uuidv7()))
  const run2Redo = third.runner.read(work.id).activeRun!
  third.store.settle(run2Redo.chainRunId!, {
    status: 'succeeded', usage, diagnostics: [],
    candidate: { chain: 'screenplay', content: '模型重写第 2 集', basisRefs: [source, ep1] },
  })
  const currentEp2Version = third.documents.read(ep2.documentId).version
  third.documents.save(ep2.documentId, '作者手改第 2 集', { ...person, expectedVersion: currentEp2Version })
  const fourth = await third.restart()
  expect(fourth.documents.read(ep2.documentId).content).toBe('作者手改第 2 集')
  expect(fourth.runner.read(work.id).autoWrite).toMatchObject({
    state: 'paused',
    pauseReason: 'checkpoint',
    position: { stageId, stepId, episode: 2 },
  })
})

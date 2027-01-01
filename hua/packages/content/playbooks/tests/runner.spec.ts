/** 持久单步运行服务的报价冻结、方法/承接映射、审批防篡改与同键并发去重测试。 */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  chainDefinitions, ChainError, ChainRegistry, createFakeChains, newChainRunId, screenplayChain,
  screenplayProtocols, type ChainCompletion, type ChainPreviewEvent, type ChainRequest, type ChainRun,
} from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createDocumentsService, DOCUMENT_MIGRATIONS, DocumentError, type DocumentScope } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import { newCanvasId, newProjectId, uuidv7 } from '@hua/ids'
import {
  createPlaybookRunner, defaultMethod, PLAYBOOK_MIGRATIONS, PlaybookError,
  type Checkpoint, type MethodDefinition, type PlaybookRunEvent, type Position,
  type Quote, type QuoteId, type RequestId, type ScriptId, type ScriptView, type StageId, type Step, type StepId,
} from '@hua/playbooks'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'

const person = { author: 'person' } as const
const defaultCost: CostEstimate = { currency: 'CNY', amount: 2.5, metrics: { calls: 3, inputTokens: 1200 } }
const reqId = () => brandString<RequestId>(uuidv7())
const plyError = (code: PlaybookError['code']): unknown => expect.objectContaining({ name: 'PlaybookError', code })
const stepOf = (view: ScriptView, focus = view.focus): Step => ({
  scriptId: view.id,
  expectedRevision: view.revision,
  ...focus,
})

const outlineStage = brandString<StageId>('outline')
const beatStep = brandString<StepId>('beat')
const scriptStage = brandString<StageId>('screenplay')
const prepStep = brandString<StepId>('prep')
const draftStep = brandString<StepId>('draft')
const polishStep = brandString<StepId>('polish')

const multiStageMethod: MethodDefinition = {
  name: '两阶段分集写作',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId: scriptStage, stepId: polishStep },
  stages: [
    {
      id: outlineStage,
      title: '分集大纲',
      episodic: { batchSize: 2, resumeStep: beatStep, continuity: 0 },
      steps: [{
        id: beatStep,
        title: '节拍表',
        instruction: '按原文写出本集大纲',
        scope: 'episode',
        context: [{ kind: 'source' }],
      }],
    },
    {
      id: scriptStage,
      title: '分集剧本',
      episodic: { batchSize: 2, resumeStep: draftStep, continuity: 2, follows: outlineStage },
      steps: [
        {
          id: prepStep,
          title: '全剧圣经',
          instruction: '提炼全剧人物与世界观设定',
          scope: 'series',
          context: [{ kind: 'source' }],
        },
        {
          id: draftStep,
          title: '初稿',
          instruction: '结合设定、大纲和前两集写本集剧本初稿',
          scope: 'episode',
          // 刻意把全剧 step 放在分集承接之后，验证 stableReferenceOrder 会把全剧材料置前且分集按集号升序。
          context: [
            { kind: 'source' },
            { kind: 'continuity', count: 2 },
            { kind: 'follows_delivery', stageId: outlineStage },
            { kind: 'step', stageId: scriptStage, stepId: prepStep },
          ],
        },
        {
          id: polishStep,
          title: '精修稿',
          instruction: '润色初稿对白与动作描写',
          scope: 'episode',
          context: [{ kind: 'step', stageId: scriptStage, stepId: draftStep }],
        },
      ],
    },
  ],
}

const simpleStage = brandString<StageId>('drafts')
const simpleStep = brandString<StepId>('write')
const simpleMethod: MethodDefinition = {
  name: '逐集写作',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId: simpleStage, stepId: simpleStep },
  stages: [{
    id: simpleStage,
    title: '初稿',
    episodic: { batchSize: 2, resumeStep: simpleStep, continuity: 1 },
    steps: [{
      id: simpleStep,
      title: '剧本',
      instruction: '按原文写一集',
      scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }],
    }],
  }],
}

function unused(): never {
  throw new Error('剧本链不得访问其他写入目标')
}

function setup(options: { method?: MethodDefinition; episodes?: readonly { episode: number; title: string }[] } = {}) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('documents', DOCUMENT_MIGRATIONS)
  database.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
  for (const table of ['documents', 'document_versions']) {
    database.registerBackupTable({ table, entityType: table === 'documents' ? 'document' : 'document_version' })
  }
  for (const table of ['script_methods', 'scripts', 'script_checkpoints']) {
    database.registerBackupTable({ table, entityType: table.slice(0, -1) })
  }

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const documents = createDocumentsService(ctx)
  ctx.provide('documents', documents)

  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const otherScope: DocumentScope = { kind: 'project', id: newProjectId() }
  const policy = {
    allowed: true,
    approved: true,
    chainApproved: true,
    ceiling: structuredClone(defaultCost) as CostEstimate | undefined,
  }
  const canAccess = (candidate: DocumentScope) => policy.allowed && candidate.kind === scope.kind && candidate.id === scope.id

  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source, continuity = [] } = request.intent
    const basisRefs = [...(source ? [source] : []), ...continuity]
    return {
      status: 'succeeded',
      usage: defaultCost,
      diagnostics: [],
      candidate: { chain: 'screenplay', content: '# 第一场 渡口夜雨\n林舟靠岸。', basisRefs },
    }
  })

  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => (
    key === 'screenplay'
      ? { key, protocols: screenplayProtocols, execute }
      : { key, protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } }, execute: unused }
  )))

  const { chains, playbooks: privileged } = createFakeChains({
    registry,
    canAccess,
    quote: () => policy.ceiling,
    approved: () => policy.chainApproved,
    targets: {
      documents,
      storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused },
      insertPlan: unused,
      generation: { spec: unused },
      resolveBinding: unused,
    },
  })

  const estimateSpy = vi.spyOn(chains, 'estimate')
  const runSpy = vi.fn(privileged.run.bind(privileged))
  const applySpy = vi.fn(privileged.apply.bind(privileged))
  const approvedSpy = vi.fn<(quote: Quote) => boolean>(() => policy.approved)
  const onRun = vi.fn<(event: PlaybookRunEvent) => void>()

  /** 每次派发收到的写作过程回调，由用例模拟模型逐段输出。 */
  const previews: ((event: ChainPreviewEvent) => void)[] = []
  const makeRunner = (connection = database, recoverOnStart = false) => createPlaybookRunner({
    recoverOnStart,
    ctx,
    database: connection,
    documents,
    canAccess,
    chains,
    playbookChains: {
      run: (id, request, owner, _model, preview) => {
        previews.push(preview)
        return runSpy(id, request, owner)
      },
      apply: applySpy,
    },
    approved: approvedSpy,
    origin: () => person,
    onRun,
  })

  const runner = makeRunner()
  const method = runner.publish(scope, options.method ?? simpleMethod)
  const sourceDoc = documents.create(scope, { kind: 'text', title: '原文', content: '雨夜渡口，灯火摇曳。', ...person })
  const episodes = options.episodes ?? [{ episode: 1, title: '相遇' }, { episode: 2, title: '重逢' }]
  const created = runner.create(scope, {
    title: '潮汐',
    methodId: method.id,
    source: { documentId: sourceDoc.id, version: 1 },
  })
  const work = created.suggestedEpisodeCount
    ? runner.update(stepOf(created), { kind: 'setEpisodeCount', count: episodes.length, confirmed: false }) : created

  function seedCheckpoint(
    scriptId: ScriptId,
    position: Position,
    inputs: readonly ({ documentId: typeof sourceDoc.id; version: number; position: null }
      | { documentId: typeof sourceDoc.id; version: number; position: Position; checkpointId: Checkpoint['id']; sourceSeq: number })[],
    title: string,
    content: string,
  ): Checkpoint {
    const doc = documents.create(scope, {
      kind: 'script',
      title,
      content,
      author: 'agent',
      basisRefs: inputs.map(({ documentId, version }) => ({ documentId, version })),
    })
    const existing = runner.read(scriptId, position)
    const prior = existing.checkpoints.at(-1)
    const id = brandString<Checkpoint['id']>(uuidv7())
    const seq = (prior?.seq ?? 0) + 1
    database.transaction(db => {
      db.writeSyncable('script_checkpoints', {
        id,
        script_id: scriptId,
        stage_id: position.stageId,
        step_id: position.stepId,
        episode_no: position.episode ?? 0,
        seq,
        parent_id: prior?.id ?? null,
        document_id: doc.id,
        version: 1,
        inputs_json: JSON.stringify(inputs),
        author: 'agent',
      })
      db.writeSyncable('scripts', { id: scriptId, revision: existing.revision + 1 })
    })
    return runner.read(scriptId, position).checkpoints.at(-1)!
  }

  return {
    database, path, ctx, documents, scope, otherScope, policy, chains, privileged,
    estimateSpy, runSpy, applySpy, approvedSpy, execute, onRun, previews, makeRunner, runner, method, sourceDoc, work, seedCheckpoint,
  }
}

describe('持久单步写作运行与候选决策', () => {
  it.each(['先采纳再手改', '先手改候选再采纳'] as const)('%s，重启后沿用各轮要求和仍在稿中的手改', async path => {
    const { runner, work, makeRunner, documents, execute, estimateSpy } = setup({ method: { ...simpleMethod, formatVersion: 2 } })
    async function write(step: Step) {
      const run = runner.run(step, runner.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint') })
      return run.id
    }
    execute.mockResolvedValueOnce({
      status: 'succeeded', usage: defaultCost, diagnostics: [],
      candidate: { chain: 'screenplay', content: '# 第一场 渡口夜雨', basisRefs: [work.source] },
    })
    const step = stepOf(work)
    const first = await write({ ...step, authorRequest: '写雨夜' })
    const text = '# 第一场 渡口夜雨\n林舟靠岸。\n雨停了。'
    let next: Step
    if (path === '先采纳再手改') {
      const adopted = runner.decide(step, first, 'adopt')
      const { documentId } = adopted.checkpoints[0]!
      documents.save(documentId, text, { ...person, expectedVersion: 1 })
      const amended = runner.amend(stepOf(adopted, work.focus), { documentId, version: 2 })
      const revise = stepOf(amended, work.focus)
      const second = await write({ ...revise, authorRequest: '缩短开头' })
      next = { ...revise, candidate: { runId: second } }
    } else {
      const second = await write({ ...step, candidate: { runId: first, text }, authorRequest: '缩短开头' })
      next = stepOf(runner.decide(step, second, 'adopt'), work.focus)
    }
    const reopened = makeRunner(undefined, true)
    const third = { ...next, authorRequest: '加一句对白' }
    const run = reopened.run(third, reopened.estimate(third).id, reqId())
    await vi.waitFor(() => { expect(reopened.reconcile(run.id).state).toBe('awaiting_checkpoint') })
    expect(execute.mock.calls[2]![0].intent).toMatchObject({
      step: { current: { text: '# 第一场 渡口夜雨\n林舟靠岸。', previousRequests: ['写雨夜', '缩短开头'], authorEdits: ['林舟靠岸。'] } },
    })
    const adopted = reopened.decide(next, run.id, 'adopt')
    reopened.estimate({ ...stepOf(adopted, work.focus), authorRequest: '修改结尾' })
    expect(estimateSpy.mock.calls.at(-1)![0].intent).toMatchObject({
      step: { current: { previousRequests: ['写雨夜', '缩短开头', '加一句对白'], authorEdits: ['林舟靠岸。'] } },
    })
  })

  it.each(['adopt', 'reject'] as const)('手改候选再改稿，%s 与重启后仍按同一提交正文对照', async action => {
    const { runner, chains, work, makeRunner, runSpy } = setup()
    const step = stepOf(work)
    const first = runner.run(step, runner.estimate(step).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(first.chainRunId!)?.status).toBe('succeeded') })
    runner.reconcile(first.id)
    const text = '# 作者的开场\n林舟靠岸。'
    const edit = { ...step, candidate: { runId: first.id, text }, authorRequest: '只改第二行' }
    const revised = runner.run(edit, runner.estimate(edit).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(revised.chainRunId!)?.status).toBe('succeeded') })
    runner.reconcile(revised.id)
    const history = runner.read(work.id).writingHistory
    expect(history).toMatchObject([
      { chainRunId: first.chainRunId },
      { chainRunId: revised.chainRunId, base: { chainRunId: first.chainRunId, text } },
    ])
    runner.decide(step, revised.id, action)
    expect(runner.read(work.id).writingHistory).toEqual(history)
    expect(makeRunner(undefined, true).read(work.id).writingHistory).toEqual(history)
    expect(runSpy).toHaveBeenCalledTimes(2)
  })

  it('未采纳稿逐轮修改，重启重放同一请求，能取回旧候选并从头重写', async () => {
    const { runner, chains, work, makeRunner, runSpy, applySpy } = setup()
    const step = stepOf(work)
    const initial = { ...step, authorRequest: '写雨夜' }
    const first = runner.run(initial, runner.estimate(initial).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(first.chainRunId!)?.status).toBe('succeeded') })
    runner.reconcile(first.id)
    const revise = { ...step, candidate: { runId: first.id, text: '# 第一场 渡口夜雨\n她默默上船。' }, authorRequest: '缩短开头' }
    const quote = runner.estimate(revise)
    const key = reqId()
    const second = runner.run(revise, quote.id, key)
    expect(runSpy.mock.calls[1]![1].intent).toMatchObject({
      authorRequest: '缩短开头', step: { current: { text: revise.candidate.text, authorEdits: ['她默默上船。'], previousRequests: ['写雨夜'] } },
    })
    expect(() => runner.run(revise, quote.id, reqId())).toThrow(plyError('HUA_PLY_BUSY'))
    await vi.waitFor(() => { expect(chains.outcome(second.chainRunId!)?.status).toBe('succeeded') })
    const reopened = makeRunner(undefined, true)
    expect(reopened.run(revise, quote.id, key)).toMatchObject({ id: second.id, state: 'awaiting_checkpoint' })
    expect(() => reopened.run({ ...revise, candidate: { runId: first.id } }, quote.id, key)).toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
    expect(runSpy).toHaveBeenCalledTimes(2)
    const again = { ...step, candidate: { runId: second.id }, authorRequest: '加一句对白' }
    const third = reopened.run(again, reopened.estimate(again).id, reqId())
    expect(runSpy.mock.calls[2]![1].intent).toMatchObject({
      step: { current: { text: '# 第一场 渡口夜雨\n林舟靠岸。', authorEdits: [], previousRequests: ['写雨夜', '缩短开头'] } },
    })
    await vi.waitFor(() => { expect(chains.outcome(third.chainRunId!)?.status).toBe('succeeded') })
    reopened.reconcile(third.id)
    expect(reopened.read(work.id).candidateVersions?.map(v => v.runId)).toEqual([second.id, first.id])
    expect(reopened.decide(step, third.id, { restore: first.id }).activeRun?.id).toBe(first.id)
    const rewrite = { ...step, candidate: { runId: first.id } }
    reopened.run(rewrite, reopened.estimate(rewrite).id, reqId())
    expect(runSpy.mock.calls[3]![1].intent).not.toHaveProperty('step.current')
    expect(applySpy).not.toHaveBeenCalled()
  })

  describe('没有写完的正文', () => {
    const pending = () => new Promise<ChainCompletion>(() => {})
    const text = (delta: string): ChainPreviewEvent => ({ kind: 'text', delta, runId: newChainRunId(), unit: 0, attempt: 1 })
    const v2 = { ...simpleMethod, formatVersion: 2 } as const

    it('正式稿手改后仍保留未完成正文，采用手改前不提供续写', () => {
      const { runner, work, seedCheckpoint, sourceDoc, previews, execute, documents } = setup({ method: v2 })
      const saved = seedCheckpoint(work.id, work.focus, [{ documentId: sourceDoc.id, version: 1, position: null }], '第一集', '正式稿')
      const step = stepOf(runner.read(work.id, work.focus))
      execute.mockImplementationOnce(pending)
      const run = runner.run(step, runner.estimate(step).id, reqId())
      previews[0]!(text('未完成的重写'))
      runner.cancel(run.id)
      documents.save(saved.documentId, '保留手改', { ...person, expectedVersion: 1 })
      expect(runner.read(work.id, work.focus)).toMatchObject({
        actions: ['amend'], unfinished: { runId: run.id, text: '未完成的重写', continuable: false },
      })
      runner.amend(step, { documentId: saved.documentId, version: 2 })
      expect(documents.read(saved.documentId).content).toBe('保留手改')
      expect(execute).toHaveBeenCalledOnce()
    })

    it('同名稿件按检查点排队，停止和重启保留队首，重复请求不重新扣费', async () => {
      const { runner, work, makeRunner, documents, sourceDoc, seedCheckpoint, execute } = setup({ method: v2 })
      const inputs = [{ documentId: sourceDoc.id, version: 1, position: null }]
      const syncDrafts = [1, 2].map(episode =>
        seedCheckpoint(work.id, { ...work.focus, episode }, inputs, '同名', '已采用').id)
      documents.save(sourceDoc.id, '渡口日出', { ...person, expectedVersion: 1 })
      const step = { ...stepOf(runner.read(work.id, work.focus)), syncDrafts }
      const quote = runner.estimate(step)
      const key = reqId()
      execute.mockImplementationOnce(pending)
      const run = runner.run(step, quote.id, key)
      runner.cancel(run.id)
      const resumed = makeRunner(undefined, true)
      expect(resumed.read(work.id).pendingSync).toEqual(syncDrafts)
      expect(resumed.run(step, quote.id, key).id).toBe(run.id)
      expect(() => resumed.run({ ...step, syncDrafts: syncDrafts.slice(0, 1) }, quote.id, key)).toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
      expect(execute).toHaveBeenCalledTimes(1)
      const next = resumed.run(step, resumed.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(resumed.reconcile(next.id).state).toBe('awaiting_checkpoint') })
      const review = makeRunner(undefined, true)
      expect(review.read(work.id).activeRun?.id).toBe(next.id)
      const rewrite = { ...stepOf(review.read(work.id)), candidate: { runId: next.id }, authorRequest: '只改开头' }
      const revised = review.run(rewrite, review.estimate(rewrite).id, reqId())
      await vi.waitFor(() => { expect(review.reconcile(revised.id).state).toBe('awaiting_checkpoint') })
      review.decide(step, revised.id, { restore: next.id })
      const restored = makeRunner(undefined, true)
      expect(restored.read(work.id)).toMatchObject({ activeRun: { id: next.id }, pendingSync: syncDrafts })
      expect(restored.decide(step, next.id, 'adopt').pendingSync).toEqual(syncDrafts.slice(1))
      expect(makeRunner(undefined, true).read(work.id).pendingSync).toEqual(syncDrafts.slice(1))
      expect(execute).toHaveBeenCalledTimes(3)
    })

    it('从头重跑中断后重启再续写，复核工作稿并沿用原选择', async () => {
      const { runner, work, makeRunner, documents, execute, previews } = setup({ method: v2 })
      for (const episode of [1, 2]) {
        const step = stepOf(runner.read(work.id, { ...work.focus, episode }))
        const run = runner.run(step, runner.estimate(step).id, reqId())
        await vi.waitFor(() => { expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint') })
        runner.decide(step, run.id, 'adopt')
      }
      const first = runner.handoff(work.id, 1)
      documents.save(first.documentId, '工作稿', { ...person, expectedVersion: 1 })
      const view = runner.read(work.id, { ...work.focus, episode: 2 })
      const step = { ...stepOf(view), referenceKey: view.referenceKey!, fromScratch: true }
      execute.mockImplementationOnce(pending)
      const run = runner.run(step, runner.estimate(step).id, reqId())
      previews[2]!(text('船已靠岸。'))
      runner.cancel(run.id)
      const reopened = makeRunner(undefined, true)
      const stopped = reopened.read(work.id, view.focus)
      expect(stopped.referencesConfirmed).toBe(true)
      const resume = { ...stepOf(stopped), continueFrom: run.id, authorRequest: '续写' }
      const quote = reopened.estimate(resume)
      documents.save(first.documentId, '另一份工作稿', { ...person, expectedVersion: 2 })
      expect(() => reopened.run(resume, quote.id, reqId())).toThrow(plyError('HUA_PLY_STALE_INPUT'))
      expect(() => reopened.estimate(resume)).toThrow(plyError('HUA_PLY_STALE_INPUT'))
      const latest = reopened.read(work.id, view.focus)
      expect(latest.referencesConfirmed).toBeFalsy()
      const confirmed = { ...resume, referenceKey: latest.referenceKey! }
      const next = reopened.run(confirmed, reopened.estimate(confirmed).id, reqId())
      const intent = execute.mock.lastCall?.[0].intent
      expect(intent).toMatchObject({ step: { written: { text: '船已靠岸。' } }, continuity: [first] })
      expect(intent).not.toHaveProperty('step.current')
      await vi.waitFor(() => { expect(reopened.reconcile(next.id).state).toBe('awaiting_checkpoint') })
    })

    it.each(['failed', 'interrupted'] as const)('空正文 %s 后重启，重试按原要求重新估价并只派发一次', async status => {
      const { runner, work, makeRunner, execute, estimateSpy, policy, method, sourceDoc } = setup({ method: v2 })
      const step = stepOf(work)
      const authorRequest = '只用第一人称，结尾留悬念'
      const initial = { ...step, authorRequest }
      const failure = {
        status, errorCode: status === 'failed' ? 'HUA_CHAIN_OUTPUT_INVALID' : 'HUA_CHAIN_INTERRUPTED',
        usage: defaultCost, diagnostics: [],
      } as const
      execute.mockResolvedValueOnce(failure).mockResolvedValueOnce(failure)
      const first = runner.run(initial, runner.estimate(initial).id, reqId())
      await vi.waitFor(() => { expect(runner.reconcile(first.id).state).toBe(status) })

      const reopened = makeRunner(undefined, true)
      const retry = { ...step, retryFrom: first.id }
      const other = reopened.update(stepOf(reopened.create(work.scope, {
        title: work.title, methodId: method.id, source: { documentId: sourceDoc.id, version: 1 },
      })), { kind: 'setEpisodeCount', count: 1, confirmed: false })
      expect(() => reopened.estimate({ ...stepOf(other), retryFrom: first.id })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      expect(() => reopened.estimate({ ...retry, episode: 2 })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      expect(() => reopened.estimate({ ...retry, stepId: polishStep })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      expect(() => reopened.estimate({ ...retry, authorRequest: '替换' })).toThrow(plyError('HUA_PLY_MISSING_INPUT'))
      expect(() => reopened.estimate({ ...retry, continueFrom: first.id })).toThrow(plyError('HUA_PLY_MISSING_INPUT'))
      policy.ceiling = { ...defaultCost, amount: 7 }
      const quote = reopened.estimate(retry)
      expect(quote.ceiling.amount).toBe(7)
      expect(estimateSpy.mock.calls.at(-1)![0].intent).toMatchObject({ authorRequest })
      const key = reqId()
      const second = reopened.run(quote.step, quote.id, key)
      await vi.waitFor(() => { expect(reopened.reconcile(second.id).state).toBe(status) })
      expect(execute.mock.calls[1]![0].intent).toMatchObject({ authorRequest })
      const again = makeRunner(undefined, true)
      expect(again.run(quote.step, quote.id, key).id).toBe(second.id)
      expect(() => reopened.run(quote.step, quote.id, reqId())).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      expect(execute).toHaveBeenCalledTimes(2)
      const next = again.estimate({ ...step, retryFrom: second.id })
      expect(next.id).not.toBe(quote.id)
      expect(estimateSpy.mock.calls.at(-1)![0].intent).toMatchObject({ authorRequest })
    })

    it('停止后保留并可在重启后接着写，写好后不再显示', async () => {
      const { runner, work, makeRunner, previews, execute } = setup({ method: v2 })
      const step = stepOf(work)
      execute.mockImplementationOnce(pending)
      const first = runner.run({ ...step, authorRequest: '写雨夜' }, runner.estimate({ ...step, authorRequest: '写雨夜' }).id, reqId())
      previews[0]!(text('# 第一场\n林舟靠岸。\n他抬'))
      expect(runner.read(work.id).activeRun?.progress).toEqual({ phase: 'writing', characters: 14, continuable: true })
      expect(runner.read(work.id)).not.toHaveProperty('unfinished')

      expect(runner.cancel(first.id).state).toBe('cancelled')
      previews[0]!(text('迟到'))
      const unfinished = { runId: first.id, state: 'cancelled', text: '# 第一场\n林舟靠岸。\n他抬', continuable: true }
      const reopened = makeRunner(undefined, true)
      expect(reopened.read(work.id).unfinished).toEqual(unfinished)
      expect(reopened.read(work.id, { ...work.focus, episode: 2 })).not.toHaveProperty('unfinished')
      expect(reopened.read(work.id).activeRun).toBeNull()

      // 再次停在没有新内容时，已写的开头和各轮要求仍在。
      execute.mockImplementationOnce(pending)
      const faster = { ...step, continueFrom: first.id, authorRequest: '节奏快一点' }
      const second = reopened.run(faster, reopened.estimate(faster).id, reqId())
      const written = { text: '# 第一场\n林舟靠岸。\n他抬', requests: ['写雨夜'] }
      expect(execute.mock.lastCall?.[0].intent).toMatchObject({ authorRequest: '节奏快一点', step: { written } })
      makeRunner().cancel(second.id)
      expect(reopened.read(work.id).unfinished).toMatchObject({ runId: second.id, text: written.text })

      const last = { ...step, continueFrom: second.id }
      const third = reopened.run(last, reopened.estimate(last).id, reqId())
      expect(execute.mock.lastCall?.[0].intent).toMatchObject({
        step: { written: { text: written.text, requests: ['写雨夜', '节奏快一点'] } },
      })
      await vi.waitFor(() => { expect(reopened.reconcile(third.id).state).toBe('awaiting_checkpoint') })
      expect(reopened.read(work.id)).not.toHaveProperty('unfinished')
    })

    it('按原文修改未完成内容，重启后只从新正文续写，旧报价与过期选区不再生效', () => {
      const { runner, work, makeRunner, previews, execute } = setup({ method: v2 })
      const step = stepOf(work)
      execute.mockImplementationOnce(pending)
      const runId = runner.run(step, runner.estimate(step).id, reqId()).id
      const change = { kind: 'replaceUnfinished', position: work.focus, runId, original: '# 夜航\n\n船靠岸。', text: '# 夜航\n\n船离岸。' } as const
      previews[0]!(text(change.original))
      runner.cancel(runId)
      const resume = { ...step, continueFrom: runId }
      const quote = runner.estimate(resume)
      for (const invalid of ['  ', '@char_lin 出场\n']) {
        expect(() => runner.update(step, { ...change, text: invalid })).toThrow(plyError('HUA_PLY_MISSING_INPUT'))
      }
      expect(() => runner.update({ ...step, expectedRevision: 0 }, change)).toThrow(plyError('HUA_PLY_REVISION_CONFLICT'))
      expect(runner.update(step, change)).toMatchObject({
        unfinished: { runId, text: change.text }, revision: work.revision, activeRun: null, checkpoints: [],
      })
      const reopened = makeRunner(undefined, true)
      expect(() => reopened.update(step, change)).toThrow(plyError('HUA_PLY_STALE_INPUT'))
      expect(() => runner.run(resume, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
      expect(execute).toHaveBeenCalledTimes(1)
      execute.mockImplementationOnce(pending)
      reopened.run(resume, reopened.estimate(resume).id, reqId())
      expect(execute.mock.lastCall?.[0].intent).toMatchObject({ step: { written: { text: change.text } } })
      expect(() => runner.update(step, { ...change, original: change.text })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    })

    it('改写停下时恢复原候选稿，两份内容都在，采用原稿后不再显示未完成的改写', async () => {
      const { runner, work, previews, execute } = setup({ method: v2 })
      const step = stepOf(work)
      const first = runner.run(step, runner.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(runner.reconcile(first.id).state).toBe('awaiting_checkpoint') })
      execute.mockImplementationOnce(pending)
      const revise = { ...step, candidate: { runId: first.id }, authorRequest: '缩短开头' }
      const second = runner.run(revise, runner.estimate(revise).id, reqId())
      expect(runner.reconcile(second.id).progress).toMatchObject({ candidateRunId: first.id, continuable: false })
      previews[1]!(text('# 缩短的开头'))
      expect(runner.reconcile(second.id).progress).toMatchObject({ candidateRunId: first.id, continuable: true })
      runner.cancel(second.id)
      const stopped = runner.read(work.id)
      expect(stopped.activeRun).toMatchObject({ id: first.id, state: 'awaiting_checkpoint' })
      expect(stopped.unfinished).toMatchObject({ runId: second.id, text: '# 缩短的开头' })

      expect(runner.update(step, { kind: 'replaceUnfinished', position: work.focus, runId: second.id,
        original: '# 缩短的开头', text: '# 新开头' })).toMatchObject({
        activeRun: { id: first.id, state: 'awaiting_checkpoint' }, unfinished: { runId: second.id, text: '# 新开头' },
      })
      const resume = { ...step, candidate: { runId: first.id }, continueFrom: second.id, authorRequest: '再短一点' }
      expect(runner.estimate(resume).step).toEqual(resume)
      expect(runner.decide(step, first.id, 'adopt').checkpoints).toHaveLength(1)
      expect(runner.read(work.id, work.focus)).not.toHaveProperty('unfinished')
      expect(() => runner.estimate({ ...stepOf(runner.read(work.id), work.focus), continueFrom: second.id }))
        .toThrow(plyError('HUA_PLY_NOT_FOUND'))
    })

    const independent: MethodDefinition = {
      ...v2, delivery: { stageId: outlineStage, stepId: beatStep }, stages: [multiStageMethod.stages[0]!],
    }

    it('删前集后按永久集键找回后集，已删集的运行不能续写', () => {
      const { runner, work, previews, execute, makeRunner } = setup({ method: independent })
      execute.mockImplementation(pending)
      const stop = (episode: number, body: string) => {
        const step = { ...stepOf(work), episode }
        const run = runner.run(step, runner.estimate(step).id, reqId())
        previews.at(-1)!(text(body))
        runner.cancel(run.id)
        return run.id
      }
      const removed = stop(1, '第一集的信')
      const kept = stop(2, '第二集的船')
      runner.update(stepOf(work), { kind: 'deleteEpisode', episode: 1, confirmed: true })
      const reopened = makeRunner()
      const moved = reopened.read(work.id, work.focus)
      expect(moved.episodeKeys).toEqual([2])
      expect(moved.unfinished).toMatchObject({ runId: kept, text: '第二集的船', continuable: true })
      expect(() => reopened.estimate({ ...stepOf(moved), continueFrom: removed })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      const next = { ...stepOf(moved), continueFrom: kept }
      const run = reopened.run(next, reopened.estimate(next).id, reqId())
      expect(execute.mock.lastCall?.[0].intent).toMatchObject({ step: { written: { text: '第二集的船' } } })
      reopened.cancel(run.id)
      expect(reopened.read(work.id).unfinished).toMatchObject({ runId: run.id, text: '第二集的船' })
    })

    it('采用恢复的候选稿后，即使删前集也不再提供未完成的改写', async () => {
      const { runner, work, previews, execute } = setup({ method: independent })
      const at = { ...work.focus, episode: 2 }
      const step = stepOf(work, at)
      const first = runner.run(step, runner.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(runner.reconcile(first.id).state).toBe('awaiting_checkpoint') })
      execute.mockImplementationOnce(pending)
      const rewrite = { ...step, candidate: { runId: first.id } }
      const second = runner.run(rewrite, runner.estimate(rewrite).id, reqId())
      previews[1]!(text('保留中的改写'))
      runner.cancel(second.id)
      expect(runner.read(work.id, at).unfinished?.runId).toBe(second.id)
      const adopted = runner.decide(step, first.id, 'adopt')
      runner.update(stepOf(adopted), { kind: 'deleteEpisode', episode: 1, confirmed: true })
      const moved = runner.read(work.id, work.focus)
      expect(moved.episodeKeys).toEqual([2])
      expect(moved).not.toHaveProperty('unfinished')
      expect(() => runner.estimate({ ...stepOf(moved), continueFrom: second.id })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    })

    it('删尾集再新增同名的集，不显示或续写删掉的正文', () => {
      const { runner, work, previews, execute } = setup({ method: independent })
      execute.mockImplementationOnce(pending)
      const step = { ...stepOf(work), episode: 2 }
      const run = runner.run(step, runner.estimate(step).id, reqId())
      previews[0]!(text('旧稿'))
      runner.cancel(run.id)
      const deleted = runner.update(stepOf(work), { kind: 'deleteEpisode', episode: 2, confirmed: true })
      const added = runner.update(stepOf(deleted), { kind: 'addEpisode', title: work.episodes[1]!.title })
      const newEpisode = runner.read(work.id, { ...work.focus, episode: 2 })
      expect(added.episodeKeys).toEqual([1, 3])
      expect(newEpisode).not.toHaveProperty('unfinished')
      expect(() => runner.estimate({ ...stepOf(newEpisode), continueFrom: run.id })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    })

    it('只能从同一位置停下的运行接着写，开头过不了检查时不提供', () => {
      const { runner, work, previews, execute } = setup({ method: v2 })
      const step = stepOf(work)
      execute.mockImplementation(pending)
      const start = (written: string) => {
        const run = runner.run(step, runner.estimate(step).id, reqId())
        previews.at(-1)!(text(written))
        runner.cancel(run.id)
        return run.id
      }
      const whole = start('# 第一场\n')
      expect(() => runner.estimate({ ...step, episode: 2, continueFrom: whole })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      const broken = start('@char_lin 出场\n')
      expect(runner.read(work.id).unfinished).toMatchObject({ text: '@char_lin 出场\n', continuable: false })
      expect(() => runner.estimate({ ...step, continueFrom: broken })).toThrow(plyError('HUA_PLY_MISSING_INPUT'))
      const cancelled = start('')
      expect(() => runner.estimate({ ...step, retryFrom: cancelled })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
      expect(runner.read(work.id)).not.toHaveProperty('unfinished')
    })

    it.each([
      ['模型中途失败', 'HUA_CHAIN_MODEL_UNAVAILABLE'],
      ['多次修正仍未通过检查', 'HUA_CHAIN_OUTPUT_INVALID'],
    ] as const)('%s时保留已写出的正文，不成为候选稿或正式稿', async (_case, code) => {
      const { runner, work, previews, execute, makeRunner } = setup({ method: v2 })
      const failure = Promise.withResolvers<ChainCompletion>()
      execute.mockImplementationOnce(() => failure.promise)
      const step = stepOf(work)
      const run = runner.run(step, runner.estimate(step).id, reqId())
      previews[0]!(text('# 第一场\n林舟靠岸。\n'))
      previews[0]!({ kind: 'received', runId: newChainRunId(), unit: 0, attempt: 1 })
      previews[0]!({ kind: 'request', runId: newChainRunId(), unit: 0, attempt: 2 })
      previews[0]!({ ...text('修正后他把船靠岸。'), attempt: 2 })
      failure.reject(new ChainError(code))
      await vi.waitFor(() => { expect(runner.reconcile(run.id).state).toBe('failed') })
      for (const current of [runner, makeRunner(undefined, true)]) {
        const view = current.read(work.id)
        expect(view.unfinished).toEqual({ runId: run.id, state: 'failed', text: '修正后他把船靠岸。', continuable: true })
        expect(() => current.estimate({ ...step, retryFrom: run.id })).toThrow(plyError('HUA_PLY_NOT_FOUND'))
        expect(view.activeRun).toBeNull()
        expect(view).not.toHaveProperty('candidateVersions')
        expect(view.checkpoints).toEqual(work.checkpoints)
      }
    })

    it.each([
      ['EMPTY_RESPONSE', 'writeEmpty'], ['ACCOUNT_QUOTA', 'writeQuota'], ['HTTP_429', 'writeLimit'],
      ['STREAM_CLOSED', 'writeOffline'], ['TIMEOUT', 'writeTimeout'], ['HTTP_401', 'writeAuth'],
      ['untrusted vendor code', 'writeService'],
    ])('没有正文时仍可按运行找回 %s 的受控原因，重启不再派发', async (code, reason) => {
      const { runner, work, execute, makeRunner } = setup({ method: v2 })
      execute.mockResolvedValueOnce({
        status: 'failed', errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE', usage: defaultCost, diagnostics: [{ code, message: 'private' }],
      })
      const step = stepOf(work)
      const run = runner.run(step, runner.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(runner.reconcile(run.id).reason).toBe(reason) })
      const reopened = makeRunner(undefined, true)
      expect(reopened.read(work.id).stoppedRun).toEqual({ runId: run.id, state: 'failed', reason })
      expect(reopened.read(work.id)).not.toHaveProperty('unfinished')
      expect(reopened.read(work.id, { ...work.focus, episode: 2 })).not.toHaveProperty('stoppedRun')
      expect(reopened.reconcile(run.id).reason).toBe(reason)
      expect(execute).toHaveBeenCalledTimes(1)
    })

    it('异常退出后仍有最近一次合并保存的正文', () => {
      vi.useFakeTimers()
      onTestFinished(() => { vi.useRealTimers() })
      const { runner, work, previews, execute, makeRunner, database } = setup({ method: v2 })
      execute.mockImplementationOnce(pending)
      const step = stepOf(work)
      const run = runner.run(step, runner.estimate(step).id, reqId())
      const saved = () => database.read(db => db.get('SELECT partial_text FROM script_runs WHERE id=?', [run.id]))?.partial_text
      previews[0]!(text('第一行\n'))
      expect(saved()).toBeNull()
      vi.advanceTimersByTime(5000)
      expect(saved()).toBe('第一行\n')
      previews[0]!(text('第二行\n'))
      vi.advanceTimersByTime(5000)
      expect(saved()).toBe('第一行\n第二行\n')
      // 新进程没有内存中的正文，核对出中断后读取已保存的部分。
      const reopened = makeRunner()
      reopened.cancel(run.id)
      expect(reopened.read(work.id).unfinished).toMatchObject({ text: '第一行\n第二行\n', continuable: true })
    })
  })

  it('取消或派发失败恢复原候选，不增加采纳版本', async () => {
    const { runner, work, chains, policy, makeRunner } = setup()
    const step = stepOf(work)
    const first = runner.run(step, runner.estimate(step).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(first.chainRunId!)?.status).toBe('succeeded') })
    runner.reconcile(first.id)
    const revise = { ...step, candidate: { runId: first.id }, authorRequest: '保留结尾' }
    const quote = runner.estimate(revise)
    const next = runner.run(revise, quote.id, reqId())
    expect(runner.cancel(next.id).state).toBe('cancelled')
    expect(runner.read(work.id).activeRun?.id).toBe(first.id)
    policy.chainApproved = false
    expect(() => runner.run(revise, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    const restored = makeRunner(undefined, true).read(work.id)
    expect(restored.activeRun).toMatchObject({ id: first.id, state: 'awaiting_checkpoint' })
    expect(restored.checkpoints).toHaveLength(0)
  })

  it('把方法指令、全剧准备、跨阶段 follows 与承接窗口映射为稳定有序的 screenplay 请求并持久化运行', () => {
    const {
      database, documents, scope, runner, makeRunner, work, sourceDoc,
      runSpy, approvedSpy, onRun, seedCheckpoint,
    } = setup({
      method: multiStageMethod,
      episodes: [1, 2, 3, 4].map(episode => ({ episode, title: `第${episode}集` })),
    })

    // 修改原文为 v2：作品起点保持 v1，估价锁定最新原文 v2。
    documents.save(sourceDoc.id, '新版雨夜渡口原文，机密提示词内容不得泄露。', { ...person, expectedVersion: 1 })
    const sourceV2 = { documentId: sourceDoc.id, version: 2, position: null } as const

    const prepCp = seedCheckpoint(work.id, { stageId: scriptStage, stepId: prepStep, episode: null }, [sourceV2], '全剧圣经', '人物设定')
    const outlineCps: Checkpoint[] = []
    for (const ep of [1, 2, 3, 4]) {
      outlineCps.push(seedCheckpoint(work.id, { stageId: outlineStage, stepId: beatStep, episode: ep }, [sourceV2], `大纲${ep}`, `大纲内容${ep}`))
    }
    const polishCps: Checkpoint[] = []
    for (const ep of [1, 2, 3]) {
      const priorContinuity = polishCps.slice(-2).map(cp => ({
        documentId: cp.documentId, version: cp.version, position: cp.position, checkpointId: cp.id, sourceSeq: cp.seq,
      }))
      const draftInputs = [
        sourceV2,
        { documentId: prepCp.documentId, version: prepCp.version, position: prepCp.position, checkpointId: prepCp.id, sourceSeq: prepCp.seq },
        ...priorContinuity,
        {
          documentId: outlineCps[ep - 1]!.documentId, version: outlineCps[ep - 1]!.version,
          position: outlineCps[ep - 1]!.position, checkpointId: outlineCps[ep - 1]!.id, sourceSeq: outlineCps[ep - 1]!.seq,
        },
      ]
      const draftCp = seedCheckpoint(work.id, { stageId: scriptStage, stepId: draftStep, episode: ep }, draftInputs, `初稿${ep}`, `初稿${ep}`)
      const polishCp = seedCheckpoint(work.id, { stageId: scriptStage, stepId: polishStep, episode: ep }, [{
        documentId: draftCp.documentId, version: draftCp.version, position: draftCp.position, checkpointId: draftCp.id, sourceSeq: draftCp.seq,
      }], `精修${ep}`, `精修${ep}`)
      polishCps.push(polishCp)
    }

    // 第 4 集初稿：continuity=2 仅取第 2、3 集精修稿（不含第 1 集），且全剧圣经置前，分集按 2 -> 3 -> 4 升序。
    const current = runner.read(work.id, { stageId: scriptStage, stepId: draftStep, episode: 4 })
    expect(current.source).toEqual({ documentId: sourceDoc.id, version: 1 })
    const step = stepOf(current)
    const quote = runner.estimate(step)
    expect(runner.estimate(step)).toEqual(quote)
    expect(quote.materials).toEqual([
      { documentId: sourceDoc.id, version: 2, position: null },
      { documentId: prepCp.documentId, version: 1, position: prepCp.position, checkpointId: prepCp.id },
      { documentId: polishCps[1]!.documentId, version: 1, position: polishCps[1]!.position, checkpointId: polishCps[1]!.id },
      { documentId: polishCps[2]!.documentId, version: 1, position: polishCps[2]!.position, checkpointId: polishCps[2]!.id },
      { documentId: outlineCps[3]!.documentId, version: 1, position: outlineCps[3]!.position, checkpointId: outlineCps[3]!.id },
    ])
    expect(quote.target).toEqual({ kind: 'create', title: '潮汐 4 初稿' })
    expect(quote.ceiling).toEqual(defaultCost)

    // 修改估价返回副本不得篡改内部冻结报价或审批入参。
    Reflect.set(quote.ceiling, 'amount', 0)
    const firstMaterial = quote.materials[0]
    if (!firstMaterial) throw new Error('测试报价缺少原文材料')
    Reflect.set(firstMaterial, 'version', 999)

    const id = reqId()
    const started = runner.run(step, quote.id, id)
    expect(started).toMatchObject({
      scriptId: work.id,
      position: { stageId: scriptStage, stepId: draftStep, episode: 4 },
      requestId: id,
      quoteId: quote.id,
      state: 'running',
    })
    expect(started.chainRunId).toBeDefined()
    expect(started.jobId).toBeDefined()
    expect(approvedSpy).toHaveBeenCalledTimes(1)
    expect(approvedSpy.mock.calls[0]?.[0]).toMatchObject({
      id: quote.id,
      ceiling: defaultCost,
    })
    expect(approvedSpy.mock.calls[0]?.[0].materials[0]).toEqual({
      documentId: sourceDoc.id,
      version: 2,
      position: null,
    })

    expect(runSpy).toHaveBeenCalledTimes(1)
    const [playbookRunId, dispatchedRequest] = runSpy.mock.calls[0]!
    expect(playbookRunId).toBe(started.id)
    expect(dispatchedRequest).toEqual({
      chain: 'screenplay',
      scope,
      locale: 'zh-Hans',
      idempotencyKey: `ply:${started.id}`,
      intent: {
        instruction: '结合设定、大纲和前两集写本集剧本初稿',
        target: { kind: 'create', title: '潮汐 4 初稿' },
        source: { documentId: sourceDoc.id, version: 2 },
        continuity: [
          { documentId: prepCp.documentId, version: 1 },
          { documentId: polishCps[1]!.documentId, version: 1 },
          { documentId: polishCps[2]!.documentId, version: 1 },
          { documentId: outlineCps[3]!.documentId, version: 1 },
        ],
      },
    })
    expect(dispatchedRequest.intent).not.toHaveProperty('draft')

    // SQLite 持久行与事件载荷核对（不得泄露原文正文或提示词）。
    const row = database.read(db => db.get('SELECT * FROM script_runs WHERE id=?', [started.id]))
    expect(row).toMatchObject({
      id: started.id,
      script_id: work.id,
      request_id: id,
      request_hash: quote.requestDigest,
      expected_revision: step.expectedRevision,
      state: 'running',
      chain_run_id: started.chainRunId,
      error_code: null,
    })
    expect(JSON.parse(String(row?.position_json))).toEqual({ stageId: scriptStage, stepId: draftStep, episode: 4, episodeKey: 4 })
    expect(JSON.parse(String(row?.target_json))).toEqual({ kind: 'create', title: '潮汐 4 初稿' })
    expect(onRun.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'running'])
    expect(JSON.stringify(onRun.mock.calls)).not.toContain('机密提示词内容')

    // 重建服务实例（模拟重启）后仍能读取持久活动运行并阻止重复估价和手改。
    const reopened = makeRunner()
    const viewAfterRestart = reopened.read(work.id)
    expect(viewAfterRestart.focus).toEqual({ stageId: scriptStage, stepId: draftStep, episode: 4 })
    expect(viewAfterRestart.activeRun).toMatchObject({
      id: started.id,
      requestId: id,
      quoteId: quote.id,
      state: 'running',
      chainRunId: started.chainRunId,
    })
    expect(viewAfterRestart.actions).toEqual(['cancel', 'reconcile'])
    expect(() => reopened.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    // 重启后同键同参重放返回同一运行，零派发；同键异修订报冲突。
    expect(reopened.run(step, quote.id, id).id).toBe(started.id)
    expect(() => reopened.run({ ...step, expectedRevision: step.expectedRevision + 1 }, quote.id, id))
      .toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
    expect(runSpy).toHaveBeenCalledTimes(1)

    // 终态运行同样持久化原始修订，重启后同键异修订不可回放旧结果。
    database.transaction(db => { db.run("UPDATE script_runs SET state='failed' WHERE id=?", [started.id]) })
    const terminal = makeRunner()
    expect(() => terminal.run({ ...step, expectedRevision: step.expectedRevision + 1 }, quote.id, id))
      .toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
  })

  it('重写已有稿件先拦截未确认编辑，确认改稿后以 save 目标锁定 expectedVersion 且可由真实 screenplayChain 执行', async () => {
    const { database, documents, ctx, scope, runner, work, sourceDoc, seedCheckpoint } = setup()
    const cp = seedCheckpoint(work.id, work.focus, [{ documentId: sourceDoc.id, version: 1, position: null }], '第一集', '旧初稿')
    const current = runner.read(work.id, work.focus)

    // 手改稿件但未 amend -> estimate 报 HUA_PLY_STALE_INPUT 并附版本差异。
    documents.save(cp.documentId, '人工修改但未确认', { ...person, expectedVersion: 1 })
    expect(() => runner.estimate(stepOf(current, work.focus))).toThrow(expect.objectContaining({
      code: 'HUA_PLY_STALE_INPUT',
      details: {
        positions: [work.focus],
        changes: [{ documentId: cp.documentId, version: 1, position: work.focus, currentVersion: 2 }],
      },
    }))

    // amend 确认 v2 后再 estimate，目标锁定 save expectedVersion=2。
    const amended = runner.amend(stepOf(current, work.focus), { documentId: cp.documentId, version: 2 })
    const rewriteStep = stepOf(amended, work.focus)
    const quote = runner.estimate(rewriteStep)
    expect(quote.target).toEqual({ kind: 'save', documentId: cp.documentId, expectedVersion: 2 })

    // 用真实 screenplayChain 校验映射出的 ChainRequest 可直接执行。
    const realRegistry = new ChainRegistry(chainDefinitions.map(({ key }) => (
      key === 'screenplay'
        ? screenplayChain
        : { key, protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } }, execute: unused }
    )))
    const { chains: realChains, playbooks: realPlaybookChains } = createFakeChains({
      registry: realRegistry,
      canAccess: candidate => candidate.kind === scope.kind && candidate.id === scope.id,
      quote: () => defaultCost,
      approved: () => true,
      targets: {
        documents,
        storyAssets: { get: unused, manifest: unused, upsert: unused },
        styleProfiles: { read: unused, save: unused },
        insertPlan: unused,
        generation: { spec: unused },
        resolveBinding: unused,
      },
    })
    const dispatched = vi.fn(async (request: ChainRequest<'screenplay'>) => (
      screenplayChain.execute(request, {
        runId: newChainRunId(),
        signal: new AbortController().signal,
        protocols: screenplayProtocols['zh-Hans'],
        progress: () => {},
        model: {
          usage: defaultCost,
          limits: { maxRepairs: 1, maxInputTokens: 4000, maxTokens: 1000 },
          context: () => ({ documents: [], media: [] }),
          streamChainText: async () => '# 第一场 重写\n雨停了。',
        },
      })
    ))
    const realRunner = createPlaybookRunner({
      ctx,
      database,
      documents,
      canAccess: candidate => candidate.kind === scope.kind && candidate.id === scope.id,
      chains: realChains,
      playbookChains: {
        run: (plyRunId, request) => {
          void dispatched(request)
          return realPlaybookChains.run(plyRunId, request)
        },
        apply: (plyRunId, chainRunId, origin) => realPlaybookChains.apply(plyRunId, chainRunId, origin),
      },
      approved: () => true,
      origin: () => person,
    })
    const realQuote = realRunner.estimate(rewriteStep)
    const started = realRunner.run(rewriteStep, realQuote.id, reqId())
    expect(started.state).toBe('running')
    await expect(dispatched.mock.results[0]?.value).resolves.toMatchObject({
      status: 'succeeded',
      candidate: {
        chain: 'screenplay',
        content: '# 第一场 重写\n雨停了。',
        basisRefs: [{ documentId: sourceDoc.id, version: 1 }],
      },
    })
  })

  it('只取消有权限的活动步骤，迟到的成功不会覆盖取消，另一作品仍能交付候选', async () => {
    const { runner, work, otherScope, chains, policy, ctx, documents, database, privileged, onRun } = setup()
    const step = stepOf(work)
    const first = runner.run(step, runner.estimate(step).id, reqId())
    const cancel = vi.spyOn(chains, 'cancel')
    policy.allowed = false
    expect(() => runner.cancel(first.id)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(cancel).not.toHaveBeenCalled()
    policy.allowed = true
    const other = createPlaybookRunner({
      ctx, database, documents, chains, playbookChains: privileged, origin: () => person, approved: () => true,
      canAccess: scope => scope.kind === otherScope.kind && scope.id === otherScope.id,
    })
    expect(() => other.cancel(first.id)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(cancel).not.toHaveBeenCalled()
    const secondWork = runner.update(stepOf(runner.create(work.scope, {
      title: '另一部作品', methodId: work.methodId, source: work.source,
    })), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    const secondStep = stepOf(secondWork)
    const second = runner.run(secondStep, runner.estimate(secondStep).id, reqId())
    expect(runner.cancel(first.id).state).toBe('cancelled')
    await vi.waitFor(() => { expect(chains.outcome(second.chainRunId!)?.status).toBe('succeeded') })
    expect(runner.cancel(first.id).state).toBe('cancelled')
    expect(runner.cancel(second.id).state).toBe('awaiting_checkpoint')
    expect(runner.decide(secondStep, second.id, 'adopt').checkpoints).toHaveLength(1)
    expect(cancel).toHaveBeenCalledExactlyOnceWith(first.chainRunId)
    expect(onRun.mock.calls.filter(([event]) => event.state === 'cancelled')).toHaveLength(1)
    expect(runner.read(work.id).activeRun).toBeNull()
  })

  it('取消响应丢失时冻结运行，核对首个终态后释放名额', () => {
    const { runner, chains, work, makeRunner } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    const stop = chains.cancel.bind(chains)
    const cancel = vi.spyOn(chains, 'cancel').mockImplementationOnce(id => {
      stop(id)
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    })
    expect(runner.cancel(started.id)).toMatchObject({ state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
    expect(() => runner.cancel(started.id)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(() => runner.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(makeRunner().reconcile(started.id).state).toBe('cancelled')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(runner.read(work.id).activeRun).toBeNull()
  })

  it('冷启动只释放确认未派发的占位，已跨过派发标记但查不到链时冻结', () => {
    const { database, runner, work, runSpy, execute, makeRunner } = setup()
    const step = stepOf(work)
    const quote = runner.estimate(step)
    const first = reqId()
    database.transaction(db => {
      db.exec("CREATE TRIGGER stop_dispatch BEFORE UPDATE ON script_runs BEGIN SELECT RAISE(ABORT, 'offline'); END")
    })
    expect(() => runner.run(step, quote.id, first)).toThrow(plyError('HUA_PLY_STORAGE_FAILED'))
    expect(runSpy).not.toHaveBeenCalled()
    database.transaction(db => { db.exec('DROP TRIGGER stop_dispatch') })
    const resumed = makeRunner(database, true)
    expect(resumed.read(work.id).activeRun).toBeNull()
    expect(resumed.run(step, quote.id, first).state).toBe('interrupted')

    const second = reqId()
    const secondQuote = resumed.estimate(step)
    database.transaction(db => {
      db.exec("CREATE TRIGGER stop_state BEFORE UPDATE OF state ON script_runs BEGIN SELECT RAISE(ABORT, 'offline'); END")
    })
    runSpy.mockImplementationOnce(() => { throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN') })
    expect(() => resumed.run(step, secondQuote.id, second)).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    database.transaction(db => { db.exec('DROP TRIGGER stop_state') })
    const recovered = makeRunner(database, true)
    expect(recovered.run(step, secondQuote.id, second)).toMatchObject({ state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
    expect(() => recovered.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('终态通知按域回查，忽略载荷中的状态，重复或迟到通知不推进第二次', async () => {
    const { ctx, runner, work, chains, otherScope, onRun, applySpy, runSpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    const runId = started.chainRunId!
    await vi.waitFor(() => { expect(chains.outcome(runId)?.status).toBe('succeeded') })
    const event = { runId, seq: 3, state: 'cancelled', scope: work.scope } as const
    const get = vi.spyOn(chains, 'get')
    ctx.emit('hua/chains/settled', { ...event, scope: otherScope })
    expect(get).not.toHaveBeenCalled()
    ctx.emit('hua/chains/settled', event)
    ctx.emit('hua/chains/settled', event)
    expect(runner.read(work.id).activeRun?.state).toBe('awaiting_checkpoint')
    runner.decide(step, started.id, 'reject')
    ctx.emit('hua/chains/settled', event)
    expect(onRun.mock.calls.map(([e]) => e.state)).toEqual(['queued', 'running', 'awaiting_checkpoint', 'rejected'])
    expect(applySpy).not.toHaveBeenCalled()
    expect(runSpy).toHaveBeenCalledTimes(1)
  })

  it('CHN 取消同步通知重入时仅提交一次取消终态', () => {
    const { ctx, runner, work, chains, onRun } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    const cancel = chains.cancel.bind(chains)
    vi.spyOn(chains, 'cancel').mockImplementationOnce(id => {
      const stopped = cancel(id)
      ctx.emit('hua/chains/settled', { runId: id, scope: work.scope, seq: stopped.seq, state: 'cancelled' })
      return stopped
    })
    expect(runner.cancel(started.id).state).toBe('cancelled')
    expect(onRun.mock.calls.map(([e]) => e.state)).toEqual(['queued', 'running', 'cancelled'])
  })

  it('按已登记的链运行 ID 核对时记录缺失，持久化 unknown 并保留活动名额', () => {
    const { runner, makeRunner, work, chains, runSpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    const get = vi.spyOn(chains, 'get').mockImplementation(() => { throw new ChainError('HUA_CHAIN_RUN_NOT_FOUND') })

    const resumed = makeRunner()
    const result = resumed.reconcile(started.id)
    expect(get).toHaveBeenCalledExactlyOnceWith(started.chainRunId)
    expect(result).toMatchObject({
      id: started.id, chainRunId: started.chainRunId, state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
    })
    const reopened = makeRunner()
    expect(reopened.read(work.id).activeRun).toEqual(result)
    expect(reopened.reconcile(started.id)).toEqual(result)
    expect(() => reopened.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(runSpy).toHaveBeenCalledTimes(1)
  })

  it('撤销作品权限后，对账和决定均隐藏已采纳的运行与反向决定冲突', async () => {
    const { runner, work, chains, policy, applySpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)
    runner.decide(step, started.id, 'adopt')

    policy.allowed = false
    expect(() => runner.read(work.id)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(() => runner.reconcile(started.id)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(() => runner.decide(step, started.id, 'reject')).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(applySpy).toHaveBeenCalledTimes(1)
  })

  it('撤销作品权限后，决定隐藏运行忙碌状态，对账不查询链', () => {
    const { runner, work, chains, policy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    const get = vi.spyOn(chains, 'get')
    policy.allowed = false
    expect(() => runner.decide(step, started.id, 'reject')).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(() => runner.reconcile(started.id)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(get).not.toHaveBeenCalled()
  })

  it('持久运行核对候选后采纳一次并登记父检查点，相同决定重放且反向决定冲突', async () => {
    const { runner, work, sourceDoc, chains, applySpy, seedCheckpoint } = setup()
    const parent = seedCheckpoint(work.id, work.focus, [
      { documentId: sourceDoc.id, version: 1, position: null },
    ], '原稿', '作者原稿')
    const step = stepOf(runner.read(work.id, work.focus))
    const quote = runner.estimate(step)
    const started = runner.run(step, quote.id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })

    expect(runner.reconcile(started.id)).toMatchObject({ id: started.id, state: 'awaiting_checkpoint' })
    const adopted = runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'adopt')
    expect(adopted).toMatchObject({
      revision: 4,
      checkpoints: [
        { kind: 'adopt', parentId: null, documentId: parent.documentId, version: 1 },
        { kind: 'adopt', runId: started.id, parentId: parent.id, documentId: parent.documentId, version: 2 },
      ],
      activeRun: null,
    })
    expect(runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'adopt')).toEqual(adopted)
    expect(() => runner.decide({ scriptId: work.id, expectedRevision: 4 }, started.id, 'reject'))
      .toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
    expect(applySpy).toHaveBeenCalledExactlyOnceWith(started.id, started.chainRunId, person)
    expect(runner.handoff(work.id, 1)).toEqual({ documentId: parent.documentId, version: 2 })
  })

  it('采纳精修稿的通知中原文变版，即使直接引用的初稿未变也恢复待审供拒绝', async () => {
    const method: MethodDefinition = {
      ...simpleMethod,
      delivery: { stageId: simpleStage, stepId: polishStep },
      stages: [{
        ...simpleMethod.stages[0]!,
        steps: [...simpleMethod.stages[0]!.steps, {
          id: polishStep, title: '精修', instruction: '精修初稿', scope: 'episode',
          context: [{ kind: 'step', stageId: simpleStage, stepId: simpleStep }],
        }],
      }],
    }
    const { runner, work, sourceDoc, seedCheckpoint, chains, documents, onRun, applySpy } = setup({ method })
    const draft = seedCheckpoint(work.id, work.focus, [{ ...work.source, position: null }], '初稿', '雨夜')
    const step = stepOf(runner.read(work.id, { ...work.focus, stepId: polishStep }))
    const quote = runner.estimate(step)
    expect(quote.materials).toMatchObject([{ documentId: draft.documentId, version: 1 }])
    const started = runner.run(step, quote.id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)
    onRun.mockImplementationOnce(({ state }) => {
      if (state === 'applying') documents.save(sourceDoc.id, '改写原文', { ...person, expectedVersion: 1 })
    })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_STALE_INPUT'))
    expect(applySpy).not.toHaveBeenCalled()
    expect(chains.outcome(started.chainRunId)).toMatchObject({ receipts: [] })
    expect(runner.read(work.id)).toMatchObject({
      activeRun: { state: 'awaiting_checkpoint' }, actions: ['reject'], checkpoints: [], revision: step.expectedRevision,
    })
    expect(runner.decide(step, started.id, 'reject').activeRun).toBeNull()
  })

  it('采纳通知中撤权时不调用 CHN，恢复权限后仍可拒绝', async () => {
    const { runner, work, chains, policy, onRun, applySpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)
    onRun.mockImplementationOnce(({ state }) => {
      if (state === 'applying') policy.allowed = false
    })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(applySpy).not.toHaveBeenCalled()
    policy.allowed = true
    expect(runner.decide(step, started.id, 'reject').activeRun).toBeNull()
  })

  it.each(['reject', 'adopt'] as const)('写前复核暂时读不到 DOC 时恢复待审，重启后可决定 %s', async action => {
    const { runner, makeRunner, work, chains, documents, onRun, applySpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)
    onRun.mockImplementationOnce(({ state }) => {
      if (state === 'applying') {
        vi.spyOn(documents, 'list').mockImplementationOnce(() => { throw new DocumentError('HUA_DOC_STORAGE_FAILED') })
      }
    })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(expect.objectContaining({
      code: 'HUA_PLY_STORAGE_FAILED', details: { causeCode: 'HUA_DOC_STORAGE_FAILED' },
    }))
    expect(applySpy).not.toHaveBeenCalled()
    expect(chains.outcome(started.chainRunId!)).toMatchObject({ receipts: [] })
    const resumed = makeRunner()
    expect(resumed.read(work.id).activeRun).toMatchObject({
      id: started.id, state: 'awaiting_checkpoint', errorCode: 'HUA_PLY_STORAGE_FAILED',
    })
    expect(resumed.decide(step, started.id, action).activeRun).toBeNull()
    expect(applySpy).toHaveBeenCalledTimes(action === 'adopt' ? 1 : 0)
  })

  it('applying 通知中同步对账和拒绝不能撤销采纳，文档回执与检查点各登记一次', async () => {
    const { runner, work, chains, onRun, applySpy } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)

    const reconcile = vi.fn(() => runner.reconcile(started.id))
    const reject = vi.fn(() => runner.decide(step, started.id, 'reject'))
    onRun.mockImplementationOnce(({ state }) => {
      if (state !== 'applying') return
      reconcile()
      reject()
    })
    const adopted = runner.decide(step, started.id, 'adopt')
    expect(reconcile).toHaveReturnedWith(expect.objectContaining({ state: 'applying' }))
    expect(reject.mock.results).toEqual([{ type: 'throw', value: plyError('HUA_PLY_BUSY') }])
    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(chains.outcome(started.chainRunId)).toMatchObject({ receipts: [{ kind: 'document' }] })
    expect(adopted).toMatchObject({ activeRun: null, checkpoints: [{ runId: started.id }] })
    expect(runner.reconcile(started.id).state).toBe('adopted')
  })

  it('逐处采纳后丢失回执，重启核对合成稿而非整份候选，只登记一次', async () => {
    const { runner, work, makeRunner, documents, sourceDoc, seedCheckpoint, execute, applySpy } = setup()
    const source = { documentId: sourceDoc.id, version: 1, position: null }
    const cp = seedCheckpoint(work.id, work.focus, [source], '第一集', '雨夜\n渡口\n离别')
    documents.save(sourceDoc.id, '晴天相逢', { ...person, expectedVersion: 1 })
    const step = { ...stepOf(runner.read(work.id, work.focus)), syncDrafts: [cp.id] }
    execute.mockResolvedValueOnce({
      status: 'succeeded', diagnostics: [], usage: defaultCost, candidate: {
        chain: 'screenplay', content: '晴天\n渡口\n重逢', basisRefs: [{ documentId: sourceDoc.id, version: 2 }],
      },
    })
    const run = runner.run(step, runner.estimate(step).id, reqId())
    await vi.waitFor(() => { expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint') })
    const write = applySpy.getMockImplementation()!
    applySpy.mockImplementationOnce((...args) => {
      write(...args)
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    })
    const decision = { acceptChanges: [1] }
    expect(() => runner.decide(step, run.id, decision)).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    const resumed = makeRunner(undefined, true)
    expect(resumed.reconcile(run.id).state).toBe('adopted')
    expect(resumed.decide(step, run.id, decision).checkpoints).toHaveLength(2)
    expect(documents.read(cp.documentId)).toMatchObject({ version: 2, content: '晴天\n渡口\n离别' })
    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('DOC 写入后丢失响应时显示核对入口，重启后只补记一次检查点', async () => {
    const { runner, makeRunner, work, chains, privileged, applySpy, runSpy, documents, onRun } = setup()
    const step = stepOf(work)
    const quote = runner.estimate(step)
    const id = reqId()
    const started = runner.run(step, quote.id, id)
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)
    applySpy.mockImplementationOnce((...args) => {
      privileged.apply(...args)
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    expect(chains.outcome(started.chainRunId!)).toMatchObject({ receipts: [{ kind: 'document' }] })
    const unknown = { id: started.id, state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' }
    expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'unknown', errorCode: unknown.errorCode }))
    expect(runner.read(work.id)).toMatchObject({ activeRun: unknown, actions: ['reconcile'], checkpoints: [] })
    const resumed = makeRunner()
    expect(resumed.read(work.id)).toMatchObject({ activeRun: unknown, actions: ['reconcile'], checkpoints: [] })
    expect(resumed.run(step, quote.id, id)).toMatchObject(unknown)
    expect(resumed.reconcile(started.id).state).toBe('adopted')
    expect(resumed.reconcile(started.id).state).toBe('adopted')
    expect(resumed.read(work.id, work.focus)).toMatchObject({
      revision: 3, activeRun: null, checkpoints: [{ runId: started.id, version: 1 }],
    })
    expect(documents.list(work.scope, { kind: 'script' })).toHaveLength(1)
    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
  })

  it('核对时只接受同一链的唯一 DOC 回执和对应历史版本，后续手改不改变采纳版本', async () => {
    const { runner, work, chains, privileged, applySpy, documents, ctx, makeRunner, database } = setup()
    const step = stepOf(work)
    const started = runner.run(step, runner.estimate(step).id, reqId())
    const id = started.chainRunId!
    await vi.waitFor(() => { expect(chains.outcome(id)?.status).toBe('succeeded') })
    runner.reconcile(started.id)
    applySpy.mockImplementationOnce((...args) => {
      privileged.apply(...args)
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    const outcome = chains.outcome(id)
    const receipt = outcome?.receipts[0]
    if (outcome?.status !== 'succeeded' || receipt?.kind !== 'document') throw new Error('缺少文档回执')
    const lookup = vi.spyOn(chains, 'outcome')
    const checkpoint = vi.fn()
    ctx.on('hua/playbooks/checkpoint', checkpoint)
    const resumed = makeRunner(database)
    for (const receipts of [
      [receipt, receipt], [{ ...receipt, runId: newChainRunId() }], [{ ...receipt, version: 2 }],
      [{ ...receipt, documentId: work.source.documentId }],
    ]) {
      lookup.mockReturnValueOnce({ ...outcome, receipts })
      expect(resumed.reconcile(started.id).state).toBe('unknown')
    }
    const candidate = outcome.candidate
    if (candidate.chain !== 'screenplay') throw new Error('缺少剧本候选')
    lookup.mockReturnValueOnce({ ...outcome, candidate: { ...candidate, content: '另一份正文' } })
    expect(resumed.reconcile(started.id).state).toBe('unknown')
    vi.spyOn(documents, 'read').mockImplementationOnce(() => { throw new DocumentError('HUA_DOC_STORAGE_FAILED') })
    expect(resumed.reconcile(started.id).state).toBe('unknown')
    expect(checkpoint).not.toHaveBeenCalled()
    expect(resumed.read(work.id)).toMatchObject({ revision: 2, actions: ['reconcile'] })
    documents.save(receipt.documentId, '作者手改', { ...person, expectedVersion: 1 })
    const event = { runId: id, scope: work.scope, seq: 4, itemKey: 'all', targetIds: [receipt.documentId], warnings: [] }
    ctx.emit('hua/chains/applied', event)
    ctx.emit('hua/chains/applied', event)
    expect(resumed.read(work.id, step)).toMatchObject({
      revision: 3, checkpoints: [{ documentId: receipt.documentId, version: 1 }], activeRun: null,
    })
    expect(checkpoint).toHaveBeenCalledTimes(1)
    expect(applySpy).toHaveBeenCalledTimes(1)
  })

  it('应用结果不明时重启和反复对账保持冻结，收到 CHN 回执后补记检查点且不重复应用', async () => {
    const { runner, makeRunner, work, chains, privileged, applySpy } = setup()
    const step = stepOf(work)
    const quote = runner.estimate(step)
    const started = runner.run(step, quote.id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)

    applySpy.mockImplementationOnce(() => { throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN') })
    expect(() => runner.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    const resumed = makeRunner()
    vi.spyOn(chains, 'get').mockImplementationOnce(() => { throw new ChainError('HUA_CHAIN_RUN_NOT_FOUND') })
    const unknown = { state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' }
    expect(resumed.reconcile(started.id)).toMatchObject(unknown)
    expect(resumed.reconcile(started.id)).toMatchObject(unknown)
    expect(resumed.read(work.id)).toMatchObject({ activeRun: unknown, actions: ['reconcile'], checkpoints: [] })
    expect(() => resumed.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(() => resumed.decide(step, started.id, 'reject')).toThrow(plyError('HUA_PLY_BUSY'))
    expect(() => resumed.decide(step, started.id, 'adopt')).toThrow(plyError('HUA_PLY_BUSY'))

    const receipt = privileged.apply(started.id, started.chainRunId, person)
    expect(resumed.reconcile(started.id)).toMatchObject({ state: 'adopted' })
    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(resumed.read(work.id, work.focus)).toMatchObject({
      revision: 3,
      checkpoints: [{ kind: 'adopt', runId: started.id, parentId: null, documentId: receipt.documentId, version: 1 }],
      activeRun: null,
    })
  })

  it('持久拒绝保留原采纳稿，并阻止上游并发改稿被候选覆盖', async () => {
    const { runner, documents, work, sourceDoc, chains, applySpy, seedCheckpoint } = setup()
    const original = seedCheckpoint(work.id, work.focus, [
      { documentId: sourceDoc.id, version: 1, position: null },
    ], '原稿', '作者原稿')
    const step = stepOf(runner.read(work.id, work.focus))
    const quote = runner.estimate(step)
    const started = runner.run(step, quote.id, reqId())
    if (!started.chainRunId) throw new Error('缺少链运行标识')
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    runner.reconcile(started.id)

    documents.save(original.documentId, '并发手改内容', { ...person, expectedVersion: 1 })
    expect(() => runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'adopt'))
      .toThrow(plyError('HUA_PLY_STALE_INPUT'))
    expect(documents.read(original.documentId).content).toBe('并发手改内容')
    expect(runner.read(work.id, work.focus)).toMatchObject({ revision: 3, checkpoints: [{ version: 1 }] })
    expect(applySpy).not.toHaveBeenCalled()

    const rejected = runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'reject')
    expect(rejected).toMatchObject({ revision: 3, checkpoints: [original], activeRun: null })
    expect(runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'reject')).toEqual(rejected)
    expect(() => runner.decide({ scriptId: work.id, expectedRevision: step.expectedRevision }, started.id, 'adopt'))
      .toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
    expect(() => runner.handoff(work.id, 1)).toThrow(plyError('HUA_PLY_STALE_INPUT'))
    expect(documents.read(original.documentId).content).toBe('并发手改内容')
  })

  it('未授权、缺价、旧报价、价格漂移、输入变版与拒批均零派发且不写 script_runs', () => {
    const {
      database, documents, scope, policy, runner, method, work, sourceDoc,
      estimateSpy, runSpy, approvedSpy, execute,
    } = setup()
    const step = stepOf(work)
    const countRuns = () => database.read(db => db.all('SELECT id FROM script_runs')).length

    // 1. 未授权：estimate 与 run 均报 NOT_FOUND 且零调用。
    policy.allowed = false
    expect(() => runner.estimate(step)).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(() => runner.run(step, brandString<QuoteId>('fake'), brandString<RequestId>('   ')))
      .toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(estimateSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()
    expect(countRuns()).toBe(0)
    policy.allowed = true

    // 2. 缺价或非法估价（负金额/NaN/空币种）-> HUA_PLY_APPROVAL_REQUIRED。
    policy.ceiling = undefined
    expect(() => runner.estimate(step)).toThrow(expect.objectContaining({
      code: 'HUA_PLY_APPROVAL_REQUIRED',
      details: { causeCode: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' },
    }))
    policy.ceiling = { currency: 'CNY', amount: -1, metrics: {} }
    expect(() => runner.estimate(step)).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    policy.ceiling = structuredClone(defaultCost)

    // 3. 未知/伪造报价 ID 与跨作品/跨位置复用报价 -> HUA_PLY_APPROVAL_REQUIRED，零派发。
    const quote = runner.estimate(step)
    expect(() => runner.run(step, brandString<QuoteId>('unknown-quote'), reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    expect(() => runner.run({ ...step, episode: 2 }, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    const secondWork = runner.update(stepOf(runner.create(scope, {
      title: '第二部',
      methodId: method.id,
      source: { documentId: sourceDoc.id, version: 1 },
    })), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    expect(() => runner.run(stepOf(secondWork), quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    expect(countRuns()).toBe(0)

    // 4. 报价指标键顺序变化不改变摘要，但价格金额或币种漂移须重新审批。
    policy.ceiling = { currency: 'CNY', amount: 2.5, metrics: { inputTokens: 1200, calls: 3 } }
    expect(runner.estimate(step).id).toBe(quote.id)
    policy.ceiling = { currency: 'CNY', amount: 9.9, metrics: { calls: 3 } }
    expect(() => runner.run(step, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    expect(approvedSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()
    expect(countRuns()).toBe(0)
    policy.ceiling = structuredClone(defaultCost)

    // 5. Host 侧未审批或审批回调抛错 -> HUA_PLY_APPROVAL_REQUIRED，零落库、零派发。
    policy.approved = false
    expect(() => runner.run(step, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    approvedSpy.mockImplementationOnce(() => { throw new Error('policy unavailable') })
    expect(() => runner.run(step, quote.id, reqId())).toThrow(plyError('HUA_PLY_APPROVAL_REQUIRED'))
    expect(runSpy).not.toHaveBeenCalled()
    expect(countRuns()).toBe(0)
    policy.approved = true

    // 6. 链侧拒批 -> 报 APPROVAL_REQUIRED，登记行回落 failed 释放活动名额且零执行。
    policy.chainApproved = false
    const deniedReq = reqId()
    expect(() => runner.run(step, quote.id, deniedReq)).toThrow(expect.objectContaining({
      code: 'HUA_PLY_APPROVAL_REQUIRED',
      details: { causeCode: 'HUA_CHAIN_APPROVAL_REQUIRED' },
    }))
    expect(execute).not.toHaveBeenCalled()
    expect(runner.read(work.id).activeRun).toBeNull()
    expect(runner.run(step, quote.id, deniedReq)).toMatchObject({ state: 'failed', errorCode: 'HUA_PLY_APPROVAL_REQUIRED' })
    policy.chainApproved = true

    // 7. 原文变版（即使价格也随之变动）-> HUA_PLY_STALE_INPUT 并附变化详情，零派发。
    documents.save(sourceDoc.id, '新版原文', { ...person, expectedVersion: 1 })
    policy.ceiling = { currency: 'CNY', amount: 3.0, metrics: { calls: 3 } }
    expect(() => runner.run(step, quote.id, reqId())).toThrow(expect.objectContaining({
      code: 'HUA_PLY_STALE_INPUT',
      details: {
        positions: [work.focus],
        changes: [{ documentId: sourceDoc.id, version: 1, position: null, currentVersion: 2 }],
      },
    }))
    expect(execute).not.toHaveBeenCalled()
    // 空白 requestId 报 REQUEST_CONFLICT。
    expect(() => runner.run(step, quote.id, brandString<RequestId>('  '))).toThrow(plyError('HUA_PLY_REQUEST_CONFLICT'))
  })

  it.each(['启动方', '另一连接'])('%s 在 queued 通知中对账保留占位，派发一次后候选可正常拒绝', async source => {
    const { path, runner, makeRunner, work, chains, onRun, runSpy } = setup()
    let observer = runner
    if (source === '另一连接') {
      const connection = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
      onTestFinished(() => { connection.close() })
      observer = makeRunner(connection)
    }
    const step = stepOf(work)
    const quote = runner.estimate(step)
    const id = reqId()
    const find = vi.spyOn(chains, 'findByKey')
    const reconcile = vi.fn(observer.reconcile.bind(observer))
    onRun.mockImplementationOnce(({ state, runId }) => {
      if (state === 'queued') reconcile(runId)
    })

    const started = runner.run(step, quote.id, id)
    if (source === '另一连接') expect(find).toHaveBeenCalledExactlyOnceWith(work.scope, `ply:${started.id}`)
    else expect(find).not.toHaveBeenCalled()
    expect(reconcile).toHaveReturnedWith(expect.objectContaining({ id: started.id, state: 'queued' }))
    expect(onRun.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'running'])
    expect(runner.run(step, quote.id, id)).toEqual(started)
    expect(observer.run(step, quote.id, id)).toMatchObject({ id: started.id, chainRunId: started.chainRunId })
    expect(runSpy).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => { expect(chains.outcome(started.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
    expect(observer.reconcile(started.id).state).toBe('awaiting_checkpoint')
    expect(runner.decide(step, started.id, 'reject').activeRun).toBeNull()
    expect(runner.estimate(step).id).toBe(quote.id)
  })

  it('同键同步重入仅派发一次，异参冲突、已有活动运行阻断新键且跨作品同键互不干扰', () => {
    const { runner, method, scope, sourceDoc, work, runSpy, execute } = setup()
    const step = stepOf(work)
    const quote = runner.estimate(step)
    const id = reqId()
    const dispatch = runSpy.getMockImplementation()!
    const reenter = vi.fn(() => runner.run(step, quote.id, id))
    runSpy.mockImplementationOnce((...args) => {
      reenter()
      return dispatch(...args)
    })

    const started = runner.run(step, quote.id, id)
    expect(reenter).toHaveReturnedWith(expect.objectContaining({ id: started.id, state: 'queued' }))
    expect(runner.run(step, quote.id, id).id).toBe(started.id)
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)

    // 同作品同键异参（不同位置、不同修订、不同报价 ID）均报 HUA_PLY_REQUEST_CONFLICT。
    expect(() => runner.run({ ...step, episode: 2 }, quote.id, id))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT', details: { scriptId: work.id, runId: started.id } }))
    expect(() => runner.run({ ...step, expectedRevision: 3 }, quote.id, id))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT', details: { scriptId: work.id, runId: started.id } }))
    expect(() => runner.run(step, brandString<QuoteId>('other-quote'), id))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT', details: { scriptId: work.id, runId: started.id } }))

    // 同作品不同键受活动运行阻断。
    expect(() => runner.run(step, quote.id, reqId()))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_BUSY', details: { scriptId: work.id, runId: started.id } }))

    // 不同作品可使用相同 requestId 独立启动。
    const otherWork = runner.update(stepOf(runner.create(scope, {
      title: '另一部作品',
      methodId: method.id,
      source: { documentId: sourceDoc.id, version: 1 },
    })), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    const otherStep = stepOf(otherWork)
    const otherQuote = runner.estimate(otherStep)
    const otherRun = runner.run(otherStep, otherQuote.id, id)
    expect(otherRun.id).not.toBe(started.id)
    expect(otherRun.state).toBe('running')
    expect(runSpy).toHaveBeenCalledTimes(2)
  })

  it('queued 通知后若原文变版或权限撤销则中止派发；派发结果不明或落库失败时冻结名额防重复派发', () => {
    const { database, documents, policy, runner, work, sourceDoc, runSpy, onRun, chains, makeRunner } = setup()
    const step = stepOf(work)

    // 1. queued 同步监听器改动原文 -> 复核拦截，零派发，释放名额。
    const quote1 = runner.estimate(step)
    onRun.mockImplementationOnce(({ state }) => {
      if (state === 'queued') documents.save(sourceDoc.id, '监听期内改稿', { ...person, expectedVersion: 1 })
    })
    expect(() => runner.run(step, quote1.id, reqId())).toThrow(plyError('HUA_PLY_STALE_INPUT'))
    expect(runSpy).not.toHaveBeenCalled()
    expect(runner.read(work.id).activeRun).toBeNull()

    // 2. queued 同步监听器撤销权限 -> 复核拦截，零派发，释放名额。
    const quote2 = runner.estimate(step)
    onRun.mockImplementationOnce(({ state }) => {
      if (state === 'queued') policy.allowed = false
    })
    expect(() => runner.run(step, quote2.id, reqId())).toThrow(plyError('HUA_PLY_NOT_FOUND'))
    expect(runSpy).not.toHaveBeenCalled()
    policy.allowed = true
    expect(runner.read(work.id).activeRun).toBeNull()

    // 3. CHN 同步返回 interrupted -> 落库 interrupted 并释放名额。
    const quote3 = runner.estimate(step)
    const interruptedChainId = newChainRunId()
    runSpy.mockImplementationOnce((): ChainRun => ({
      id: interruptedChainId,
      jobId: null,
      chain: 'screenplay',
      scope: work.scope,
      application: 'playbook',
      status: 'interrupted',
      seq: 2,
      stage: 'queued',
      attempt: 0,
      progress: { completed: 0, total: 1 },
    }))
    const interrupted = runner.run(step, quote3.id, reqId())
    expect(interrupted).toMatchObject({
      state: 'interrupted',
      chainRunId: interruptedChainId,
      errorCode: 'HUA_PLY_CHAIN_FAILED',
    })
    expect(runner.read(work.id).activeRun).toBeNull()

    // 4. 派发抛出未知异常或 HUA_CHAIN_OUTCOME_UNKNOWN（可能已派发）-> 冻结为 unknown，不泄露内部详情。
    const quote4 = runner.estimate(step)
    const lostReq = reqId()
    runSpy.mockImplementationOnce(() => { throw new Error('secret-host-path:/tmp/key') })
    const lost = runner.run(step, quote4.id, lostReq)
    expect(lost).toMatchObject({ state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
    expect(JSON.stringify(lost)).not.toContain('secret-host-path')
    expect(runner.read(work.id).activeRun).toEqual(lost)
    expect(runner.read(work.id).actions).toEqual(['reconcile'])
    expect(() => runner.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    expect(runner.run(step, quote4.id, lostReq)).toEqual(lost)
    expect(runSpy).toHaveBeenCalledTimes(2)

    database.transaction(db => { db.run("UPDATE script_runs SET state='failed' WHERE id=?", [lost.id]) })
    const quote4b = runner.estimate(step)
    runSpy.mockImplementationOnce(() => { throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN') })
    const chainLost = runner.run(step, quote4b.id, reqId())
    expect(chainLost).toMatchObject({
      state: 'unknown',
      errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
      chainErrorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
    })

    // 5. 派发成功但 UPDATE script_runs 失败 -> 仍占 queued 活动名额并报 OUTCOME_UNKNOWN。
    database.transaction(db => { db.run("UPDATE script_runs SET state='failed' WHERE id=?", [chainLost.id]) })
    const quote5 = runner.estimate(step)
    database.transaction(db => {
      db.exec("CREATE TRIGGER fail_run_update BEFORE UPDATE OF state ON script_runs BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    })
    expect(() => runner.run(step, quote5.id, reqId())).toThrow(plyError('HUA_PLY_OUTCOME_UNKNOWN'))
    const queued = runner.read(work.id).activeRun
    expect(queued?.state).toBe('queued')
    expect(() => runner.estimate(step)).toThrow(plyError('HUA_PLY_BUSY'))
    database.transaction(db => { db.exec('DROP TRIGGER fail_run_update') })

    const find = vi.spyOn(chains, 'findByKey')
    const resumed = makeRunner(database, true).read(work.id).activeRun!
    expect(find).toHaveBeenCalledExactlyOnceWith(work.scope, `ply:${queued!.id}`)
    expect(resumed).toMatchObject({ id: queued!.id, state: 'running' })
    expect(resumed.chainRunId).toBeDefined()
    expect(runSpy).toHaveBeenCalledTimes(4)
  })

  describe('多线程竞争', () => {
    let worker: Worker

    // Worker 经 tsx 现场编译全部依赖，冷缓存下需数秒。这是准备工作，只做一次，不占用例的时限。
    beforeAll(async () => {
      worker = new Worker(new URL('./runner-worker.mjs', import.meta.url))
      await once(worker, 'message')
    }, 30_000)
    afterAll(async () => { await worker.terminate() })

    it('多线程并发连接同键竞争只派发一次，异键竞争只允许一方占用活动名额', async () => {
      async function raceWorkers(sameKey: boolean) {
        const { path, scope, runner, work, runSpy } = setup()
        const step = stepOf(work)
        const sharedId = reqId()
        const workerRequestId = sameKey ? sharedId : reqId()
        const quote = runner.estimate(step)
        const ready = once(worker, 'message')
        worker.postMessage({ path, scope, step, requestId: workerRequestId, ceiling: defaultCost })
        expect(await ready).toEqual([{ quoteId: quote.id }])

        const workerResult = once(worker, 'message') as Promise<[{ ok: boolean; runId?: string; state?: string; code?: string; dispatches: number }]>
        worker.postMessage('go')
        let mainResult: { ok: true; runId: string } | { ok: false; code: string }
        try {
          const view = runner.run(step, quote.id, sharedId)
          mainResult = { ok: true, runId: view.id }
        } catch (error) {
          mainResult = { ok: false, code: error instanceof PlaybookError ? error.code : 'UNKNOWN' }
        }
        const [peer] = await workerResult
        return { mainResult, peer, mainDispatches: runSpy.mock.calls.length }
      }

      // 同键并发：双方返回同一个 RunId，总派发次数严格为 1。
      const same = await raceWorkers(true)
      expect(same.mainResult).toMatchObject({ ok: true })
      expect(same.peer).toMatchObject({ ok: true })
      if (same.mainResult.ok) expect(same.peer.runId).toBe(same.mainResult.runId)
      expect(same.mainDispatches + same.peer.dispatches).toBe(1)

      // 异键并发：严格只有一方成功派发，另一方报 HUA_PLY_BUSY 且零派发。
      const diff = await raceWorkers(false)
      expect(diff.mainDispatches + diff.peer.dispatches).toBe(1)
      const outcomes = [
        diff.mainResult.ok ? 'ok' : diff.mainResult.code,
        diff.peer.ok ? 'ok' : diff.peer.code,
      ].sort()
      expect(outcomes).toEqual(['HUA_PLY_BUSY', 'ok'])
    })
  })

  it('script_runs 持久化 JSON 损坏时明确报 HUA_PLY_STORAGE_FAILED', () => {
    const { database, runner, work } = setup()
    database.transaction(db => db.run(`INSERT INTO script_runs
      (id, created_at, updated_at, script_id, request_id, request_hash, position_json, inputs_json, target_json, state)
      VALUES (?, 1, 1, ?, ?, 'hash', ?, '[]', '{}', 'unknown')`, [uuidv7(), work.id, uuidv7(), JSON.stringify(work.focus)]))
    expect(() => runner.read(work.id)).toThrow(plyError('HUA_PLY_STORAGE_FAILED'))
  })
})

it('逐文件校验 mina 来源清单、散列、编译正文和双语默认包', () => {
  execFileSync(process.execPath, ['scripts/default-method.mjs', '--check'], { cwd: new URL('../', import.meta.url) })
})

it.each(['zh-Hans', 'en'] as const)('从故事逐步采纳 %s 默认方法的 23 份稿件', async language => {
  const method = defaultMethod(language)
  const { runner, work, sourceDoc, chains, execute } = setup({ method, episodes: [{ episode: 1, title: '渡口' }] })
  const stream = vi.fn(async () => '雨夜，林舟在渡口找到了失踪的妹妹。')
  execute.mockImplementation(request => screenplayChain.execute(request, {
    runId: newChainRunId(), signal: new AbortController().signal, protocols: screenplayProtocols[language],
    progress: () => {},
    model: {
      usage: defaultCost, limits: { maxRepairs: 1, maxInputTokens: 128000, maxTokens: 1000 },
      context: () => ({ documents: [], media: [] }), streamChainText: stream,
    },
  }))
  const finals: Checkpoint[] = []
  for (const stage of method.stages) {
    if (stage.episodic && !runner.read(work.id).episodeCount) {
      const ready = runner.read(work.id)
      expect(ready.suggestedEpisodeCount).toBe(stage.episodic.batchSize)
      runner.update(stepOf(ready), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    }
    const earlier: Checkpoint[] = []
    for (const definition of stage.steps) {
      const step = stepOf(runner.read(work.id))
      expect(step.stepId).toBe(definition.id)
      const quote = runner.estimate(step)
      const run = runner.run(step, quote.id, reqId())
      await vi.waitFor(() => { expect(chains.outcome(run.chainRunId!)?.status).toBe('succeeded') }, { interval: 1 })
      const request = execute.mock.lastCall![0]
      if (request.chain !== 'screenplay') throw new Error(request.chain)
      expect(request.locale).toBe(language)
      expect(request.intent.source).toEqual({ documentId: sourceDoc.id, version: 1 })
      expect(request.intent.continuity ?? []).toEqual([...finals, ...earlier].map(({ documentId, version }) => ({ documentId, version })))
      expect(request.intent.step?.modules).toEqual(definition.modules!.map(key => {
        const { name, body, version } = method.modules!.find(item => item.key === key)!
        return { key, name, body, version }
      }))
      expect(request.intent.instruction).toBe(definition.instruction)
      expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint')
      runner.decide(step, run.id, 'adopt')
      earlier.push(runner.read(work.id, step).checkpoints[0]!)
    }
    finals.push(earlier.at(-1)!)
  }
  expect(stream).toHaveBeenCalledTimes(23)
  expect(runner.read(work.id).progress).toEqual({ completed: 23, total: 23 })
  expect(runner.handoff(work.id, 1).documentId).toBe(finals.at(-1)!.documentId)
}, 20000)

it('正文预读下一集已采纳细纲，细纲回看最近两份前集正文，缺稿不阻塞', () => {
  const method = defaultMethod('en')
  const episodes = [1, 2, 3, 4, 5].map(episode => ({ episode, title: String(episode) }))
  const { runner, work, seedCheckpoint } = setup({ method, episodes })
  const [synopsis, outline, beats, script] = method.stages
  const seed = (stage: MethodDefinition['stages'][number], episode: number | null) => {
    seedCheckpoint(work.id, { stageId: stage.id, stepId: stage.steps.at(-1)!.id, episode }, [], '稿件', '雨夜')
  }
  for (const stage of [synopsis!, outline!]) {
    for (const step of stage.steps) seedCheckpoint(work.id, { stageId: stage.id, stepId: step.id, episode: null }, [], '稿件', '雨夜')
  }
  runner.update(stepOf(runner.read(work.id)), { kind: 'setEpisodeCount', count: episodes.length, confirmed: false })
  const refs = (stage: MethodDefinition['stages'][number], episode: number) =>
    runner.estimate(stepOf(runner.read(work.id), { stageId: stage.id, stepId: stage.steps[0]!.id, episode }))
      .materials.flatMap(item => item.position?.stageId === stage.id ? [] : item.position?.episode ?? [])
  seed(beats!, 1)
  expect(refs(script!, 1)).toEqual([1])
  seed(beats!, 2)
  seed(beats!, 3)
  expect(refs(script!, 1)).toEqual([1, 2])
  for (const episode of [1, 2, 4]) seed(script!, episode)
  expect(refs(beats!, 5)).toEqual([2, 4])
})

describe.each(['zh-Hans', 'en'] as const)('%s 默认方法的同阶段回看', language => {
  it.each([[2, true], [2, false], [3, true], [3, false]] as const)(
    '阶段索引 %i 第五集只发送第二至四集已有的采纳版本（第三集已采纳 %s）', async (index, hasThird) => {
      const method = defaultMethod(language)
      const episodes = [1, 2, 3, 4, 5].map(episode => ({ episode, title: String(episode) }))
      const { runner, work, seedCheckpoint, execute, chains } = setup({ method, episodes })
      const target = method.stages[index]!
      const expected: Checkpoint[] = []
      for (const stage of method.stages.slice(0, 2)) {
        const drafts = stage.steps.map(step =>
          seedCheckpoint(work.id, { stageId: stage.id, stepId: step.id, episode: null }, [], '稿件', '雨夜'))
        expected.push(drafts.at(-1)!)
      }
      runner.update(stepOf(runner.read(work.id)), { kind: 'setEpisodeCount', count: episodes.length, confirmed: false })
      const seed = (stage: typeof target, episode: number) =>
        seedCheckpoint(work.id, { stageId: stage.id, stepId: stage.steps.at(-1)!.id, episode }, [], '稿件', '雨夜')
      seed(target, 1)
      expected.push(seed(target, 2))
      if (hasThird) expected.push(seed(target, 3))
      expected.push(seed(target, 4))
      if (index === 3) expected.push(seed(method.stages[2]!, 5))

      const step = stepOf(runner.read(work.id), { stageId: target.id, stepId: target.steps[0]!.id, episode: 5 })
      const run = runner.run(step, runner.estimate(step).id, reqId())
      await vi.waitFor(() => { expect(chains.outcome(run.chainRunId!)?.status).toBe('succeeded') }, { interval: 1 })
      const request = execute.mock.lastCall![0]
      if (request.chain !== 'screenplay') throw new Error(request.chain)
      expect(request.intent.continuity).toEqual(expected.map(({ documentId, version }) => ({ documentId, version })))
    })
})

it('只读取本步选中的设定资料，重启后按写作时的版本提示变化并保留原稿', async () => {
  const { runner, work, chains, documents, makeRunner, execute, ctx } = setup()
  const added = runner.update(stepOf(work), { kind: 'addMaterial', title: '渡口设定', text: '渡口只有一盏蓝灯。' })
  const material = added.supplements![0]!
  const ref = { documentId: material.documentId, version: 1 }
  const extra = runner.update(stepOf(added), { kind: 'addMaterial', title: '备用', text: '不应发送' })
  const selected = runner.update(stepOf(extra), {
    kind: 'selectMaterials', position: work.focus, documentIds: [ref.documentId],
  })
  expect(makeRunner().read(work.id, { ...work.focus, episode: 2 }).supplements?.some(item => item.selected)).toBe(false)
  const step = stepOf(selected)
  const quote = runner.estimate(step)
  expect(quote.materials).toEqual([{ ...work.source, position: null }, { ...ref, position: null }])
  const run = runner.run(step, quote.id, reqId())
  await vi.waitFor(() => { expect(chains.outcome(run.chainRunId!)).toMatchObject({ status: 'succeeded' }) })
  expect(execute.mock.calls[0]?.[0].intent).toMatchObject({ source: work.source, continuity: [ref] })
  expect(documents.read(ref.documentId, { version: ref.version }).content).toBe('渡口只有一盏蓝灯。')
  runner.reconcile(run.id)
  runner.decide(step, run.id, 'adopt')
  const reopened = makeRunner()
  const saved = reopened.read(work.id, work.focus)
  expect(saved.changes).toEqual([])
  const draft = saved.checkpoints[0]!
  expect(documents.read(draft.documentId).basisRefs).toContainEqual(ref)
  const replace = { kind: 'replaceMaterial', target: ref, text: '渡口已拆除。' } as const
  const changed = vi.fn()
  ctx.on('hua/playbooks/changed', changed)
  reopened.update(stepOf(saved), replace, 'agent')
  expect(changed).toHaveBeenCalledExactlyOnceWith({ scope: work.scope, methodId: work.methodId, scriptId: work.id })
  const stale = reopened.read(work.id, work.focus)
  expect(stale.revision).toBe(saved.revision)
  expect(stale.changes).toEqual([{ ...ref, position: null, currentVersion: 2 }])
  expect(stale.checkpoints).toEqual(saved.checkpoints)
  expect(documents.read(draft.documentId).version).toBe(1)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(() => reopened.update(stepOf(stale), replace)).toThrow(plyError('HUA_PLY_STALE_INPUT'))
  expect(changed).toHaveBeenCalledTimes(1)
  const removed = reopened.update(stepOf(stale), { kind: 'removeMaterial', documentId: ref.documentId })
  expect(removed.changes).toMatchObject([{ removedMaterial: true }])
  expect(reopened.estimate(stepOf(removed)).materials).toEqual([{ ...work.source, position: null }])
})

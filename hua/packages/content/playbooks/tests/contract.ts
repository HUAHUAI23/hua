/** PLY fake 和持久 provider 共用的单步工作台契约。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest,
} from '@hua/chains'
import { createFakeDocuments, type DocumentScope } from '@hua/documents'
import { newCanvasId, uuidv7, type ProjectId } from '@hua/ids'
import {
  PlaybookError, type FakePlaybooksOptions, type MethodDefinition, type PlaybookChanged, type PlaybookCheckpointEvent,
  type PlaybookRunEvent, type Playbooks, type RequestId, type ScriptView, type StageId, type Step, type StepId,
} from '@hua/playbooks'
import { expect, it, vi } from 'vitest'

const scope = { kind: 'canvas', id: newCanvasId() } as const
const other = { kind: 'project', id: brandString<ProjectId>(scope.id) } as const
const stageId = brandString<StageId>('drafts')
const stepId = brandString<StepId>('write')
const definition: MethodDefinition = {
  name: '逐集写作', formatVersion: 1, language: 'zh-Hans', delivery: { stageId, stepId },
  stages: [{
    id: stageId, title: '初稿', episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
    steps: [{
      id: stepId, title: '剧本', instruction: '按原文写一集', scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }],
    }],
  }],
}
const episodes = [{ episode: 1, title: '相遇' }, { episode: 2, title: '重逢' }]
const person = { author: 'person' } as const
const cost = { currency: 'CNY', amount: 2, metrics: { calls: 1 } }
const requestId = () => brandString<RequestId>(uuidv7())
const error = (code: PlaybookError['code']) => expect.objectContaining({ name: 'PlaybookError', code })
const edit = (view: ScriptView): Step => ({ scriptId: view.id, expectedRevision: view.revision, ...view.focus })

function unused(): never {
  throw new Error('剧本链不得调用其他写入目标')
}

/**
 * @param create - 用指定的 DOC、CHN 入口、权限和事件监听器创建空工作台。
 */
export function playbooksContract(create: (options: FakePlaybooksOptions) => Playbooks): void {
  function setup() {
    const policy = { allowed: true, approved: true, priced: true, chainApproved: true }
    const canAccess = (s: DocumentScope) => policy.allowed || s.kind !== scope.kind
    const onCommit = vi.fn<() => void>()
    const documents = createFakeDocuments({ emit: onCommit })
    const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
      if (request.chain !== 'screenplay') return unused()
      const { source, continuity = [] } = request.intent
      const basisRefs = [...(source ? [source] : []), ...continuity]
      return { status: 'succeeded', usage: cost, diagnostics: [], candidate: { chain: 'screenplay', content: '海上日出。', basisRefs } }
    })
    const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
      key, execute, protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
    })))
    const { chains, playbooks: privileged } = createFakeChains({
      registry, canAccess, quote: () => policy.priced ? cost : undefined, approved: () => policy.chainApproved,
      targets: { documents, storyAssets: { upsert: unused }, styleProfiles: { save: unused }, insertPlan: unused },
    })
    const onChanged = vi.fn<(event: PlaybookChanged) => void>()
    const onCheckpoint = vi.fn<(event: PlaybookCheckpointEvent) => void>()
    const onRun = vi.fn<(event: PlaybookRunEvent) => void>()
    const find = vi.spyOn(chains, 'findByKey')
    const run = vi.fn(privileged.run)
    const apply = vi.fn(privileged.apply)
    const service = create({
      documents, chains, playbookChains: { run, apply }, canAccess, approved: () => policy.approved, origin: () => person,
      onChanged, onRun, onCheckpoint,
    })
    const method = service.publish(scope, definition)
    const sourceDoc = documents.create(scope, { kind: 'text', title: '原文', content: '海上。', ...person })
    const source = { documentId: sourceDoc.id, version: 1 }
    const input = { methodId: method.id, title: '潮汐', source, episodes }
    const work = service.create(scope, input)
    const step = edit(work)

    function start(position = step) {
      return service.run(position, service.estimate(position).id, requestId())
    }
    async function ready(position = step) {
      const started = start(position)
      await vi.waitFor(() => { expect(service.reconcile(started.id).state).toBe('awaiting_checkpoint') })
      return started
    }
    return {
      service, method, input, work, step, documents, source, chains, policy, start, ready, execute, run, apply, find,
      onChanged, onRun, onCheckpoint, onCommit,
    }
  }

  it('隔离同 ID 的项目与画布，撤销权限后已有作品和运行不可见', () => {
    const { service, documents, method, input, work, policy, start, step } = setup()
    const alt = service.publish(other, definition)
    expect(service.methods(other).items.map(m => m.id)).toEqual([alt.id])
    expect(service.list(other).items).toEqual([])
    expect(() => service.create(other, input)).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(() => service.create(other, { ...input, methodId: alt.id })).toThrow(error('HUA_PLY_NOT_FOUND'))
    const foreign = documents.create(other, { title: '其他稿', content: '', kind: 'text', ...person })
    expect(() => service.create(scope, { ...input, source: { documentId: foreign.id, version: 1 } }))
      .toThrow(error('HUA_PLY_NOT_FOUND'))
    const id = start().id
    const another = service.create(scope, input)
    expect(() => service.decide(edit(another), id, 'reject')).toThrow(error('HUA_PLY_NOT_FOUND'))
    policy.allowed = false
    for (const call of [
      () => service.methods(scope), () => service.method(method.id), () => service.read(work.id),
      () => service.list(scope), () => service.cancel(id), () => service.reconcile(id),
      () => service.decide(step, id, 'adopt'), () => service.handoff(work.id, 1),
    ]) expect(call).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(service.method(alt.id)).toEqual(alt)
  })

  it('发布产生新快照，作品固定引用原方法，分页不丢失同一时间的记录', () => {
    const { service, input, method, work } = setup()
    const next = service.publish(scope, { ...definition, name: '修订方法' })
    expect(next.id).not.toBe(method.id)
    expect(service.read(work.id).method).toEqual(method)
    const first = service.methods(scope, { limit: 1 })
    const second = service.methods(scope, first.next)
    expect(new Set([...first.items, ...second.items].map(m => m.id))).toEqual(new Set([method.id, next.id]))
    expect(second.next).toBeUndefined()
    const publishEmpty = () => service.publish(scope, { ...definition, stages: [] })
    expect(publishEmpty).toThrow(HarnessError)
    expect(publishEmpty).toThrow(error('HUA_PLY_INVALID_METHOD'))
    expect(() => service.create(scope, { ...input, episodes: [] })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    expect(() => service.read(work.id, { ...work.focus, episode: null })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    expect(() => service.estimate({ ...edit(work), episode: 2 })).toThrow(error('HUA_PLY_MISSING_INPUT'))
  })

  it('缺价、未批、链侧拒批和原文变版都不启动执行器', () => {
    const { service, step, policy, documents, source, execute, run } = setup()
    policy.priced = false
    expect(() => service.estimate(step)).toThrow(expect.objectContaining({
      code: 'HUA_PLY_APPROVAL_REQUIRED', details: { causeCode: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' },
    }))
    policy.priced = true
    const quote = service.estimate(step)
    expect(service.estimate(step)).toEqual(quote)
    expect(quote).toMatchObject({ ceiling: cost, materials: [{ ...source, position: null }] })
    policy.approved = false
    expect(() => service.run(step, quote.id, requestId())).toThrow(error('HUA_PLY_APPROVAL_REQUIRED'))
    expect(run).not.toHaveBeenCalled()
    policy.approved = true
    policy.chainApproved = false
    expect(() => service.run(step, quote.id, requestId())).toThrow(error('HUA_PLY_APPROVAL_REQUIRED'))
    policy.chainApproved = true
    documents.save(source.documentId, '新版原文', { ...person, expectedVersion: 1 })
    expect(() => service.run(step, quote.id, requestId())).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(execute).not.toHaveBeenCalled()
  })

  it('同请求并发重入只派发一次，异参冲突，已有活动运行阻止新请求', () => {
    const { service, step, execute, run } = setup()
    const id = requestId()
    const quote = service.estimate(step)
    const submit = () => service.run(step, quote.id, id)
    const reenter = vi.fn(submit)
    const dispatch = run.getMockImplementation()
    if (!dispatch) throw new Error('未绑定 CHN')
    run.mockImplementationOnce((...args) => {
      reenter()
      return dispatch(...args)
    })
    const started = submit()
    expect(reenter).toHaveReturnedWith(expect.objectContaining({ id: started.id }))
    expect(submit().id).toBe(started.id)
    expect(() => service.run({ ...step, episode: 2 }, quote.id, id)).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(() => service.run(step, quote.id, requestId())).toThrow(error('HUA_PLY_BUSY'))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(service.cancel(started.id).state).toBe('cancelled')
    expect(service.cancel(started.id).state).toBe('cancelled')
  })

  it('只有 PLY 可应用，旧修订不能采纳，重复决定只产生一份稿件和一次检查点事件', async () => {
    const { service, step, ready, work, documents, chains, apply, onRun, onChanged, onCheckpoint, source } = setup()
    const run = await ready()
    const { chainRunId } = run
    if (!chainRunId) throw new Error('缺少链 ID')
    expect(() => chains.apply(chainRunId, { kind: 'all' }, person)).toThrow(expect.objectContaining({ code: 'HUA_CHAIN_FORBIDDEN' }))
    expect(() => service.decide({ ...step, expectedRevision: 0 }, run.id, 'adopt')).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
    expect(apply).not.toHaveBeenCalled()
    const adopted = service.decide(step, run.id, 'adopt')
    expect(adopted).toMatchObject({ revision: 2, progress: { completed: 1, total: 2 }, activeRun: null })
    expect(service.decide(step, run.id, 'adopt')).toEqual(adopted)
    expect(() => service.decide(step, run.id, 'reject')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(service.run(step, run.quoteId, run.requestId).state).toBe('adopted')
    expect(() => service.estimate(step)).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
    expect(service.reconcile(run.id).state).toBe('adopted')
    const ref = service.handoff(work.id, 1)
    expect(documents.read(ref.documentId).basisRefs).toEqual([source])
    expect(documents.list(scope, { kind: 'script' })).toHaveLength(1)
    expect(apply).toHaveBeenCalledExactlyOnceWith(run.id, run.chainRunId, person)
    expect(onCheckpoint).toHaveBeenCalledExactlyOnceWith({ ...ref, position: work.focus, seq: 1, revision: 2, scriptId: work.id })
    expect(onChanged).toHaveBeenLastCalledWith({ scope, methodId: work.methodId, scriptId: work.id, position: work.focus, revision: 2 })
    expect(onRun.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'running', 'awaiting_checkpoint', 'applying', 'adopted'])
    expect(JSON.stringify(onRun.mock.calls)).not.toContain('海上日出')
  })

  it('拒绝不推进，重写被拒后仍能交接原稿', async () => {
    const { service, step, ready, documents, work, onCheckpoint } = setup()
    const first = await ready()
    const rejected = service.decide(step, first.id, 'reject')
    expect(service.decide(step, first.id, 'reject')).toEqual(rejected)
    expect(() => service.decide(step, first.id, 'adopt')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(rejected.progress.completed).toBe(0)
    expect(documents.list(scope, { kind: 'script' })).toEqual([])
    expect(() => service.handoff(work.id, 1)).toThrow(error('HUA_PLY_MISSING_INPUT'))
    const adopted = service.decide(step, (await ready()).id, 'adopt')
    const original = service.handoff(work.id, 1)
    const rewrite = await ready(edit(adopted))
    service.decide(edit(adopted), rewrite.id, 'reject')
    expect(service.handoff(work.id, 1)).toEqual(original)
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
  })
}

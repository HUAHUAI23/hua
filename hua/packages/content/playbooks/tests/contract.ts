/** PLY fake 和持久 provider 共用的单步工作台契约。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  chainDefinitions, ChainError, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest,
} from '@hua/chains'
import { createFakeDocuments, DocumentError, type DocumentScope } from '@hua/documents'
import { findSection } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newNodeId, uuidv7, type ProjectId } from '@hua/ids'
import {
  defaultMethod, PlaybookError, type FakePlaybooksOptions, type MethodDefinition, type PlaybookChanged, type PlaybookCheckpointEvent,
  type PlaybookRunEvent, type Playbooks, type RequestId, type RunId, type ScriptView, type StageId, type Step, type StepId,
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
const person = { author: 'person' } as const
const cost = { currency: 'CNY', amount: 2, metrics: { calls: 1 } }
const requestId = () => brandString<RequestId>(uuidv7())
const error = (code: PlaybookError['code']): unknown => expect.objectContaining({ name: 'PlaybookError', code })
const edit = (view: ScriptView): Step => ({ scriptId: view.id, expectedRevision: view.revision, ...view.focus })

function unused(): never {
  throw new Error('剧本链不得调用其他写入目标')
}

/**
 * @param create - 用指定的 DOC、CHN 入口、权限和事件监听器创建空工作台，持久服务提供重启入口。
 */
export function playbooksContract(create: (options: FakePlaybooksOptions) => { service: Playbooks; restart?: () => Promise<Playbooks> }): void {
  function setup(options: Pick<FakePlaybooksOptions, 'checkAutoWriteBudget'> = {}) {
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
      targets: {
        documents, storyAssets: { get: unused, manifest: unused, upsert: unused },
        styleProfiles: { read: unused, save: unused }, insertPlan: unused,
        generation: { spec: unused }, resolveBinding: unused,
      },
    })
    const onChanged = vi.fn<(event: PlaybookChanged) => void>()
    const onCheckpoint = vi.fn<(event: PlaybookCheckpointEvent) => void>()
    const onRun = vi.fn<(event: PlaybookRunEvent) => void>()
    const find = vi.spyOn(chains, 'findByKey')
    const run = vi.fn(privileged.run.bind(privileged))
    const apply = vi.fn(privileged.apply.bind(privileged))
    const { service, restart } = create({
      ...options,
      documents, chains, playbookChains: { run, apply }, canAccess, approved: () => policy.approved, origin: () => person,
      onChanged, onRun, onCheckpoint,
    })
    const method = service.publish(scope, definition)
    const sourceDoc = documents.create(scope, { kind: 'text', title: '原文', content: '海上。', ...person })
    const source = { documentId: sourceDoc.id, version: 1 }
    const input = { methodId: method.id, title: '潮汐', source }
    const work = service.update(edit(service.create(scope, input)), { kind: 'setEpisodeCount', count: 2, confirmed: false })
    const step = edit(work)

    function start(position = step) {
      return service.run(position, service.estimate(position).id, requestId())
    }
    function loseDispatchResponse() {
      run.mockImplementationOnce((...args) => {
        privileged.run(...args)
        throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
      })
      return start()
    }
    async function ready(position = step) {
      const started = start(position)
      await vi.waitFor(() => { expect(service.reconcile(started.id).state).toBe('awaiting_checkpoint') })
      return started
    }
    return {
      service, restart, method, input, work, step, documents, source, chains, policy, start, ready, execute, run, apply, find,
      onChanged, onRun, onCheckpoint, onCommit, loseDispatchResponse,
    }
  }

  it('按本步声明冻结可用模块与本轮要求，独立成稿并将末步直接作为阶段成果', async () => {
    const { service, input, execute, start, apply, documents, source } = setup()
    const first = brandString<StepId>('plan')
    const module = { name: '节奏', key: 'fixed', version: 2, isEnabled: true, body: '动静结合', activateWhen: [] }
    const method = service.publish(scope, {
      ...definition, formatVersion: 2,
      modules: [
        module, { ...module, key: 'maybe', activateWhen: ['有人物'], body: '人物指导' },
        { ...module, key: 'off', isEnabled: false, body: '禁用指导' },
        { ...module, key: 'unused', body: '未选指导' },
      ],
      stages: [{
        id: stageId, title: '正文', instruction: '精简', openingMessage: '开场白', deliverable: '成稿',
        steps: [
          {
            id: first, title: '方案', scope: 'series', instruction: '列提纲', context: [{ kind: 'source' }],
            modules: ['fixed', 'off'], mayActivate: ['maybe'], checkpoint: 'auto_if_ready',
          },
          { id: stepId, title: '整合', scope: 'series', instruction: '独立写作', context: [], checkpoint: 'required' },
        ],
      }],
    })
    const work = service.create(scope, { ...input, methodId: method.id })
    expect(work.creativeNotes).toBeUndefined()
    const updated = service.update(edit(work), { kind: 'setCreativeNotes', text: '  不用旁白  ' })
    const step = { ...edit(updated), authorRequest: '本轮限制' }
    const quote = service.estimate(step)
    expect(quote.checkpoint).toBe('auto_if_ready')
    expect(quote.id).not.toBe(service.estimate(edit(updated)).id)
    const run = start(step)
    await vi.waitFor(() => { expect(service.reconcile(run.id).state).toBe('adopted') })
    expect(service.reconcile(run.id).state).toBe('adopted')
    expect(apply).toHaveBeenCalledExactlyOnceWith(run.id, run.chainRunId, person)
    expect(execute).toHaveBeenCalledTimes(1)
    const initial = execute.mock.calls[0]![0].intent
    expect(initial).toMatchObject({
      source, creativeNotes: '不用旁白', authorRequest: '本轮限制', instruction: '列提纲',
      step: {
        isLast: false, work: { title: '潮汐' }, references: [],
        stageInstruction: '精简', result: '方案', modules: [{ key: 'fixed', version: 2, body: '动静结合' }],
        mayActivate: [{ key: 'maybe', activateWhen: ['有人物'] }],
      },
    })
    expect(JSON.stringify(initial)).not.toMatch(/开场白|禁用指导|未选指导|独立写作/)
    const next = service.read(work.id)
    expect(next.focus.stepId).toBe(stepId)
    const final = start(edit(next))
    await vi.waitFor(() => { expect(service.reconcile(final.id).state).toBe('awaiting_checkpoint') })
    expect(execute.mock.calls[1]![0].intent).toEqual({
      creativeNotes: '不用旁白', instruction: '独立写作', target: { kind: 'create', title: '潮汐 成稿' },
      step: {
        title: '整合', stageInstruction: '精简', result: '成稿', episode: null, modules: [], mayActivate: [],
        isLast: true, work: { title: '潮汐' }, references: [],
      },
    })
    const adopted = service.decide(edit(next), final.id, 'adopt')
    const ref = service.handoff(work.id, null)
    const file = service.exportWork(work.id, { format: 'txt', range: 'all' })
    expect(file.warnings).toEqual([])
    expect(file.content).toBe(['潮汐', method.stages[0]!.title, documents.read(ref.documentId).content].join('\n\n') + '\n')
    expect(ref.documentId).toBe(adopted.checkpoints[0]?.documentId)
    expect(documents.list(scope, { kind: 'script' })).toHaveLength(2)
    expect(documents.read(ref.documentId).basisRefs).toEqual([])
  })

  it('再次写作时发送当前稿、作者改动与以往要求，参考注明阶段和集号', async () => {
    const { service, documents, execute, start, input } = setup()
    const outline = brandString<StepId>('outline')
    const plan = brandString<StageId>('plan')
    const method = service.publish(scope, {
      ...definition, formatVersion: 2,
      stages: [{
        id: plan, title: '大纲', deliverable: '全剧大纲',
        steps: [{ id: outline, title: '列大纲', scope: 'series', instruction: '列大纲', context: [{ kind: 'source' }] }],
      }, {
        ...definition.stages[0]!, steps: [{
          ...definition.stages[0]!.steps[0]!,
          context: [{ kind: 'step', stageId: plan, stepId: outline }, { kind: 'continuity', count: 1 }],
        }],
      }],
    })
    const work = service.create(scope, { ...input, methodId: method.id })
    const step = (episode: number) => ({ ...edit(service.read(work.id)), stageId, stepId, episode })
    async function write(at: Step, authorRequest?: string) {
      const run = start({ ...at, ...(authorRequest !== undefined && { authorRequest }) })
      await vi.waitFor(() => { expect(service.reconcile(run.id).state).toBe('awaiting_checkpoint') })
      const intent = execute.mock.calls.at(-1)![0].intent
      return { intent, adopt: () => service.decide(at, run.id, 'adopt'), reject: () => service.decide(at, run.id, 'reject') }
    }
    const planned = await write(edit(work))
    expect(planned.intent).not.toHaveProperty('step.current')
    expect(planned.intent).toHaveProperty('step.work', { title: '潮汐' })
    const ready = planned.adopt()
    expect(ready).toMatchObject({ suggestedEpisodeCount: 2, episodes: [], episodeCount: null })
    service.update(edit(ready), { kind: 'setEpisodeCount', count: 2, confirmed: false })
    const [first] = (await write(step(1), '开头更安静')).adopt().checkpoints
    const text = ['海上日出。', '', '她没有回头。', '船已经走远。'].join('\n')
    documents.save(first!.documentId, text, { ...person, expectedVersion: 1 })
    service.amend(step(1), { documentId: first!.documentId, version: 2 })

    const rejected = await write(step(1), '结尾更紧张')
    expect(rejected.intent).toMatchObject({
      authorRequest: '结尾更紧张', target: { kind: 'save', expectedVersion: 2 },
      step: {
        isLast: true, work: { title: '潮汐', episodeCount: 2 },
        references: [{ title: '全剧大纲', stageNumber: 1, stage: '大纲' }],
        current: { text, authorEdits: ['她没有回头。\n船已经走远。'], previousRequests: ['开头更安静'] },
      },
    })
    expect(rejected.intent).not.toHaveProperty('draft')
    rejected.reject()

    // 已放弃的候选没有改变当前稿，它的要求不算已体现的以往要求，重试同一要求也不重复列出。
    const retried = await write(step(1), '开头更安静')
    expect(retried.intent).toMatchObject({ step: { current: { previousRequests: [] } } })
    retried.adopt()
    const second = await write(step(2))
    expect(second.intent).toMatchObject({ step: { references: [
      { title: '全剧大纲', stageNumber: 1 }, { title: '剧本', stageNumber: 2, stage: '初稿', episode: 1 },
    ] } })
    expect(second.intent).not.toHaveProperty('step.current')
  })

  it('隔离同 ID 的项目与画布，撤销权限后已有作品和运行不可见', () => {
    const { service, documents, method, input, work, policy, start, step } = setup()
    const alt = service.publish(other, definition)
    expect(service.listMethods(other).items.map(m => m.id)).toEqual([alt.id])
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
      () => service.listMethods(scope), () => service.method(method.id), () => service.read(work.id),
      () => service.list(scope), () => service.cancel(id), () => service.reconcile(id),
      () => service.decide(step, id, 'adopt'), () => service.handoff(work.id, 1),
    ]) expect(call).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(service.method(alt.id)).toEqual(alt)
  })

  it('跨页设置默认，换名与删除不改变已建作品，失败不移除原方法', () => {
    const { service, method, work, input, start } = setup()
    const copy = service.copyMethod(scope, method.id, '  副本 ')
    expect(copy.name).toBe('副本')
    expect(copy.id).not.toBe(method.id)
    expect(service.listMethods(scope, { limit: 1 }).defaultMethod?.id).toBe(method.id)
    for (const invalid of [
      () => { service.deleteMethod(other, method.id) }, () => service.copyMethod(other, method.id, '副本'),
      () => { service.setDefaultMethod(other, method.id) }, () => service.renameMethod(other, method.id, '跨域'),
    ]) expect(invalid).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(() => service.renameMethod(scope, method.id, ' ')).toThrow(error('HUA_PLY_INVALID_METHOD'))
    expect(service.method(method.id)).toEqual(method)
    const next = service.renameMethod(scope, method.id, '改名')
    expect(service.listMethods(scope).defaultMethod?.id).toBe(next.id)
    expect(() => service.create(scope, input)).toThrow(error('HUA_PLY_NOT_FOUND'))
    service.setDefaultMethod(scope, copy.id)
    expect(service.listMethods(scope).defaultMethod?.id).toBe(copy.id)
    service.setDefaultMethod(scope, null)
    expect(service.listMethods(scope).defaultMethod).toBeUndefined()
    service.deleteMethod(scope, next.id)
    expect(service.listMethods(scope).items.map(item => item.id)).toEqual([copy.id])
    expect(() => service.method(next.id)).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(service.read(work.id).method.name).toBe(method.name)
    expect(service.list(scope).items[0]?.id).toBe(work.id)
    expect(start().id).toBeTruthy()
  })

  it('内置原文可用于新作但不出现在个人目录，保存我的版本与设为默认同时生效', () => {
    const { service, method, input } = setup()
    const original = defaultMethod('zh-Hans')
    const builtin = service.publish(scope, { ...original, purpose: 'builtin' })
    expect(service.publish(scope, { ...original, purpose: 'builtin' }).id).toBe(builtin.id)
    expect(service.publish(scope, { ...original, description: '另一种写法', purpose: 'builtin' }).id).not.toBe(builtin.id)
    expect(builtin.stages).toEqual(original.stages)
    expect(builtin.modules).toEqual(original.modules)
    const view = service.create(scope, { ...input, methodId: builtin.id })
    expect(service.read(view.id).method).toEqual(builtin)
    expect(service.listMethods(scope).items.map(item => item.id)).toEqual([method.id])
    expect(() => service.renameMethod(scope, builtin.id, '其他')).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(() => { service.deleteMethod(scope, builtin.id) }).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(() => service.publish(scope, { ...definition, purpose: 'activate', name: '' })).toThrow(error('HUA_PLY_INVALID_METHOD'))
    expect(service.listMethods(scope).defaultMethod?.id).toBe(method.id)
    const personal = service.publish(scope, { ...definition, purpose: 'activate', name: '我的版本' })
    expect(service.listMethods(scope).defaultMethod?.id).toBe(personal.id)
    expect(service.method(builtin.id)).toEqual(builtin)
  })

  it.each([['大纲', 4], ['人物介绍', 6]] as const)('采用%s后可分集，只有大纲明示的总数优先于原文', async (title, count) => {
    const { service, documents, ready } = setup()
    const plan = brandString<StageId>('plan')
    const outline = brandString<StepId>('outline')
    const method = service.publish(scope, { ...definition, stages: [{
      id: plan, title, steps: [{ id: outline, title, scope: 'series', instruction: title, context: [{ kind: 'source' }] }],
    }, ...definition.stages] })
    const sourceDoc = documents.create(scope, { kind: 'text', title: '故事', content: '全剧共六集', ...person })
    const work = service.create(scope, { methodId: method.id, title: '海上', source: { documentId: sourceDoc.id, version: 1 } })
    const change = { kind: 'setEpisodeCount', count: 3, confirmed: false } as const
    expect(work).toMatchObject({ episodeCount: null, episodes: [], episodeKeys: [] })
    expect(work.suggestedEpisodeCount).toBeUndefined()
    expect(() => service.update(edit(work), change)).toThrow(error('HUA_PLY_INVALID_POSITION'))
    expect(() => service.update(edit(work), { kind: 'addEpisode', title: '第一集' })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    expect(() => service.read(work.id, { ...definition.delivery, episode: 1 })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    const position = edit(work)
    const run = await ready(position)
    expect(() => service.update(position, change)).toThrow(error('HUA_PLY_BUSY'))
    const adopted = service.decide(position, run.id, 'adopt')
    expect(adopted.suggestedEpisodeCount).toBe(6)
    const { documentId } = adopted.checkpoints[0]!
    documents.save(documentId, '全剧共四集，第 2 集发生转折。', { ...person, expectedVersion: 1 })
    expect(() => service.update(edit(adopted), change)).toThrow(error('HUA_PLY_INVALID_POSITION'))
    const amended = service.amend(edit(adopted), { documentId, version: 2 })
    expect(amended.suggestedEpisodeCount).toBe(count)
    const confirmed = service.update(edit(amended), change)
    expect(confirmed).toMatchObject({ episodeCount: 3, episodeKeys: [1, 2, 3], focus: { ...definition.delivery, episode: 1 } })
    expect(service.read(work.id, work.focus).checkpoints).toEqual(amended.checkpoints)
    expect(() => service.update(edit(amended), change)).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
  })

  it('减集需要确认，保留前面的稿件，重新扩集不复用已删除的集键', async () => {
    const { service, step, ready, work } = setup()
    const resize = (view: ScriptView, count: number, confirmed = false) =>
      service.update(edit(view), { kind: 'setEpisodeCount', count, confirmed })
    for (const n of [0, -1, 1.5, 101, NaN]) expect(() => resize(work, n)).toThrow(error('HUA_PLY_INVALID_POSITION'))
    const first = service.decide(step, (await ready()).id, 'adopt')
    const next = { ...edit(first), episode: 2 }
    const second = service.decide(next, (await ready(next)).id, 'adopt')
    const larger = resize(second, 4)
    const original = service.handoff(work.id, 1)
    expect(() => resize(larger, 1)).toThrow(error('HUA_PLY_APPROVAL_REQUIRED'))
    expect(service.read(work.id).episodeCount).toBe(4)
    const smaller = resize(larger, 1, true)
    expect(service.handoff(work.id, 1)).toEqual(original)
    expect(resize(smaller, 2).episodeKeys).toEqual([1, 5])
    expect(service.read(work.id, next).checkpoints).toEqual([])
  })

  it('发布产生新快照，作品固定引用原方法，分页不丢失同一时间的记录', () => {
    const { service, input, method, work } = setup()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(method.updatedAt)
    let next
    try {
      next = service.publish(scope, { ...definition, name: '修订方法' })
    } finally {
      clock.mockRestore()
    }
    expect(next.updatedAt).toBe(method.updatedAt)
    expect(next.id).not.toBe(method.id)
    expect(service.read(work.id).method).toEqual(method)
    const first = service.listMethods(scope, { limit: 1 })
    const second = service.listMethods(scope, first.next)
    expect([...first.items, ...second.items].map(m => m.id)).toEqual([method.id, next.id].sort().reverse())
    expect(second.next).toBeUndefined()
    const publishEmpty = () => service.publish(scope, { ...definition, stages: [] })
    expect(publishEmpty).toThrow(HarnessError)
    expect(publishEmpty).toThrow(error('HUA_PLY_INVALID_METHOD'))
    const empty = service.create(scope, input)
    expect(empty).toMatchObject({ episodes: [], episodeKeys: [], suggestedEpisodeCount: 2, actions: [] })
    expect(() => service.estimate(edit(empty))).toThrow(error('HUA_PLY_INVALID_POSITION'))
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

  it.each(['', '   '])('拒绝空运行 ID %j，不按从头写作报价或派发', id => {
    const { service, step, execute } = setup()
    const quote = service.estimate(step)
    const runId = brandString<RunId>(id)
    for (const invalid of [{ ...step, retryFrom: runId }, { ...step, continueFrom: runId }, { ...step, candidate: { runId } }]) {
      expect(() => service.estimate(invalid)).toThrow(error('HUA_PLY_MISSING_INPUT'))
      expect(() => service.run(invalid, quote.id, requestId())).toThrow(error('HUA_PLY_MISSING_INPUT'))
    }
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
    expect(adopted).toMatchObject({ revision: 3, progress: { completed: 1, total: 2 }, activeRun: null })
    expect(service.decide(step, run.id, 'adopt')).toEqual(adopted)
    expect(() => service.decide(step, run.id, 'reject')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(service.run(step, run.quoteId, run.requestId).state).toBe('adopted')
    expect(() => service.estimate(step)).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
    expect(service.reconcile(run.id).state).toBe('adopted')
    const ref = service.handoff(work.id, 1)
    expect(documents.read(ref.documentId).basisRefs).toEqual([source])
    expect(documents.list(scope, { kind: 'script' })).toHaveLength(1)
    expect(apply).toHaveBeenCalledExactlyOnceWith(run.id, run.chainRunId, person)
    expect(onCheckpoint).toHaveBeenCalledExactlyOnceWith({ ...ref, position: work.focus, seq: 1, revision: 3, scriptId: work.id })
    expect(onChanged).toHaveBeenLastCalledWith({ scope, methodId: work.methodId, scriptId: work.id, position: work.focus, revision: 3 })
    expect(onRun.mock.calls.map(([event]) => event.state)).toEqual(['queued', 'running', 'awaiting_checkpoint', 'applying', 'adopted'])
    expect(JSON.stringify(onRun.mock.calls)).not.toContain('海上日出')
  })

  it('修改作品及分集后检查版本，删除作品保留原文', () => {
    const { service, work, documents, source, step } = setup()
    const renamed = service.update(step, { kind: 'rename', title: '海潮' })
    expect(() => { service.remove(step) }).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
    const archived = service.update(edit(renamed), { kind: 'archive' })
    expect(service.list(scope).items).toMatchObject([{ archived: true, title: '海潮', episodeCount: 2, excerpt: '海上。' }])
    const active = service.update(edit(archived), { kind: 'unarchive' })
    expect(active.archived).toBe(false)
    const added = service.update(edit(active), { kind: 'addEpisode', title: '三' })
    const titled = service.update(edit(added), { kind: 'renameEpisode', episode: 3, title: '潮落' })
    const removed = service.update(edit(titled), { kind: 'deleteEpisode', episode: 2, confirmed: false })
    expect(removed.episodes).toEqual([work.episodes[0], { episode: 2, title: '潮落' }])
    service.remove(edit(removed))
    expect(service.list(scope).items).toEqual([])
    expect(() => service.read(work.id)).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(documents.read(source.documentId).content).toBe('海上。')
  })

  it('运行中拒绝删除，删集须确认，后集稿件跟随集目录且不复用旧位置', async () => {
    const { service, step, ready, work } = setup()
    const pending = await ready()
    expect(() => { service.remove(step) }).toThrow(error('HUA_PLY_BUSY'))
    const one = service.decide(step, pending.id, 'adopt')
    const next = { ...edit(one), episode: 2 }
    const two = service.decide(next, (await ready(next)).id, 'adopt')
    const second = service.handoff(work.id, 2)
    expect(() => service.update(edit(two), { kind: 'deleteEpisode', episode: 1, confirmed: false }))
      .toThrow(error('HUA_PLY_APPROVAL_REQUIRED'))
    const single = service.update(edit(two), { kind: 'deleteEpisode', episode: 1, confirmed: true })
    expect(single.episodes).toEqual([{ episode: 1, title: '第 2 集' }])
    expect(single.checkpoints.at(-1)).toMatchObject(second)
    expect(single.changes).toMatchObject([{ position: null, deletedEpisode: true, currentVersion: null }])
    expect(single.checkpoints.at(-1)?.inputs.at(-1)).toMatchObject({ position: null, deletedEpisode: true })
    expect(single.actions).toEqual(['estimate'])
    expect(() => service.handoff(work.id, 1)).toThrow(error('HUA_PLY_STALE_INPUT'))
    const rewrite = edit(single)
    const candidate = await ready(rewrite)
    const adopted = service.decide(rewrite, candidate.id, 'adopt')
    expect(service.handoff(work.id, 1)).toEqual({ ...second, version: second.version + 1 })
    expect(adopted.changes).toEqual([])
    service.update(edit(adopted), { kind: 'addEpisode', title: '新集' })
    expect(service.read(work.id, next).checkpoints).toEqual([])
  })

  it('删除首集并新增分集后，原第二集仍定位到自己的画布分区', () => {
    const { service, work } = setup()
    const nodes = work.episodeKeys.map((episode): CanvasNode => ({
      id: newNodeId(), createdBy: 'plan', frame: { position: { x: 0, y: 0 } },
      data: { nodeType: 'node_group', title: String(episode), config: {
        section: { kind: 'episode_assets', episodeId: { scriptId: work.id, episode } },
      } },
    }))
    const single = service.update(edit(work), { kind: 'deleteEpisode', episode: 1, confirmed: false })
    service.update(edit(single), { kind: 'addEpisode', title: '新集' })
    const view = service.read(work.id)
    const section = (number: number) => findSection(nodes, {
      kind: 'episode_assets', episodeId: { scriptId: work.id, episode: view.episodeKeys[number - 1]! },
    })
    expect(nodes).toHaveLength(2)
    expect(section(1)).toEqual([nodes[1]])
    expect(section(2)).toEqual([])
  })

  it('拒绝不推进，重写被拒后仍能交接原稿', async () => {
    const { service, step, ready, documents, work, onCheckpoint } = setup()
    const first = await ready()
    const next = { ...work.focus, episode: 2 }
    const pending = service.read(work.id, next)
    expect(pending.waiting).toEqual([work.focus])
    expect(service.read(work.id, work.focus).following).toEqual({ position: next, missing: null, writable: true })
    expect(pending.progress.completed).toBe(0)
    expect(pending.stages).toEqual([{
      stageId, completed: 0, total: 2, batch: { index: 1, from: 1, to: 2 }, locked: false, redo: false, resume: work.focus,
      steps: [{ position: next, state: 'waiting' }],
      episodes: ['ready', 'waiting'],
    }])
    const rejected = service.decide(step, first.id, 'reject')
    expect(service.decide(step, first.id, 'reject')).toEqual(rejected)
    expect(() => service.decide(step, first.id, 'adopt')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(rejected.progress.completed).toBe(0)
    expect(documents.list(scope, { kind: 'script' })).toEqual([])
    expect(() => service.handoff(work.id, 1)).toThrow(error('HUA_PLY_MISSING_INPUT'))
    const adopted = service.decide(step, (await ready()).id, 'adopt')
    const original = service.handoff(work.id, 1)
    const rewrite = await ready(edit(adopted))
    expect(service.handoff(work.id, 1)).toEqual(original)
    expect(service.read(work.id, next).waiting).toEqual([])
    service.decide(edit(adopted), rewrite.id, 'reject')
    expect(service.read(work.id).focus).toEqual(next)
    expect(service.handoff(work.id, 1)).toEqual(original)
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
  })

  it('派发后丢失响应时用原域和原键找回链运行，不重新派发', async () => {
    const { loseDispatchResponse, service, step, execute, find, run, chains } = setup()
    const lost = loseDispatchResponse()
    expect(lost).toMatchObject({ state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
    expect(lost.chainRunId).toBeUndefined()
    expect(() => service.estimate(step)).toThrow(error('HUA_PLY_BUSY'))
    const request = run.mock.calls[0]?.[1]
    if (!request) throw new Error('未派发')
    expect(chains.findByKey(other, request.idempotencyKey)).toBeUndefined()
    find.mockClear()
    find.mockReturnValueOnce(undefined)
    expect(service.reconcile(lost.id).state).toBe('unknown')
    expect(find).toHaveBeenCalledExactlyOnceWith(scope, request.idempotencyKey)
    await vi.waitFor(() => { expect(service.reconcile(lost.id).state).toBe('awaiting_checkpoint') })
    expect(service.reconcile(lost.id).chainRunId).toBeDefined()
    expect(find).toHaveBeenCalledTimes(2)
    expect(service.run(step, lost.quoteId, lost.requestId).id).toBe(lost.id)
    expect(run).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('按键找回链 ID 后结果仍未知时通知一次，重复核对不重发', () => {
    const { service, loseDispatchResponse, chains, run, find, onRun, work } = setup()
    const lost = loseDispatchResponse()
    vi.spyOn(chains, 'outcome').mockImplementation(() => { throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN') })
    onRun.mockClear()
    const recovered = service.reconcile(lost.id)
    expect(recovered).toMatchObject(lost)
    expect(recovered.chainRunId).toBeDefined()
    expect(recovered.jobId).toBeDefined()
    expect(service.read(work.id).activeRun).toEqual(recovered)
    expect(service.reconcile(lost.id)).toEqual(recovered)
    expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      runId: lost.id, state: 'unknown', chainRunId: recovered.chainRunId, errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
    }))
    expect(find).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('DOC 提交后丢失采纳回执时只读恢复，核对前禁止取消、改稿和再次应用', async () => {
    const { service, work, step, ready, documents, onCommit, apply, onCheckpoint, find, execute } = setup()
    const run = await ready()
    const write = apply.getMockImplementation()
    if (!write) throw new Error('缺少采纳入口')
    const reenter = vi.fn(() => {
      expect(service.read(work.id).activeRun?.state).toBe('applying')
      expect(() => service.cancel(run.id)).toThrow(error('HUA_PLY_BUSY'))
      expect(() => service.decide(step, run.id, 'reject')).toThrow(error('HUA_PLY_BUSY'))
    })
    onCommit.mockImplementationOnce(reenter)
    apply.mockImplementationOnce((...args) => {
      write(...args)
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    })
    expect(() => service.decide(step, run.id, 'adopt')).toThrow(error('HUA_PLY_OUTCOME_UNKNOWN'))
    expect(reenter).toHaveReturnedTimes(1)
    expect(service.read(work.id).activeRun?.state).toBe('unknown')
    expect(() => service.decide(step, run.id, 'adopt')).toThrow(error('HUA_PLY_BUSY'))
    expect(() => service.cancel(run.id)).toThrow(error('HUA_PLY_BUSY'))
    expect(onCheckpoint).not.toHaveBeenCalled()
    expect(service.reconcile(run.id).state).toBe('adopted')
    expect(service.reconcile(run.id).state).toBe('adopted')
    expect(service.decide(step, run.id, 'adopt').checkpoints).toHaveLength(1)
    expect(documents.list(scope, { kind: 'script' })).toHaveLength(1)
    expect(onCheckpoint).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(find).not.toHaveBeenCalled()
  })

  it('缺少应用回执时成功候选不能证明写入结果，保持未知', async () => {
    const { service, step, ready, apply, onCheckpoint } = setup()
    const run = await ready()
    apply.mockImplementationOnce(() => { throw new Error('private detail') })
    expect(() => service.decide(step, run.id, 'adopt')).toThrow(error('HUA_PLY_OUTCOME_UNKNOWN'))
    const uncertain = service.reconcile(run.id)
    expect(uncertain.state).toBe('unknown')
    expect(JSON.stringify(uncertain)).not.toContain('private detail')
    expect(() => service.decide(step, run.id, 'reject')).toThrow(error('HUA_PLY_BUSY'))
    expect(onCheckpoint).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('原文仍列在目录但版本已缺失时，首稿不能估价，待审稿只能拒绝', async () => {
    const { service, step, documents, ready, apply, source } = setup()
    documents.save(source.documentId, '新版本', { ...person, expectedVersion: 1 })
    const missing = () => { throw new DocumentError('HUA_DOC_VERSION_NOT_FOUND') }
    const read = vi.spyOn(documents, 'read').mockImplementation(missing)
    expect(service.read(step.scriptId).actions).toEqual([])
    expect(() => service.estimate(step)).toThrow(error('HUA_PLY_MISSING_INPUT'))
    read.mockRestore()
    const run = await ready()
    vi.spyOn(documents, 'read').mockImplementation(missing)
    expect(service.read(step.scriptId).actions).toEqual(['reject'])
    expect(() => service.decide(step, run.id, 'adopt')).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(apply).not.toHaveBeenCalled()
  })

  it('上游在待审期间变版时保留候选供拒绝，禁止写入', async () => {
    const { service, step, ready, documents, source, apply } = setup()
    const run = await ready()
    documents.save(source.documentId, '编辑原文', { ...person, expectedVersion: 1 })
    expect(() => service.decide(step, run.id, 'adopt')).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(service.read(step.scriptId)).toMatchObject({
      activeRun: { state: 'awaiting_checkpoint' }, actions: ['reject'],
      changes: [{ ...source, position: null, currentVersion: 2 }],
    })
    service.decide(step, run.id, 'reject')
    expect(service.estimate(step).materials).toEqual([{ ...source, position: null, version: 2 }])
    expect(apply).not.toHaveBeenCalled()
  })

  it('提交状态的同步监听器改动原文后，派发和采纳都重新核对报价', async () => {
    const { service, start, ready, documents, onRun, run, apply, step, source } = setup()
    onRun.mockImplementation(({ state }) => {
      if (state === 'queued') documents.save(source.documentId, '变版', { ...person, expectedVersion: 1 })
    })
    expect(start).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(run).not.toHaveBeenCalled()
    onRun.mockImplementation(({ state }) => {
      if (state === 'applying') documents.save(source.documentId, '再次变版', { ...person, expectedVersion: 2 })
    })
    const pending = await ready()
    expect(() => service.decide(step, pending.id, 'adopt')).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(service.read(step.scriptId).actions).toEqual(['reject'])
    expect(apply).not.toHaveBeenCalled()
  })

  it.each([
    ['HUA_DOC_NOT_FOUND', 'HUA_PLY_NOT_FOUND'],
    ['HUA_DOC_VERSION_NOT_FOUND', 'HUA_PLY_STALE_INPUT'],
    ['HUA_DOC_STORAGE_FAILED', 'HUA_PLY_STORAGE_FAILED'],
  ] as const)('手改读取遇到 %s 时保留原因，作品和检查点不变', async (causeCode, code) => {
    const { service, step, ready, documents, onChanged, onCheckpoint } = setup()
    const adopted = service.decide(step, (await ready()).id, 'adopt')
    const { documentId, version } = service.handoff(adopted.id, 1)
    documents.save(documentId, '手改稿', { ...person, expectedVersion: version })
    const before = service.read(adopted.id)
    const cause = new DocumentError(causeCode)
    vi.spyOn(documents, 'read').mockImplementationOnce(() => { throw cause })
    onChanged.mockClear()
    onCheckpoint.mockClear()
    expect(() => service.amend(edit(adopted), { documentId, version: version + 1 }))
      .toThrow(expect.objectContaining({ name: 'PlaybookError', code, details: { causeCode }, cause }))
    expect(service.read(adopted.id)).toEqual(before)
    expect(onChanged).not.toHaveBeenCalled()
    expect(onCheckpoint).not.toHaveBeenCalled()
  })

  it('手改只确认绑定的当前稿，原检查点保留，依据旧稿的下一集须重做', async () => {
    const { service, step, ready, documents, work, onCheckpoint, source } = setup()
    const one = service.decide(step, (await ready()).id, 'adopt')
    const first = service.handoff(work.id, 1)
    const next = { ...edit(one), episode: 2 }
    const two = service.decide(next, (await ready(next)).id, 'adopt')
    const second = service.handoff(work.id, 2)
    expect(documents.read(second.documentId).basisRefs).toEqual([source, first])
    const rewrite = { ...edit(two), episode: 1 }
    const pending = await ready(rewrite)
    const draft = { documentId: first.documentId, version: 2 }
    documents.save(first.documentId, '第 1 集修改稿', { expectedVersion: 1, ...person })
    expect(() => service.handoff(work.id, 1)).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(() => service.decide(rewrite, pending.id, 'adopt')).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(() => service.amend(rewrite, draft)).toThrow(error('HUA_PLY_BUSY'))
    service.decide(rewrite, pending.id, 'reject')
    expect(() => service.amend(rewrite, second)).toThrow(error('HUA_PLY_NOT_FOUND'))
    expect(() => service.amend(step, draft)).toThrow(error('HUA_PLY_REVISION_CONFLICT'))
    const amended = service.amend(rewrite, draft)
    expect(service.amend(rewrite, draft)).toEqual(amended)
    expect(amended.checkpoints).toMatchObject([
      { ...first, kind: 'adopt' }, { ...draft, kind: 'amend', parentId: one.checkpoints[0]?.id, seq: 2 },
    ])
    expect(service.handoff(work.id, 1)).toEqual(draft)
    expect(() => service.handoff(work.id, 2)).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(service.read(work.id, next).changes).toContainEqual({ ...first, position: work.focus, currentVersion: 2 })
    expect(onCheckpoint).toHaveBeenCalledTimes(3)
  })

  it('采用上游修订后连写和确认继续都跳过已完成的稿件，手改末稿保留已核对的变化', async () => {
    const { service, input, documents, ready, execute } = setup()
    const a = brandString<StepId>('outline')
    const b = brandString<StepId>('plan')
    const method = service.publish(scope, {
      ...definition, stages: [{
        id: stageId, title: '正文', episodic: { batchSize: 1, resumeStep: a, continuity: 0 },
        steps: [a, b, stepId].map((id, index) => ({
          id, title: id, instruction: '写稿', scope: 'episode',
          context: index ? [{ kind: 'step', stageId, stepId: index === 1 ? a : b }] : [{ kind: 'source' }],
        })),
      }],
    })
    const work = service.create(scope, { ...input, methodId: method.id })
    service.update(edit(work), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    const at = (id: StepId) => ({ ...edit(service.read(work.id)), stageId, stepId: id, episode: 1 })
    for (const id of [a, b, stepId]) {
      const step = at(id)
      service.decide(step, (await ready(step)).id, 'adopt')
    }
    const amend = (id: StepId, version: number) => {
      const step = at(id)
      const { documentId } = service.read(work.id, step).checkpoints[0]!
      documents.save(documentId, '修订 ' + String(version), { ...person, expectedVersion: version - 1 })
      return service.amend(step, { documentId, version })
    }
    const edited = amend(a, 2)
    expect(edited.progress).toEqual({ completed: 3, total: 3 })
    expect(edited.following).toMatchObject({ writable: false })
    expect(() => service.estimateAutoWrite({ ...at(a), toEpisode: 1 })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    expect(execute).toHaveBeenCalledTimes(3)
    const rerun = at(b)
    const run = await ready(rerun)
    expect(service.read(work.id, rerun).checkpoints).toHaveLength(1)
    const adopted = service.decide(rerun, run.id, 'adopt')
    expect(adopted.following).toMatchObject({ writable: false })
    const last = service.read(work.id, at(stepId))
    const { documentId } = last.checkpoints[0]!
    service.amend({ ...at(stepId), keepChanges: last.keepChanges! }, { documentId, version: 1 })
    amend(stepId, 2)
    expect(service.handoff(work.id, 1)).toMatchObject({ documentId, version: 2 })
    amend(b, 3)
    expect(service.read(work.id, at(stepId)).keepChanges).toBeTruthy()
    expect(() => service.handoff(work.id, 1)).toThrow(error('HUA_PLY_STALE_INPUT'))
  })

  it('批量更新按方法顺序逐份确认，拒绝、失败和重试都不覆盖原稿', async () => {
    const { service, work, step, documents, source, ready, execute, start } = setup()
    const first = service.decide(step, (await ready()).id, 'adopt')
    const second = { ...edit(first), episode: 2 }
    const last = service.decide(second, (await ready(second)).id, 'adopt')
    documents.save(source.documentId, '山上。', { ...person, expectedVersion: 1 })
    const affected = service.read(work.id).affectedDrafts!
    expect(affected.map(item => item.position.episode)).toEqual([1, 2])
    expect(affected[1]?.changes).toEqual([{ ...source, currentVersion: 2, position: null, title: '原文' }])
    const syncDrafts = affected.map(item => item.checkpointId)
    const one = { ...edit(last), episode: 1, syncDrafts }
    expect(() => service.estimate({ ...one, syncDrafts: [] })).toThrow(error('HUA_PLY_MISSING_INPUT'))
    expect(() => service.estimate({ ...one, fromScratch: true })).toThrow(error('HUA_PLY_MISSING_INPUT'))
    for (const invalid of [syncDrafts.toReversed(), [...syncDrafts, ...syncDrafts], syncDrafts.slice(1)]) {
      expect(() => service.estimate({ ...one, syncDrafts: invalid })).toThrow(error('HUA_PLY_STALE_INPUT'))
    }
    const run = await ready(one)
    expect(service.read(work.id).pendingSync).toEqual(syncDrafts)
    expect(execute.mock.lastCall?.[0].intent).toMatchObject({
      step: { current: { text: '海上日出。' } },
    })
    expect(JSON.stringify(execute.mock.lastCall?.[0].intent)).toContain('山')
    expect(() => service.estimate(one)).toThrow(error('HUA_PLY_BUSY'))
    const rest = service.decide(one, run.id, 'reject').pendingSync
    expect(rest).toEqual(syncDrafts.slice(1))
    const two = { ...edit(last), syncDrafts: rest! }
    execute.mockResolvedValueOnce({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: cost, diagnostics: [] })
    const failed = start(two)
    await vi.waitFor(() => { expect(service.reconcile(failed.id).state).toBe('failed') })
    expect(service.read(work.id).pendingSync).toEqual(rest)
    const retried = await ready({ ...edit(last), retryFrom: failed.id })
    expect(JSON.stringify(execute.mock.lastCall?.[0].intent)).toContain('只修改当前稿')
    expect(service.decide(two, retried.id, 'reject').pendingSync).toBeUndefined()
    for (const item of affected) expect(documents.read(item.documentId).version).toBe(1)
    expect(execute).toHaveBeenCalledTimes(5)
  })

  async function batchCandidate() {
    const fixture = setup()
    const { service, work, step, documents, source, ready } = fixture
    const first = service.decide(step, (await ready()).id, 'adopt')
    const second = { ...edit(first), episode: 2 }
    const both = service.decide(second, (await ready(second)).id, 'adopt')
    documents.save(source.documentId, '山上。', { ...person, expectedVersion: 1 })
    const syncDrafts = service.read(work.id).affectedDrafts!.map(item => item.checkpointId)
    const one = { ...edit(both), episode: 1 }
    const a = await ready({ ...one, syncDrafts })
    const rewrite = { ...one, candidate: { runId: a.id }, authorRequest: '只改开头' }
    return { ...fixture, a, rewrite, syncDrafts, one, second, both }
  }

  it.each([
    ['adopt', false], ['reject', false], ['adopt', true], ['reject', true],
  ] as const)('同修订跨批次取回后 %s，保留第二集待办（中途放弃单集 %s）', async (decision, single) => {
    const { service, restart, one, a, rewrite, syncDrafts, ready, execute, work } = await batchCandidate()
    const b = await ready(rewrite)
    service.decide(one, b.id, 'reject')
    if (single) {
      const interim = await ready({ ...one, syncDrafts: syncDrafts.slice(0, 1) })
      expect(service.decide(one, interim.id, 'reject').pendingSync).toBeUndefined()
    }
    const latest = await ready({ ...one, syncDrafts })
    const restored = service.decide(one, latest.id, { restore: a.id })
    expect(restored).toMatchObject({ activeRun: { id: a.id }, revision: one.expectedRevision, pendingSync: syncDrafts })
    const resumed = restart ? await restart() : service
    expect(resumed.read(work.id)).toMatchObject({ activeRun: { id: a.id }, pendingSync: syncDrafts })
    const remaining = syncDrafts.slice(1)
    expect(resumed.decide(one, a.id, decision).pendingSync).toEqual(remaining)
    const settled = restart ? await restart() : resumed
    expect(settled.read(work.id).pendingSync).toEqual(remaining)
    expect(settled.decide(one, b.id, 'reject').pendingSync).toEqual(remaining)
    expect(settled.decide(one, a.id, decision).pendingSync).toEqual(remaining)
    expect(execute).toHaveBeenCalledTimes(single ? 6 : 5)
  })

  it.each(['restore', 'failed', 'interrupted', 'cancelled'] as const)('批量改写 %s 后待办跟随恢复的候选，直至作者放弃', async state => {
    const { service, work, ready, start, execute, a, rewrite, syncDrafts, one, second, both } = await batchCandidate()
    if (state === 'restore') {
      const b = await ready(rewrite)
      service.decide(one, b.id, { restore: a.id })
      expect(() => service.decide(one, b.id, 'reject')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    } else if (state === 'cancelled') {
      expect(service.cancel(start(rewrite).id).state).toBe(state)
    } else {
      execute.mockResolvedValueOnce({
        status: state, errorCode: state === 'failed' ? 'HUA_CHAIN_OUTPUT_INVALID' : 'HUA_CHAIN_INTERRUPTED',
        usage: cost, diagnostics: [],
      })
      const b = start(rewrite)
      await vi.waitFor(() => { expect(service.reconcile(b.id).state).toBe(state) })
    }
    expect(service.read(work.id)).toMatchObject({ activeRun: { id: a.id, state: 'awaiting_checkpoint' }, pendingSync: syncDrafts })
    expect(() => service.estimate({ ...second, expectedRevision: both.revision, syncDrafts: syncDrafts.slice(1) })).toThrow(error('HUA_PLY_BUSY'))
    service.decide(one, a.id, 'reject')
    expect(service.decide(one, a.id, 'reject').pendingSync).toEqual(syncDrafts.slice(1))
    expect(service.read(work.id).pendingSync).toEqual(syncDrafts.slice(1))
    expect(execute).toHaveBeenCalledTimes(4)
  })

  it('按序号接受更新建议，拒绝的段落不进入任何 DOC 版本，重放不能变更决定', async () => {
    const { service, work, step, documents, source, ready, execute, apply } = setup()
    const story = (version: number, content: string): ChainCompletion => ({
      status: 'succeeded', diagnostics: [], usage: cost,
      candidate: { chain: 'screenplay', content, basisRefs: [{ ...source, version }] },
    })
    const original = '雨夜\n渡口\n离别'
    execute.mockResolvedValueOnce(story(1, original))
    const first = service.decide(step, (await ready()).id, 'adopt')
    const cp = first.checkpoints[0]!
    documents.save(source.documentId, '晴天相逢', { ...person, expectedVersion: 1 })
    const sync = { ...edit(first), syncDrafts: [cp.id] }
    execute.mockResolvedValueOnce(story(2, '晴天\n渡口\n重逢'))
    const run = await ready(sync)
    expect(service.read(work.id, step).suggestions).toBeUndefined()
    expect(service.read(work.id, step, true).suggestions).toMatchObject([
      { beforeText: '雨夜', afterText: '晴天' }, { beforeText: '离别', afterText: '重逢' },
    ])
    for (const acceptChanges of [[], [2, 2], [2, 1], [0], [1.5], [3]]) {
      expect(() => service.decide(sync, run.id, { acceptChanges })).toThrow(error('HUA_PLY_MISSING_INPUT'))
    }
    expect(documents.read(cp.documentId)).toMatchObject({ content: original, version: 1 })
    const decision = { acceptChanges: [2] }
    const adopted = service.decide(sync, run.id, decision)
    expect(adopted.pendingSync).toBeUndefined()
    expect(adopted.affectedDrafts).toBeUndefined()
    expect(service.decide(sync, run.id, decision).revision).toBe(adopted.revision)
    expect(() => service.decide(sync, run.id, { acceptChanges: [1] })).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(() => service.decide(sync, run.id, 'adopt')).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(documents.read(cp.documentId)).toMatchObject({ content: '雨夜\n渡口\n重逢', version: 2 })
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it('只更新后集时记住已核对的间接变化，前集仍提示，下一次变化重新提示', async () => {
    const { service, work, step, documents, source, ready } = setup()
    const first = service.decide(step, (await ready()).id, 'adopt')
    const second = { ...edit(first), episode: 2 }
    const both = service.decide(second, (await ready(second)).id, 'adopt')
    documents.save(source.documentId, '新原文', { ...person, expectedVersion: 1 })
    const two = { ...edit(both), syncDrafts: [both.checkpoints[0]!.id] }
    const pending = await ready(two)
    const updated = service.decide(two, pending.id, 'adopt')
    expect(service.read(work.id).affectedDrafts?.map(item => item.position.episode)).toEqual([1])
    const { documentId, version } = updated.checkpoints.at(-1)!
    documents.save(documentId, '作者补一句。', { ...person, expectedVersion: version })
    service.amend(edit(updated), { documentId, version: version + 1 })
    expect(service.read(work.id).affectedDrafts?.map(item => item.position.episode)).toEqual([1])
    documents.save(source.documentId, '再修订', { ...person, expectedVersion: 2 })
    const affected = service.read(work.id).affectedDrafts!
    expect(affected.map(item => item.position.episode)).toEqual([1, 2])
    expect(affected[1]?.changes).toEqual([{ ...source, version: 2, currentVersion: 3, position: null, title: '原文' }])
  })

  it('只改剧本不改提纲时，清单和改写指令从上次核对的原文开始比较，包含改回原文', async () => {
    const { service, input, documents, source, ready, execute } = setup()
    const outline = brandString<StepId>('outline')
    const method = service.publish(scope, {
      ...definition, stages: [{
        id: stageId, title: '正文', episodic: { batchSize: 1, resumeStep: outline, continuity: 0 },
        steps: [
          { id: outline, title: '提纲', instruction: '写提纲', scope: 'episode', context: [{ kind: 'source' }] },
          { id: stepId, title: '剧本', instruction: '写剧本', scope: 'episode', context: [{ kind: 'step', stageId, stepId: outline }] },
        ],
      }],
    })
    const work = service.create(scope, { ...input, methodId: method.id })
    const initial = service.update(edit(work), { kind: 'setEpisodeCount', count: 1, confirmed: false })
    const one = { ...edit(initial), stepId: outline, episode: 1 }
    const two = { ...edit(service.decide(one, (await ready(one)).id, 'adopt')), stepId }
    let script = service.decide(two, (await ready(two)).id, 'adopt')
    for (const [version, beforeText, afterText] of [[1, '海', '山'], [2, '山', '海'], [3, '海', '湖']] as const) {
      documents.save(source.documentId, afterText + '上。', { ...person, expectedVersion: version })
      const affected = service.read(work.id).affectedDrafts!
      expect(affected.map(item => item.changes.map(change => change.version))).toEqual([[1], [version]])
      const sync = { ...edit(script), syncDrafts: [affected[1]!.checkpointId] }
      const run = await ready(sync)
      const request = execute.mock.lastCall![0]
      if (request.chain !== 'screenplay') return unused()
      expect(JSON.parse(request.intent.instruction.split('\n').at(-1)!)).toMatchObject([
        { version, currentVersion: version + 1, edits: [{ beforeText, afterText }] },
      ])
      script = service.decide(sync, run.id, 'adopt')
      expect(service.read(work.id).affectedDrafts?.map(item => item.position.stepId)).toEqual([outline])
    }
  })

  it('上游修改后只连写未完成的分集，首步和后续派发都不覆盖原稿', async () => {
    const { service, work, step, documents, source, ready, chains, execute } = setup()
    const one = service.decide(step, (await ready()).id, 'adopt')
    const saved = service.handoff(work.id, 1)
    const more = service.update(edit(one), { kind: 'setEpisodeCount', count: 3, confirmed: true })
    documents.save(source.documentId, '新原文', { ...person, expectedVersion: 1 })
    const request = { scriptId: work.id, expectedRevision: more.revision, stageId, toEpisode: 3 }
    const quote = service.estimateAutoWrite(request)
    expect(quote).toMatchObject({ fromEpisode: 2, stepCount: 2, firstStep: { target: { kind: 'create' } } })
    service.startAutoWrite(request, quote.id, requestId())
    for (const episode of [2, 3]) {
      await vi.waitFor(() => { expect(service.read(work.id).activeRun?.position.episode).toBe(episode) })
      const active = service.read(work.id).activeRun!
      await vi.waitFor(() => { expect(chains.outcome(active.chainRunId!)).toBeDefined() })
      service.reconcile(active.id)
    }
    await vi.waitFor(() => { expect(service.read(work.id).autoWrite).toBeUndefined() })
    expect(execute).toHaveBeenCalledTimes(3)
    expect(documents.read(saved.documentId).version).toBe(saved.version)
    expect(service.read(work.id, step).keepChanges).toBeTruthy()
  })

  it.each([true, false])('重试保留从头重写和已确认的参考，有工作稿为 %s', async pending => {
    const { service, ready, step, documents, execute, work, start } = setup()
    const one = service.decide(step, (await ready()).id, 'adopt')
    const next = { ...edit(one), episode: 2 }
    const two = service.decide(next, (await ready(next)).id, 'adopt')
    const first = service.handoff(work.id, 1)
    if (pending) documents.save(first.documentId, '工作稿', { expectedVersion: 1, ...person })
    const rewrite = { ...edit(two), episode: 2 }
    execute.mockResolvedValueOnce({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: cost, diagnostics: [] })
    const run = start({ ...rewrite, fromScratch: true, referenceKey: service.read(work.id, rewrite).referenceKey! })
    await vi.waitFor(() => { expect(service.reconcile(run.id).state).toBe('failed') })
    const retry = { ...rewrite, retryFrom: run.id }
    const candidate = await ready(retry)
    expect(execute.mock.calls.at(-1)![0].intent).not.toHaveProperty('step.current')
    const review = service.read(work.id, rewrite)
    expect(review.referenceKey).toBeTruthy()
    expect(review.referencesConfirmed).toBe(true)
    const revised = await ready({ ...rewrite, candidate: { runId: candidate.id }, authorRequest: '改结尾' })
    expect(execute.mock.calls.at(-1)![0].intent).toHaveProperty('step.current.text', '海上日出。')
    const again = await ready({ ...rewrite, candidate: { runId: revised.id } })
    expect(execute.mock.calls.at(-1)![0].intent).not.toHaveProperty('step.current')
    documents.save(first.documentId, '另一次修改', { expectedVersion: pending ? 2 : 1, ...person })
    const replace = { ...rewrite, candidate: { runId: again.id } }
    expect(() => service.estimate(replace)).toThrow(error('HUA_PLY_STALE_INPUT'))
    const latest = service.read(work.id, rewrite)
    expect(latest.referencesConfirmed).toBeFalsy()
    expect(service.estimate({ ...replace, referenceKey: latest.referenceKey! }).checkpoint).toBe('required')
  })

  it('从头重跑仍锁住原稿，预览过期后须重新选择采用稿', async () => {
    const { service, ready, step, documents, execute, work } = setup()
    const one = service.decide(step, (await ready()).id, 'adopt')
    const next = { ...edit(one), episode: 2 }
    const two = service.decide(next, (await ready(next)).id, 'adopt')
    const first = service.handoff(work.id, 1)
    documents.save(first.documentId, '待采用版本', { expectedVersion: 1, ...person })
    const rewrite = { ...edit(two), episode: 2, authorRequest: '换一个开头', fromScratch: true }
    const preview = service.read(work.id, rewrite)
    expect(() => service.estimate(rewrite)).toThrow(error('HUA_PLY_STALE_INPUT'))
    documents.save(first.documentId, '新版待采用版本', { expectedVersion: 2, ...person })
    expect(() => service.estimate({ ...rewrite, referenceKey: preview.referenceKey! })).toThrow(error('HUA_PLY_STALE_INPUT'))
    const confirmed = { ...rewrite, referenceKey: service.read(work.id, rewrite).referenceKey! }
    const run = await ready(confirmed)
    const intent = execute.mock.calls.at(-1)![0].intent
    expect(intent).toMatchObject({ target: { kind: 'save', expectedVersion: 1 }, authorRequest: '换一个开头' })
    expect(intent).not.toHaveProperty('step.current')
    expect(documents.read(two.checkpoints[0]!.documentId).version).toBe(1)
    documents.save(first.documentId, '又有变化', { expectedVersion: 3, ...person })
    expect(() => service.decide(confirmed, run.id, 'adopt')).toThrow(error('HUA_PLY_STALE_INPUT'))
    service.decide(confirmed, run.id, 'reject')
  })

  it('分集连写支持跨批次推进、承接上游缺稿暂停与恢复，并拒绝并发修改', async () => {
    const outlineStage = brandString<StageId>('outline')
    const beatStep = brandString<StepId>('beat')
    const polishStep = brandString<StepId>('polish')
    const scriptStage = brandString<StageId>('script')
    const sceneStep = brandString<StepId>('scene')
    const { service, chains, execute, documents, source } = setup()
    execute.mockImplementation(async request => {
      if (request.chain !== 'screenplay') return unused()
      const { source: src, continuity = [] } = request.intent
      const basisRefs = [...(src ? [src] : []), ...continuity]
      const ep = request.intent.step?.episode
      return {
        status: 'succeeded',
        usage: cost,
        diagnostics: [],
        candidate: { chain: 'screenplay', content: `稿 #${String(ep)}`, basisRefs },
      }
    })
    const customMethod = service.publish(scope, {
      name: '分集连写方法',
      language: 'zh-Hans',
      formatVersion: 2,
      delivery: { stageId: scriptStage, stepId: sceneStep },
      stages: [
        {
          id: outlineStage,
          title: '分集细纲',
          episodic: { batchSize: 2, resumeStep: beatStep, continuity: 1 },
          steps: [
            { id: beatStep, title: '节拍', instruction: '写节拍', scope: 'episode', checkpoint: 'required', context: [{ kind: 'source' }, { kind: 'continuity', stageId: outlineStage, count: 1 }] },
            { id: polishStep, title: '细纲', instruction: '写细纲', scope: 'episode', checkpoint: 'required', context: [{ kind: 'step', stageId: outlineStage, stepId: beatStep }] },
          ],
        },
        {
          id: scriptStage,
          title: '分集正文',
          episodic: { batchSize: 1, resumeStep: sceneStep, continuity: 1, follows: outlineStage },
          steps: [
            { id: sceneStep, title: '正文', instruction: '写正文', scope: 'episode', checkpoint: 'required', context: [{ kind: 'follows_delivery', stageId: outlineStage }, { kind: 'continuity', stageId: scriptStage, count: 1 }] },
          ],
        },
      ],
    })
    const created = service.create(scope, { methodId: customMethod.id, title: '连写测试', source })
    const work = service.update({ scriptId: created.id, expectedRevision: created.revision }, {
      kind: 'setEpisodeCount', count: 4, confirmed: false,
    })

    const settleNext = async () => {
      await vi.waitFor(() => {
        const active = service.read(work.id).activeRun
        expect(active?.chainRunId).toBeDefined()
        expect(chains.outcome(active!.chainRunId!)).toBeDefined()
      })
      const active = service.read(work.id).activeRun!
      service.reconcile(active.id)
      await new Promise<void>(resolve => { queueMicrotask(resolve) })
    }

    const reqA = { scriptId: work.id, expectedRevision: work.revision, stageId: outlineStage, toEpisode: 3 }
    expect(() => service.estimateAutoWrite({ ...reqA, toEpisode: 5 })).toThrow(error('HUA_PLY_INVALID_POSITION'))
    const quoteA = service.estimateAutoWrite(reqA)
    expect(quoteA).toMatchObject({
      fromEpisode: 1,
      toEpisode: 3,
      episodeCount: 3,
      stepCount: 6,
      ceiling: { currency: 'CNY', amount: 12 },
    })
    const keyA = requestId()
    const startedA = service.startAutoWrite(reqA, quoteA.id, keyA)
    expect(startedA).toMatchObject({ state: 'running', fromEpisode: 1, toEpisode: 3, completedSteps: 0, totalSteps: 6 })
    expect(service.startAutoWrite(reqA, quoteA.id, keyA).id).toBe(startedA.id)
    expect(() => service.startAutoWrite({ ...reqA, toEpisode: 2 }, quoteA.id, keyA)).toThrow(error('HUA_PLY_REQUEST_CONFLICT'))
    expect(() => service.update({ scriptId: work.id, expectedRevision: work.revision }, { kind: 'rename', title: '并发改名' }))
      .toThrow(error('HUA_PLY_BUSY'))

    for (let i = 0; i < 6; i++) await settleNext()
    await vi.waitFor(() => {
      expect(service.read(work.id).autoWrite).toBeUndefined()
    })
    const afterOutline3 = service.read(work.id)
    expect(afterOutline3.stages[0]?.episodes).toEqual(['done', 'done', 'done', 'ready'])

    // 分集正文承接分集细纲：连写到第 4 集时会在写完前 3 集后停在缺细纲的第 4 集。
    const reqB = { scriptId: work.id, expectedRevision: afterOutline3.revision, stageId: scriptStage, toEpisode: 4 }
    const quoteB = service.estimateAutoWrite(reqB)
    service.startAutoWrite(reqB, quoteB.id, requestId())
    for (let i = 0; i < 3; i++) await settleNext()
    await vi.waitFor(() => {
      expect(service.read(work.id).autoWrite).toMatchObject({
        state: 'paused',
        pauseReason: 'missing_input',
        fromEpisode: 1,
        toEpisode: 4,
        writtenEpisodes: [1, 2, 3],
        position: { stageId: scriptStage, stepId: sceneStep, episode: 4 },
        missing: { stageId: outlineStage, stepId: polishStep, episode: 4 },
      })
    })

    // 补齐上游第 4 集细纲后继续连写完成第 4 集正文。
    const cur = service.read(work.id)
    const reqA4 = { scriptId: work.id, expectedRevision: cur.revision, stageId: outlineStage, toEpisode: 4 }
    const quoteA4 = service.estimateAutoWrite(reqA4)
    service.startAutoWrite(reqA4, quoteA4.id, requestId())
    await settleNext()
    await settleNext()
    await vi.waitFor(() => { expect(service.read(work.id).autoWrite).toBeUndefined() })

    const readyB4 = service.read(work.id)
    const reqB4 = { scriptId: work.id, expectedRevision: readyB4.revision, stageId: scriptStage, toEpisode: 4 }
    const quoteB4 = service.estimateAutoWrite(reqB4)
    service.startAutoWrite(reqB4, quoteB4.id, requestId())
    await settleNext()
    await vi.waitFor(() => { expect(service.read(work.id).autoWrite).toBeUndefined() })
    expect(documents.read(service.handoff(work.id, 4).documentId).content).toContain('#4')
  })

  it('连写按作品范围、单步报价和发起人逐集核对预算，余额不足时暂停派发', async () => {
    const checkAutoWriteBudget = vi.fn<NonNullable<FakePlaybooksOptions['checkAutoWriteBudget']>>()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => { throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED') })
    const { service, work, chains, run } = setup({ checkAutoWriteBudget })
    const request = { scriptId: work.id, expectedRevision: work.revision, stageId, toEpisode: 2 }
    const quote = service.estimateAutoWrite(request)
    service.startAutoWrite(request, quote.id, requestId())
    const first = service.read(work.id).activeRun!
    await vi.waitFor(() => { expect(chains.outcome(first.chainRunId!)).toBeDefined() })
    service.reconcile(first.id)
    await vi.waitFor(() => {
      expect(service.read(work.id).autoWrite).toMatchObject({ state: 'paused', pauseReason: 'budget_exceeded', completedSteps: 1 })
    })
    expect(checkAutoWriteBudget.mock.calls).toMatchObject([
      [scope, { step: quote.firstStep.step, ceiling: quote.firstStep.ceiling }, person],
      [scope, { step: { scriptId: work.id, episode: 2 }, ceiling: cost }, person],
    ])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it.each(['adopt', 'reject'] as const)('分集连写末集待审后 %s，按永久集键核对进度与终态', async action => {
    const { service, work, execute, chains } = setup()
    const request = { scriptId: work.id, expectedRevision: work.revision, stageId, toEpisode: 2 }
    const auto = service.startAutoWrite(request, service.estimateAutoWrite(request).id, requestId())
    const first = service.read(work.id).activeRun!
    await vi.waitFor(() => { expect(chains.outcome(first.chainRunId!)).toBeDefined() })
    execute.mockImplementationOnce(async request => {
      if (request.chain !== 'screenplay') return unused()
      const { source, continuity = [] } = request.intent
      return {
        status: 'succeeded', usage: cost, diagnostics: [{ code: 'NEEDS_REVIEW', message: '需要核对' }],
        candidate: { chain: 'screenplay', content: '待审', basisRefs: [...(source ? [source] : []), ...continuity] },
      }
    })
    service.reconcile(first.id)
    await vi.waitFor(() => {
      const second = service.read(work.id).activeRun
      expect(second?.position.episode).toBe(2)
      expect(service.reconcile(second!.id).state).toBe('awaiting_checkpoint')
    })
    await vi.waitFor(() => { expect(service.read(work.id).autoWrite?.state).toBe('paused') })
    const paused = service.read(work.id)
    const decided = service.decide(edit(paused), paused.activeRun!.id, action)
    if (action === 'adopt') {
      expect(decided.autoWrite).toBeUndefined()
      expect(service.reconcileAutoWrite?.(auto.id)).toMatchObject({
        terminal: 'completed', completedSteps: 2, writtenEpisodes: [1, 2],
      })
      return
    }
    const removed = service.update(edit(decided), { kind: 'deleteEpisode', episode: 1, confirmed: true })
    expect(removed.autoWrite).toMatchObject({
      position: { episode: 1 }, fromEpisode: 1, toEpisode: 1, completedSteps: 0, totalSteps: 1, writtenEpisodes: [],
    })
    const appended = service.update(edit(removed), { kind: 'setEpisodeCount', count: 3, confirmed: false })
    expect(appended.autoWrite).toEqual(removed.autoWrite)
    expect(service.stopAutoWrite(work.id, auto.id).autoWrite).toBeUndefined()
    expect(service.reconcileAutoWrite?.(auto.id).terminal).toBe('cancelled')
  })

  it('分集连写遇到失败、诊断待审、手改未确认或缩减集数时停在对应位置且不覆盖手改稿', async () => {
    const { service, chains, execute, documents, work } = setup()
    const expanded = service.update({ scriptId: work.id, expectedRevision: work.revision }, {
      kind: 'setEpisodeCount', count: 4, confirmed: false,
    })

    const settleActive = async () => {
      await vi.waitFor(() => {
        const active = service.read(work.id).activeRun
        expect(active?.chainRunId).toBeDefined()
        expect(chains.outcome(active!.chainRunId!)).toBeDefined()
      })
      const active = service.read(work.id).activeRun!
      service.reconcile(active.id)
      await new Promise<void>(resolve => { queueMicrotask(resolve) })
    }

    // 第 1 集成功采用，第 2 集失败暂停，重试继续时保留原起点与已写集。
    execute.mockImplementationOnce(async request => {
      if (request.chain !== 'screenplay') return unused()
      const { source: src, continuity = [] } = request.intent
      return { status: 'succeeded', usage: cost, diagnostics: [], candidate: { chain: 'screenplay', content: '第 1 集初稿', basisRefs: [...(src ? [src] : []), ...continuity] } }
    }).mockImplementationOnce(async () => ({
      status: 'failed', errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE', usage: cost, diagnostics: [],
    }))

    const req1 = { scriptId: work.id, expectedRevision: expanded.revision, stageId, toEpisode: 4 }
    const quote1 = service.estimateAutoWrite(req1)
    service.startAutoWrite(req1, quote1.id, requestId())
    await settleActive()
    await settleActive()
    await vi.waitFor(() => {
      expect(service.read(work.id).autoWrite).toMatchObject({
        state: 'paused',
        pauseReason: 'failed',
        fromEpisode: 1,
        toEpisode: 4,
        writtenEpisodes: [1],
        position: { stageId, stepId, episode: 2 },
      })
    })

    // 第 2 集带诊断完成时停在待确认，不自动采用。
    execute.mockImplementationOnce(async request => {
      if (request.chain !== 'screenplay') return unused()
      const { source: src, continuity = [] } = request.intent
      return {
        status: 'succeeded',
        usage: cost,
        diagnostics: [{ code: 'NEEDS_REVIEW', message: '请核对人物名' }],
        candidate: { chain: 'screenplay', content: '第 2 集初稿', basisRefs: [...(src ? [src] : []), ...continuity] },
      }
    })
    const paused1 = service.read(work.id)
    const req2 = { scriptId: work.id, expectedRevision: paused1.revision, stageId, toEpisode: 4 }
    const quote2 = service.estimateAutoWrite(req2)
    service.startAutoWrite(req2, quote2.id, requestId())
    await settleActive()
    await vi.waitFor(() => {
      const current = service.read(work.id)
      expect(current.activeRun?.state).toBe('awaiting_checkpoint')
      expect(current.autoWrite).toMatchObject({
        state: 'paused',
        pauseReason: 'checkpoint',
        fromEpisode: 1,
        toEpisode: 4,
        position: { stageId, stepId, episode: 2 },
      })
    })

    const pending2 = service.read(work.id)
    const adopted2 = service.decide({ scriptId: work.id, expectedRevision: pending2.revision }, pending2.activeRun!.id, 'adopt')
    expect(adopted2.autoWrite).toMatchObject({
      state: 'paused', position: { episode: 3 }, completedSteps: 2, writtenEpisodes: [1, 2],
    })
    expect(adopted2.autoWrite?.currentRunId).toBeUndefined()
    const shrunk = service.update({ scriptId: work.id, expectedRevision: adopted2.revision }, {
      kind: 'setEpisodeCount', count: 3, confirmed: true,
    })
    expect(shrunk.autoWrite).toMatchObject({ state: 'paused', toEpisode: 3, completedSteps: 2, totalSteps: 3 })
    const appended = service.update(edit(shrunk), { kind: 'setEpisodeCount', count: 4, confirmed: false })
    expect(appended.autoWrite).toEqual(shrunk.autoWrite)

    // 继续写第 3 集，途中主动停止：已采用的第 1、2 集保留，连写状态清空。
    const hold = Promise.withResolvers<undefined>()
    execute.mockImplementationOnce(async request => {
      await hold.promise
      if (request.chain !== 'screenplay') return unused()
      const { source: src, continuity = [] } = request.intent
      return { status: 'succeeded', usage: cost, diagnostics: [], candidate: { chain: 'screenplay', content: '第 3 集初稿', basisRefs: [...(src ? [src] : []), ...continuity] } }
    })
    const req3 = { scriptId: work.id, expectedRevision: appended.revision, stageId, toEpisode: 3 }
    const quote3 = service.estimateAutoWrite(req3)
    service.startAutoWrite(req3, quote3.id, requestId())
    await vi.waitFor(() => { expect(service.read(work.id).activeRun?.state).toBe('running') })
    const runningAuto = service.read(work.id).autoWrite!
    expect(service.stopAutoWrite(work.id, pending2.autoWrite!.id).autoWrite?.id).toBe(runningAuto.id)
    expect(service.cancel(pending2.activeRun!.id).state).toBe('adopted')
    expect(service.read(work.id).autoWrite?.id).toBe(runningAuto.id)
    const stopped = service.stopAutoWrite(work.id, runningAuto.id)
    hold.resolve(undefined)
    expect(stopped.autoWrite).toBeUndefined()
    expect(stopped.activeRun).toBeNull()
    expect(service.handoff(work.id, 1)).toBeDefined()
    expect(service.handoff(work.id, 2)).toBeDefined()

    // 若待写步骤已有未确认的手改稿，连写拒绝覆盖手改稿。
    const ep2Doc = service.handoff(work.id, 2)
    documents.save(ep2Doc.documentId, '作者亲手改写的第 2 集', { ...person, expectedVersion: ep2Doc.version })
    expect(() => service.estimateAutoWrite({
      scriptId: work.id, expectedRevision: service.read(work.id).revision, stageId, toEpisode: 3,
    })).toThrow(error('HUA_PLY_STALE_INPUT'))
    expect(documents.read(ep2Doc.documentId).content).toBe('作者亲手改写的第 2 集')
  })
}

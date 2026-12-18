/** fake 与持久 provider 共跑的 Host 契约。每例提供独立的服务、权限和离线执行器。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  chainDefinitions, ChainRegistry, newChainRunId, type AssetCandidateId, type ChainCandidate,
  type ChainCompletion, type ChainExecutor, type ChainRequest, type Chains, type ChainScope,
  type PlaybookChains, type PlaybookRunId,
} from '@hua/chains'
import { ModelKeySchema, PlanGraphSchema, ShotIdSchema, type InsertPlanResult, type PlanGraph } from '@hua/contracts'
import { newDocumentId, type Documents } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId, uuidv7, type CanvasId, type ProjectId } from '@hua/ids'
import type { StoryAssets } from '@hua/story-assets'
import type { StyleProfiles } from '@hua/style-profiles'
import { expect, it, vi } from 'vitest'

interface Setup {
  registry: ChainRegistry
  canAccess(scope: ChainScope, input?: ChainRequest): boolean
  quote(input: ChainRequest): CostEstimate | undefined
  approved(input: ChainRequest, estimate: CostEstimate): boolean
  onDocumentCommit: () => void
  insertPlan: (canvasId: CanvasId, graph: PlanGraph) => InsertPlanResult
}

interface Services {
  chains: Chains
  playbooks: PlaybookChains
  documents: Documents
  storyAssets: StoryAssets
  styleProfiles: StyleProfiles
}

const canvasId = newCanvasId()
const scope = { kind: 'canvas', id: canvasId } as const
const project = { kind: 'project', id: brandString<ProjectId>(canvasId) } as const
const origin = { author: 'person' } as const
const all = { kind: 'all' } as const
const base = { scope, locale: 'zh-Hans' } as const
const target = { kind: 'create', title: '渡口' } as const
const screenplay: ChainRequest<'screenplay'> = {
  ...base, chain: 'screenplay', idempotencyKey: 'script', intent: { instruction: '写一场戏', target },
}
const shotId = ShotIdSchema.parse('sh_1001')
const watch: ChainRequest<'watch'> = {
  ...base, chain: 'watch', idempotencyKey: 'watch',
  intent: { segments: [0, 1000].map(fromMs => ({ mediaId: newMediaObjectId(), fromMs, toMs: fromMs + 1000 })) },
}
const compile: ChainRequest<'shots_compile'> = {
  ...base, chain: 'shots_compile', idempotencyKey: 'compile',
  intent: {
    storyboard: { documentId: newDocumentId(), version: 1 }, shotIds: [shotId], canvasId,
    assets: {}, video: { model: ModelKeySchema.parse('video'), params: {} },
  },
}
const quote = { currency: 'CNY', amount: 2, metrics: { maxCalls: 2 } }
const usage = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }
const script = { chain: 'screenplay', content: '小船靠岸。', basisRefs: [] } as const
const itemId = brandString<AssetCandidateId>('prop')
const otherId = brandString<AssetCandidateId>('scene')

function success(candidate: ChainCandidate): ChainCompletion {
  return { status: 'succeeded', candidate, usage, diagnostics: [] }
}

function plan(input: ChainRequest<'shots_compile'>, blocked: boolean): ChainCandidate {
  const identity = { kind: 'shot', documentId: input.intent.storyboard.documentId, shotId }
  const graph = PlanGraphSchema.parse({ items: [{
    identity, inputFingerprint: 'a'.repeat(64), edges: [],
    nodes: [{ key: 'video', nodeType: 'video_generation', title: '靠岸', ...input.intent.video, prompt: '静止', bindings: [] }],
    report: { adjustments: [], blockedRefs: [], issues: blocked ? [{ code: 'duration', severity: 'error' }] : [] },
  }] })
  return { chain: 'shots_compile', graph }
}

async function completed(chains: Chains, input: ChainRequest, candidate: ChainCandidate) {
  const run = chains.run(input)
  await vi.waitFor(() => { expect(chains.get(run.id).status).toBe('succeeded') })
  expect(chains.outcome(run.id)).toMatchObject({ status: 'succeeded', candidate, usage, receipts: [] })
  return run.id
}

/**
 * @param create - 把受控授权和执行器接入待测服务，每次创建空的运行及写入目标。
 */
export function chainsContract(create: (setup: Setup) => Services): void {
  function setup(execute: ChainExecutor = async () => success(script)) {
    const policy = { allowed: true, approved: true, priced: true }
    const dispatch = vi.fn(execute)
    const getQuote = vi.fn(() => policy.priced ? quote : undefined)
    const onDocumentCommit = vi.fn<() => void>()
    const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
      key, execute: dispatch, protocols: {
        en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' },
      },
    })))
    const insertPlan = vi.fn((id: CanvasId, graph: PlanGraph): InsertPlanResult => ({
      canvasId: id, seq: 1, orphanNodeIds: [],
      items: graph.items.map(({ identity, inputFingerprint, nodes }) => ({
        identity, inputFingerprint, nodes: nodes.map(({ key }) => ({ key, action: 'created', nodeId: newNodeId() })),
      })),
    }))
    const services = create({
      registry, insertPlan, onDocumentCommit,
      canAccess: (domain, input) => policy.allowed && domain.id === canvasId
        && (input?.chain !== 'shots_compile' || input.intent.canvasId === canvasId),
      quote: getQuote,
      approved: () => policy.approved,
    })
    return { ...services, policy, getQuote, dispatch, insertPlan, onDocumentCommit }
  }

  it('列出七键，报价和查询均不派发，缺价与未获审批不占键', () => {
    const { chains, dispatch, policy } = setup()
    expect(chains.list().map(item => item.key)).toEqual([
      'screenplay', 'style', 'assets_extract', 'storyboard', 'shots_compile', 'review', 'watch',
    ])
    expect(chains.estimate(screenplay)).toEqual(quote)
    policy.priced = false
    expect(() => chains.estimate(screenplay)).toThrow('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
    expect(() => chains.run(screenplay)).toThrow('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
    policy.priced = true
    policy.approved = false
    expect(() => chains.run(screenplay)).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
    expect(chains.findByKey(scope, 'script')).toBeUndefined()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('运行中同域同键仅发一次，异参冲突，按种类隔离同 UUID 和同键', async () => {
    const pending = Promise.withResolvers<ChainCompletion>()
    const { chains, dispatch } = setup(() => pending.promise)
    const first = chains.run(screenplay)
    const replay = chains.run({ ...screenplay, intent: { target, instruction: screenplay.intent.instruction } })
    expect(replay).toEqual(first)
    expect(chains.findByKey(scope, 'script')).toEqual(first)
    expect(chains.outcome(first.id)).toBeUndefined()
    expect(() => chains.apply(first.id, all, origin)).toThrow('HUA_CHAIN_INVALID_INPUT')
    expect(() => chains.run({ ...screenplay, locale: 'en' })).toThrow('HUA_CHAIN_KEY_CONFLICT')
    expect(() => chains.run({ ...screenplay, intent: { target, instruction: '改稿' } })).toThrow('HUA_CHAIN_KEY_CONFLICT')
    expect(chains.findByKey(project, 'script')).toBeUndefined()
    const separate = chains.run({ ...screenplay, scope: project })
    expect(separate.id).not.toBe(first.id)
    expect(separate.jobId).not.toBe(first.jobId)
    expect(chains.findByKey(project, 'script')).toEqual(separate)
    pending.resolve(success(script))
    await vi.waitFor(() => { expect(chains.get(first.id).status).toBe('succeeded') })
    expect(chains.run(screenplay)).toEqual(chains.get(first.id))
    expect(chains.cancel(first.id)).toEqual(chains.get(first.id))
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('每次访问都复核授权，拒绝跨域和未绑定画布', async () => {
    const { chains, policy, dispatch } = setup()
    const foreign = { kind: 'project', id: newProjectId() } as const
    expect(() => chains.estimate({ ...screenplay, scope: foreign })).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => chains.run({ ...screenplay, scope: foreign })).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => chains.findByKey(foreign, 'script')).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => chains.run({ ...compile, scope: project, intent: { ...compile.intent, canvasId: newCanvasId() } })).toThrow('HUA_CHAIN_FORBIDDEN')
    const id = await completed(chains, screenplay, script)
    policy.allowed = false
    for (const read of [
      () => chains.run(screenplay), () => chains.findByKey(scope, 'script'), () => chains.get(id),
      () => chains.outcome(id), () => chains.cancel(id), () => chains.apply(id, all, origin),
    ]) expect(read).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('可访问两个域也不能跨域追加稿件或引用另一域的看片结果', async () => {
    const candidate = { chain: 'watch', observations: [] } as const
    const { chains, documents, dispatch } = setup(async () => success(candidate))
    const doc = documents.create(project, { kind: 'script', title: '项目稿', content: '正文', author: 'person' })
    const target = { kind: 'save', documentId: doc.id, expectedVersion: 1 } as const
    const save = { ...screenplay, intent: { ...screenplay.intent, target } }
    expect(() => chains.estimate(save)).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => chains.run(save)).toThrow('HUA_CHAIN_FORBIDDEN')
    const runId = await completed(chains, { ...watch, scope: project }, candidate)
    const review: ChainRequest<'review'> = {
      ...base, chain: 'review', idempotencyKey: 'review',
      intent: { storyboard: compile.intent.storyboard, shotIds: [shotId], subject: { kind: 'watch', runId } },
    }
    expect(() => chains.run(review)).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => chains.run({
      ...review, scope: project, intent: { ...review.intent, subject: { kind: 'plan', runId } },
    })).toThrow('HUA_CHAIN_INVALID_INPUT')
    expect(chains.findByKey(scope, 'review')).toBeUndefined()
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('同域保存目标类型不符时不报价、不派发，保留原稿和版本', () => {
    const { chains, documents, getQuote, dispatch } = setup()
    const source = documents.create(scope, { kind: 'script', title: '剧本', content: script.content, author: 'person' })
    for (const [chain, kind] of [
      ['screenplay', 'storyboard'], ['screenplay', 'text'], ['storyboard', 'script'], ['storyboard', 'text'],
    ] as const) {
      const doc = documents.create(scope, { kind, title: '目标', content: '原稿', author: 'person' })
      const target = { kind: 'save', documentId: doc.id, expectedVersion: 1 } as const
      const input: ChainRequest = chain === 'screenplay'
        ? { ...screenplay, intent: { ...screenplay.intent, target } }
        : { ...base, chain, idempotencyKey: 'board', intent: { script: { documentId: source.id, version: 1 }, assets: {}, target } }
      expect(() => chains.estimate(input)).toThrow('HUA_CHAIN_INVALID_INPUT')
      expect(() => chains.run(input)).toThrow('HUA_CHAIN_INVALID_INPUT')
      expect(chains.findByKey(scope, input.idempotencyKey)).toBeUndefined()
      expect(documents.read(doc.id)).toMatchObject({ document: { kind, currentVersion: 1 }, content: '原稿' })
    }
    expect(getQuote).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('未知运行明确报错，取消保留已发生用量，晚到候选不覆盖终态', async () => {
    const pending = Promise.withResolvers<ChainCompletion>()
    const { chains, dispatch } = setup((_input, context) => {
      context.progress(1, usage)
      return pending.promise
    })
    const missing = newChainRunId()
    expect(() => chains.get(missing)).toThrow('HUA_CHAIN_RUN_NOT_FOUND')
    expect(() => chains.outcome(missing)).toThrow('HUA_CHAIN_RUN_NOT_FOUND')
    const { id } = chains.run(watch)
    await vi.waitFor(() => { expect(chains.get(id).progress).toEqual({ completed: 1, total: 2 }) })
    const cancelled = chains.cancel(id)
    expect(cancelled.status).toBe('cancelled')
    expect(dispatch.mock.calls[0]?.[1].signal.aborted).toBe(true)
    pending.resolve(success({ chain: 'watch', observations: [] }))
    await pending.promise
    expect(chains.cancel(id)).toEqual(cancelled)
    expect(chains.outcome(id)).toMatchObject({ status: 'cancelled', usage, receipts: [] })
    expect(chains.outcome(id)).not.toHaveProperty('candidate')
  })

  it('只有原 PLY 运行能确认其稿件，普通入口可查询并核对唯一版本回执', async () => {
    const { chains, playbooks, documents, dispatch } = setup()
    const owner = brandString<PlaybookRunId>(uuidv7())
    const other = brandString<PlaybookRunId>(uuidv7())
    const { id } = playbooks.run(owner, screenplay)
    expect(chains.findByKey(scope, 'script')).toMatchObject({ id, application: 'playbook' })
    expect(() => chains.run(screenplay)).toThrow('HUA_CHAIN_KEY_CONFLICT')
    expect(() => playbooks.run(other, screenplay)).toThrow('HUA_CHAIN_KEY_CONFLICT')
    await vi.waitFor(() => { expect(chains.outcome(id)?.status).toBe('succeeded') })
    expect(() => chains.apply(id, all, origin)).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(() => playbooks.apply(other, id, origin)).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(documents.list(scope)).toHaveLength(0)
    const receipt = playbooks.apply(owner, id, origin)
    expect(receipt).toMatchObject({ kind: 'document', runId: id, version: 1 })
    expect(playbooks.apply(owner, id, origin)).toEqual(receipt)
    expect(() => chains.apply(id, all, origin)).toThrow('HUA_CHAIN_FORBIDDEN')
    expect(chains.outcome(id)?.receipts).toEqual([receipt])
    expect(documents.list(scope)).toHaveLength(1)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('失败运行只返回诊断和用量，不可采纳', async () => {
    const failure = {
      status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage,
      diagnostics: [{ code: 'format', message: '输出格式错误' }],
    } as const
    const { chains } = setup(async () => failure)
    const { id } = chains.run(screenplay)
    await vi.waitFor(() => { expect(chains.outcome(id)).toMatchObject(failure) })
    expect(() => chains.apply(id, all, origin)).toThrow('HUA_CHAIN_INVALID_INPUT')
  })

  it('文档整稿应用，恢复实际版本与分镜依据，风格返回档案修订号', async () => {
    let candidate: ChainCandidate = script
    const { chains, documents, styleProfiles } = setup(async () => success(candidate))
    const id = await completed(chains, screenplay, script)
    expect(() => chains.apply(id, { kind: 'asset', itemId }, origin)).toThrow('HUA_CHAIN_INVALID_INPUT')
    const receipt = chains.apply(id, all, origin)
    if (receipt.kind !== 'document') throw new Error('缺少剧本版本')
    expect(chains.apply(id, all, origin)).toEqual(receipt)
    expect(documents.list(scope)).toHaveLength(1)
    expect(documents.read(receipt.documentId).content).toBe(script.content)
    const revision = await completed(chains, {
      ...screenplay, idempotencyKey: 'rewrite',
      intent: { instruction: '重写', target: { kind: 'save', documentId: receipt.documentId, expectedVersion: 1 } },
    }, script)
    expect(chains.apply(revision, all, origin)).toMatchObject({ documentId: receipt.documentId, version: 2 })
    const source = { documentId: receipt.documentId, version: 2 }
    candidate = { chain: 'style', profile: { summary: '夜色', image: { prompt: '低照度' }, video: { prompt: '慢推' } } }
    const style = await completed(chains, { ...base, chain: 'style', idempotencyKey: 'style', intent: { script: source } }, candidate)
    const saved = chains.apply(style, all, origin)
    expect(saved).toEqual({ kind: 'style', runId: style, id: styleProfiles.read(scope)?.id, rev: 1 })
    expect(chains.apply(style, all, origin)).toEqual(saved)
    candidate = {
      chain: 'storyboard', content: '#shot 1 [sh_1001]\n靠岸', basisRefs: [source],
      shots: [{ shotId, body: '靠岸', durationSeconds: 4 }],
    }
    const board = await completed(chains, {
      ...base, chain: 'storyboard', idempotencyKey: 'board', intent: { script: source, assets: {}, target },
    }, candidate)
    const result = chains.apply(board, all, origin)
    if (result.kind !== 'document') throw new Error('缺少分镜版本')
    expect(documents.read(result.documentId)).toMatchObject({ document: { kind: 'storyboard' }, basisRefs: [source] })
  })

  it('上游变版后可查看原候选，拒绝新建和覆盖人工修订', async () => {
    const { chains, documents } = setup(async input => {
      if (input.chain !== 'screenplay') throw new Error('需要剧本')
      return success({ ...script, basisRefs: input.intent.source ? [input.intent.source] : [] })
    })
    const doc = documents.create(scope, { kind: 'script', title: '原稿', content: '原文', author: 'person' })
    const source = { documentId: doc.id, version: 1 }
    const candidate = { ...script, basisRefs: [source] }
    const create = await completed(chains, { ...screenplay, intent: { ...screenplay.intent, source } }, candidate)
    const save = await completed(chains, {
      ...screenplay, idempotencyKey: 'append',
      intent: { instruction: '改写', target: { kind: 'save', documentId: doc.id, expectedVersion: 1 } },
    }, script)
    documents.save(doc.id, '人工修改', { expectedVersion: 1, author: 'person' })
    expect(() => chains.apply(create, all, origin)).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(() => chains.apply(save, all, origin)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
    expect(chains.outcome(create)).toMatchObject({ candidate, receipts: [] })
    expect(documents.list(scope)).toHaveLength(1)
    expect(documents.read(doc.id).content).toBe('人工修改')
  })

  it('文档提交通知同步重入只创建一份剧本，完成后重放原回执', async () => {
    const { chains, documents, onDocumentCommit } = setup()
    const id = await completed(chains, screenplay, script)
    onDocumentCommit.mockImplementationOnce(() => { chains.apply(id, all, origin) })
    const receipt = chains.apply(id, all, origin)
    const docs = documents.list(scope)
    expect(docs).toHaveLength(1)
    expect(onDocumentCommit.mock.results).toMatchObject([{ type: 'throw', value: { code: 'HUA_CHAIN_WRITE_CONFLICT' } }])
    expect(receipt).toMatchObject({ kind: 'document', documentId: docs[0]?.id, version: 1 })
    expect(chains.apply(id, all, origin)).toEqual(receipt)
    expect(chains.outcome(id)?.receipts).toEqual([receipt])
    expect(documents.list(scope)).toEqual(docs)
  })

  async function extractedAssets() {
    const candidate: ChainCandidate = {
      chain: 'assets_extract', items: [
        { itemId, evidence: '小船', input: { type: 'prop', name: '小船', createOnly: true } },
        { itemId: otherId, evidence: '渡口', input: { type: 'scene', name: '渡口', createOnly: true } },
      ],
    }
    const { chains, storyAssets, documents } = setup(async () => success(candidate))
    const doc = documents.create(scope, { kind: 'script', title: '渡口', content: script.content, author: 'person' })
    const id = await completed(chains, {
      ...base, chain: 'assets_extract', idempotencyKey: 'assets',
      intent: { script: { documentId: doc.id, version: 1 }, assets: {} },
    }, candidate)
    return { chains, storyAssets, id }
  }

  it('资产每次只采纳一项，按项重放并返回 AST 实际分配的引用键', async () => {
    const { chains, storyAssets, id } = await extractedAssets()
    expect(() => chains.apply(id, all, origin)).toThrow('HUA_CHAIN_INVALID_INPUT')
    expect(() => chains.apply(id, { kind: 'asset', itemId: brandString<AssetCandidateId>('missing') }, origin)).toThrow('HUA_CHAIN_INVALID_INPUT')
    const one = chains.apply(id, { kind: 'asset', itemId }, origin)
    expect(chains.apply(id, { kind: 'asset', itemId }, origin)).toEqual(one)
    const stored = storyAssets.list(scope)
    expect(stored).toHaveLength(1)
    expect(one).toMatchObject({ kind: 'asset', itemId, assetId: stored[0]?.id, refKey: stored[0]?.refKey })
    const two = chains.apply(id, { kind: 'asset', itemId: otherId }, origin)
    expect(storyAssets.list(scope)).toHaveLength(2)
    expect(chains.outcome(id)?.receipts).toEqual([one, two])
  })

  it('采纳资产期间同步采纳另一项，两份回执均保留且可重放', async () => {
    const { chains, storyAssets, id } = await extractedAssets()
    const first = { kind: 'asset', itemId } as const
    const second = { kind: 'asset', itemId: otherId } as const
    const upsert = storyAssets.upsert.bind(storyAssets)
    const writes = vi.spyOn(storyAssets, 'upsert').mockImplementationOnce((...args) => {
      const asset = upsert(...args)
      expect(() => chains.apply(id, first, origin)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
      const nested = chains.apply(id, second, origin)
      expect(chains.outcome(id)?.receipts).toEqual([nested])
      return asset
    })
    const one = chains.apply(id, first, origin)
    const two = chains.apply(id, second, origin)
    expect(chains.outcome(id)?.receipts).toEqual([two, one])
    expect(chains.apply(id, first, origin)).toEqual(one)
    expect(writes).toHaveBeenCalledTimes(2)
  })

  it('目标明确拒绝后不留回执，消除冲突可重试同项', async () => {
    const { chains, storyAssets, id } = await extractedAssets()
    const existing = storyAssets.upsert(scope, { type: 'prop', name: '小船' }, origin)
    const first = { kind: 'asset', itemId } as const
    expect(() => chains.apply(id, first, origin)).toThrow('HUA_ASSET_CONFLICT')
    expect(chains.outcome(id)?.receipts).toEqual([])
    storyAssets.delete(existing.id)
    const receipt = chains.apply(id, first, origin)
    expect(chains.outcome(id)?.receipts).toEqual([receipt])
  })

  it('含阻塞项的计划可读且零写入，完整计划只插入一次', async () => {
    const { chains, insertPlan, documents } = setup(async input => {
      if (input.chain !== 'shots_compile') throw new Error('需要分镜计划')
      return success(plan(input, input.idempotencyKey === 'compile'))
    })
    const doc = documents.create(scope, { kind: 'storyboard', title: '分镜', content: '靠岸', author: 'person' })
    const request = { ...compile, intent: { ...compile.intent, storyboard: { documentId: doc.id, version: 1 } } }
    const first = await completed(chains, request, plan(request, true))
    expect(() => chains.apply(first, all, origin)).toThrow('HUA_CHAIN_PLAN_BLOCKED')
    expect(chains.outcome(first)?.receipts).toEqual([])
    expect(insertPlan).not.toHaveBeenCalled()
    const second = await completed(chains, { ...request, idempotencyKey: 'retry' }, plan(request, false))
    const receipt = chains.apply(second, all, origin)
    expect(receipt).toMatchObject({ kind: 'plan', result: { canvasId, items: [{ nodes: [{ action: 'created' }] }] } })
    expect(chains.apply(second, all, origin)).toEqual(receipt)
    expect(insertPlan).toHaveBeenCalledOnce()
  })

  it('看片按区间返回观察，审阅按镜号列出未知项，两类报告都只读', async () => {
    const observations = watch.intent.segments.map(segment => ({
      ...segment, observation: '船', matches: ['船'], differences: [], unknowns: [],
    }))
    const watched: ChainCandidate = { chain: 'watch', observations }
    const reviewed: ChainCandidate = {
      chain: 'review', shots: [{ shotId, evidence: '船', deviations: [], suggestions: [], unknowns: ['声音'] }],
    }
    const { chains } = setup(async input => success(input.chain === 'watch' ? watched : reviewed))
    const watchId = await completed(chains, watch, watched)
    const reviewId = await completed(chains, {
      ...base, chain: 'review', idempotencyKey: 'review',
      intent: { storyboard: compile.intent.storyboard, shotIds: [shotId], subject: { kind: 'watch', runId: watchId } },
    }, reviewed)
    for (const id of [watchId, reviewId]) {
      expect(chains.get(id).application).toBe('none')
      expect(() => chains.apply(id, all, origin)).toThrow('HUA_CHAIN_FORBIDDEN')
    }
  })
}

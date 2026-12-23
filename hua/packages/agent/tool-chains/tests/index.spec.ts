import { brandString } from '@deepseek-ai/dsh-brand'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { ChainRunId, PlaybookRunId } from '@hua/chains'
import { newMediaObjectId, newNodeId, newProjectId, uuidv7 } from '@hua/ids'
import { recordUsage } from '@hua/usage'
import { assert, describe, expect, it, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
import * as toolChains from '../src/index.ts'
import {
  assetCandidateId, createChainToolHost, makeInsertResult, makePlanGraph, modelKey, route, shotId,
} from './fixture.ts'

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
}

describe('@hua/tool-chains', () => {
  it('仅装配共享 Chains 时只注册目录、读取、应用与取消工具', async () => {
    const withoutChains = await createChainToolHost({ mountChains: false })
    const dormant = await withoutChains.openAgent('without-chains')
    expect(withoutChains.ctx.tools.getAll(dormant).map(tool => tool.name)).toEqual([])

    withoutChains.ctx.provide('chains', withoutChains.chains)
    await vi.waitFor(() => {
      expect(withoutChains.ctx.tools.getAll(dormant).map(tool => tool.name).sort()).toEqual([
        'chain_apply', 'chain_cancel', 'chain_list', 'chain_read',
      ])
    })
  })

  it('lists unavailable chains and rejects scope overrides', async () => {
    const { ctx, openAgent, invoke } = await createChainToolHost({
      unavailable: { watch: 'HUA_CHAIN_MODEL_UNAVAILABLE' },
    })
    const agent = await openAgent('catalog')
    const canvas = ctx.canvas.create({ title: '目录画布' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)

    const listed = await invoke(agent, 'chain_list', {})
    expect(listed).toMatchObject({
      isError: false,
      meta: { schema: 'hua.chain.catalog.v1', version: 1 },
      value: {
        chains: [
          { key: 'screenplay', resultKind: 'script', available: true },
          { key: 'style', resultKind: 'style', available: true },
          { key: 'assets_extract', resultKind: 'assets', available: true },
          { key: 'storyboard', resultKind: 'storyboard', available: true },
          { key: 'shots_compile', resultKind: 'plan', available: true },
          { key: 'review', resultKind: 'report', available: true },
          { key: 'watch', resultKind: 'report', available: false, reason: 'HUA_CHAIN_MODEL_UNAVAILABLE' },
        ],
      },
    })
    const catalogTokens = estimateMessage(createToolResultMessage({
      callId: ToolCallId('catalog'),
      content: listed.content,
      isError: false,
    }))
    expect(catalogTokens).toBeLessThanOrEqual(300)

    const extra = await invoke(agent, 'chain_list', { scope: { kind: 'canvas', id: canvas.id } })
    expect(extra).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } } })
  })

  it('本地工具只能编译当前画布已存的分镜，读回计划与阻塞项，禁止借草稿补写', async () => {
    const { ctx, documents, openAgent, invoke, startJob } = await createChainToolHost({ local: true })
    const agent = await openAgent('local-plan')
    expect(ctx.tools.getAll(agent).map(tool => tool.name).sort()).toEqual([
      'chain_apply', 'chain_cancel', 'chain_compile', 'chain_list', 'chain_read', 'chain_run',
    ])
    expect(ctx.huaTools.get('chain_list', agent)).toMatchObject({ kind: 'instant', sideEffect: 'read' })
    expect(ctx.huaTools.get('chain_run', agent)).toMatchObject({ kind: 'job', sideEffect: 'spend' })
    expect(ctx.huaTools.get('chain_compile', agent)).toMatchObject({ kind: 'instant', sideEffect: 'draft' })
    expect(ctx.huaTools.get('chain_read', agent)).toMatchObject({ kind: 'instant', sideEffect: 'read' })
    expect(ctx.huaTools.get('chain_apply', agent)).toMatchObject({ kind: 'instant', sideEffect: 'draft' })
    expect(ctx.huaTools.get('chain_cancel', agent)).toMatchObject({ kind: 'instant', sideEffect: 'draft' })

    const canvas = ctx.canvas.create({ title: '预览' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    const doc = documents.create({ kind: 'canvas', id: canvas.id }, {
      title: '渡口', kind: 'storyboard', author: 'person',
      content: '#shot 1 [sh_aaaa]\nduration: 4s\n---\n@char_lin 走向岸边',
    })
    const input = {
      locale: 'zh-Hans',
      intent: {
        storyboard: { documentId: doc.id, version: 1 }, shotIds: ['sh_aaaa'],
        assets: { includeImages: true }, video: { model: 'video', params: {} },
      },
    }
    const preview = await invoke(agent, 'chain_compile', input)
    const run = ctx.chains.findByKey({ kind: 'canvas', id: canvas.id }, 'local-plan:chain_compile-1')
    if (!run) throw new Error('未登记预览')
    expect(preview).toMatchObject({
      isError: false, value: { runId: run.id, planId: ctx.chainStore.planId(run.id), shotCount: 1, blockedShotIds: ['sh_aaaa'] },
    })
    expect(await invoke(agent, 'chain_read', { runId: run.id })).toMatchObject({
      isError: false, value: { usage: { amount: 0 } },
    })
    expect(await invoke(agent, 'chain_compile', { ...input, chain: 'screenplay' })).toMatchObject({ isError: true })
    expect(await invoke(agent, 'chain_compile', { ...input, intent: { ...input.intent, rewrite: true } })).toMatchObject({ isError: true })
    const approve = vi.spyOn(ctx.approval, 'request')
    expect(await invoke(agent, 'chain_run', { ...input, chain: 'shots_compile', idempotencyKey: 'unpriced' }))
      .toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } } })
    expect(approve).not.toHaveBeenCalled()
    expect(startJob).not.toHaveBeenCalled()
  })

  const paidOptions = { local: 'priced', sessionBudget: { USD: 0, CNY: 0.528 } } as const

  async function paidPlan() {
    const { ctx, documents, openAgent, invoke, startJob } = await createChainToolHost(paidOptions)
    const agent = await openAgent('paid-plan')
    const canvas = ctx.canvas.create({ title: '补写' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    const doc = documents.create({ kind: 'canvas', id: canvas.id }, {
      title: '渡口', kind: 'storyboard', author: 'person', content: '#shot 1 [sh_aaaa]\nduration: 4s\n---\n渡口',
    })
    const request = {
      chain: 'shots_compile', locale: 'zh-Hans', idempotencyKey: 'paid',
      intent: {
        storyboard: { documentId: doc.id, version: 1 }, shotIds: ['sh_aaaa'],
        assets: { includeImages: true }, video: { model: 'video', params: {} },
      },
    }
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({ provider: route.provider, id: route.model, name: '录制' })
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true)
    return { ctx, documents, invoke, startJob, agent, canvas, request }
  }

  it('同一份分镜的模型补写单独报价，拒批零派发，批准后走已绑定的七链 job', async () => {
    const { ctx, invoke, startJob, agent, canvas, request } = await paidPlan()
    const approve = vi.spyOn(ctx.approval, 'request').mockResolvedValueOnce('rejected').mockResolvedValue('allowed-once')
    const reply = Promise.withResolvers<undefined>()
    const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* () {
      await reply.promise
      const text = 'duration: 4s\n---\n晨雾中的渡口'
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const run = vi.spyOn(ctx.chainJobs, 'run')
    expect(await invoke(agent, 'chain_run', request)).toMatchObject({ isError: true })
    expect(approve).toHaveBeenCalledOnce()
    expect(run).not.toHaveBeenCalled()
    expect(await invoke(agent, 'chain_run', request)).toMatchObject({
      isError: false, value: { chain: 'shots_compile', estimate: { amount: 0.528, currency: 'CNY' } },
    })
    await vi.waitFor(() => { expect(stream).toHaveBeenCalledOnce() })
    expect(ctx.huaUsage.summary({ sessionId: agent.session.id }).groups).toEqual([])
    expect(await invoke(agent, 'chain_run', { ...request, idempotencyKey: 'next' })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
    })
    expect(approve).toHaveBeenCalledTimes(2)
    expect(stream).toHaveBeenCalledOnce()
    reply.resolve(undefined)
    expect(run).toHaveBeenCalledOnce()
    expect(startJob).toHaveBeenCalledOnce()
    await vi.waitFor(() => {
      const paid = ctx.chains.findByKey({ kind: 'canvas', id: canvas.id }, 'paid')
      expect(paid && ctx.chains.outcome(paid.id)).toMatchObject({
        status: 'succeeded', usage: { metrics: { calls: 1 } }, candidate: { chain: 'shots_compile' },
      })
    })
    expect(stream).toHaveBeenCalledOnce()
    expect(ctx.huaUsage.summary({ sessionId: agent.session.id }).groups).toMatchObject([{ costRef: 0.00028, calls: 1 }])
    const evaluate = (amount: number) => ctx.huaPolicy.evaluate(agent.session, 'chain_run', { amount, currency: 'CNY', metrics: {} })
    expect(evaluate(0.52772).kind).toBe('require_approval')
    expect(evaluate(0.527721).kind).toBe('deny_budget')
  })

  it.each([false, true])('收到用量后重启只结算一次，超预算不再派发（已入账 %s）', async recorded => {
    const { ctx, documents, invoke, agent, canvas, request } = await paidPlan()
    const sessionId = agent.session.id
    vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
    const received = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* () {
      yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 10 } }
      yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20 } }
      received.resolve(undefined)
      await finish.promise
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    expect(await invoke(agent, 'chain_run', request)).toMatchObject({ isError: false })
    await received.promise
    const run = ctx.chains.findByKey({ kind: 'canvas', id: canvas.id }, request.idempotencyKey)!
    expect(ctx.chainStore.get(run.id).usage).toMatchObject({ amount: 0.00028, metrics: { unknownCalls: 0 } })
    expect(ctx.huaUsage.summary({ sessionId }).groups).toEqual([])
    if (recorded) {
      recordUsage(ctx, {
        callRef: `chain:${run.id}:0:1`, operation: 'llm', sessionId, costRef: 0.00028,
        currency: 'CNY', source: 'byok', modelKey: 'mock/recorded', metric: 'token', quantity: 80, latencyMs: 1, outcome: 'succeeded',
      })
    }
    const database = ctx.huaDb.backup()
    finish.resolve(undefined)
    const restored = await createChainToolHost({ ...paidOptions, restore: { database, documents } })
    const host = restored.ctx
    const next = await restored.openAgent(sessionId)
    expect(host.chainJobs.get(run.id).status).toBe('interrupted')
    vi.spyOn(host.llm, 'resolveModelInfo').mockResolvedValue({ provider: route.provider, id: route.model, name: '录制' })
    const approve = vi.spyOn(host.approval, 'request').mockResolvedValue('allowed-once')
    const stream = vi.spyOn(host.llm, 'stream')
    expect(await restored.invoke(next, 'chain_run', { ...request, idempotencyKey: 'next' })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
    })
    expect(approve).not.toHaveBeenCalled()
    expect(restored.startJob).not.toHaveBeenCalled()
    expect(stream).not.toHaveBeenCalled()
    expect(host.huaPolicy.evaluate(next.session, 'chain_run', { amount: 0.52772, currency: 'CNY', metrics: {} }).kind)
      .toBe('require_approval')
    expect(host.huaUsage.breakdown({ sessionId }).rows).toMatchObject([{
      modelKey: 'mock/recorded', calls: 1, quantity: 80, costRef: 0.00028,
      succeeded: recorded ? 1 : 0, unknown: recorded ? 0 : 1,
    }])
    expect(host.chainStore.get(run.id).pending).toBeUndefined()
  })

  it('运行中已入账的分笔费用只计一次，取消释放余款，未决调用保留余款', async () => {
    const { ctx, openAgent } = await createChainToolHost({ local: 'priced', sessionBudget: { USD: 0, CNY: 1 } })
    const { session } = await openAgent('partial')
    const { id } = ctx.canvas.create({ title: '在途链' })
    const reserve = (key: string) => ctx.chainStore.reserve({
      request: {
        chain: 'screenplay', locale: 'zh-Hans', scope: { kind: 'canvas', id }, idempotencyKey: key,
        intent: { instruction: '开场', target: { kind: 'create', title: '湖' } },
      },
      initiator: { author: 'person' }, packDigest: 'digest',
    }, session.id, 'CNY', 0.6).run
    const evaluate = (amount: number) => ctx.huaPolicy.evaluate(session, 'chain_run', { amount, currency: 'CNY', metrics: {} }).kind
    const first = reserve('first')
    recordUsage(ctx, {
      callRef: `chain:${first.id}:0:1`, operation: 'llm', sessionId: session.id, costRef: 0.2,
      currency: 'CNY', source: 'byok', modelKey: 'mock', metric: 'token', quantity: 10, latencyMs: 1, outcome: 'succeeded',
    })
    expect(evaluate(0.4)).toBe('require_approval')
    expect(evaluate(0.400001)).toBe('deny_budget')
    ctx.chainJobs.cancel(first.id)
    expect(evaluate(0.8)).toBe('require_approval')
    const second = reserve('second')
    ctx.chainStore.progress(second.id, 0, { amount: 0, currency: 'CNY', metrics: { unknownCalls: 1 } })
    ctx.chainStore.trySettle(second.id, 'interrupted')
    expect(evaluate(0.2)).toBe('require_approval')
    expect(evaluate(0.200001)).toBe('deny_budget')

    // 旧快照只有累计金额，其他运行已入账的 0.2 不能抵扣本次费用。
    const third = reserve('third')
    ctx.chainStore.progress(third.id, 0, { amount: 0.1, currency: 'CNY', metrics: { unknownCalls: 0 } })
    ctx.chainStore.trySettle(third.id, 'interrupted')
    expect(evaluate(0.1)).toBe('require_approval')
    expect(evaluate(0.100001)).toBe('deny_budget')
  })

  it('blocks chain_run with zero service calls on rejection, budget exceeded, missing approval, missing quote, and drift', async () => {
    const request = {
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'k-reject',
      intent: { instruction: '雨夜重逢', target: { kind: 'create', title: '第一集' } },
    }

    // 1. User rejects approval -> zero ctx.chains.run calls
    const rejectedEnv = await createChainToolHost()
    const rejectedAgent = await rejectedEnv.openAgent('reject')
    const rejectedCanvas = rejectedEnv.ctx.canvas.create({ title: '拒批画布' })
    rejectedEnv.ctx.canvas.bindSession(rejectedCanvas.id, rejectedAgent.session.id)
    const runSpy = vi.spyOn(rejectedEnv.chains, 'run')
    const approveSpy = vi.spyOn(rejectedEnv.ctx.approval, 'request').mockResolvedValue('rejected')
    const denied = await rejectedEnv.invoke(rejectedAgent, 'chain_run', request)
    expect(denied).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_APPROVAL_DENIED' } } })
    expect(approveSpy).toHaveBeenCalledOnce()
    expect(runSpy).not.toHaveBeenCalled()

    // 2. Session budget exceeded -> zero approval calls and zero ctx.chains.run calls
    const budgetEnv = await createChainToolHost({ sessionBudget: { USD: 0.1, CNY: 0 } })
    const budgetAgent = await budgetEnv.openAgent('budget')
    const budgetCanvas = budgetEnv.ctx.canvas.create({ title: '超预算画布' })
    budgetEnv.ctx.canvas.bindSession(budgetCanvas.id, budgetAgent.session.id)
    const budgetRun = vi.spyOn(budgetEnv.chains, 'run')
    const budgetApprove = vi.spyOn(budgetEnv.ctx.approval, 'request')
    const overBudget = await budgetEnv.invoke(budgetAgent, 'chain_run', request)
    expect(overBudget).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
    expect(budgetApprove).not.toHaveBeenCalled()
    expect(budgetRun).not.toHaveBeenCalled()

    // 3. Missing approval service -> HUA_SPEND_NOT_APPROVED and zero run calls
    const noApprovalEnv = await createChainToolHost({ missingApproval: true })
    const noApprovalAgent = await noApprovalEnv.openAgent('no-approval')
    const noApprovalCanvas = noApprovalEnv.ctx.canvas.create({ title: '无审批画布' })
    noApprovalEnv.ctx.canvas.bindSession(noApprovalCanvas.id, noApprovalAgent.session.id)
    const noApprovalRun = vi.spyOn(noApprovalEnv.chains, 'run')
    expect(await noApprovalEnv.invoke(noApprovalAgent, 'chain_run', request)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
    expect(noApprovalRun).not.toHaveBeenCalled()

    // 4. Estimate unavailable -> fails loud with HUA_CHAIN_ESTIMATE_UNAVAILABLE, zero approval and zero run
    const noQuoteEnv = await createChainToolHost({ quote: () => undefined })
    const noQuoteAgent = await noQuoteEnv.openAgent('no-quote')
    const noQuoteCanvas = noQuoteEnv.ctx.canvas.create({ title: '缺报价画布' })
    noQuoteEnv.ctx.canvas.bindSession(noQuoteCanvas.id, noQuoteAgent.session.id)
    const noQuoteRun = vi.spyOn(noQuoteEnv.chains, 'run')
    const noQuoteApprove = vi.spyOn(noQuoteEnv.ctx.approval, 'request')
    expect(await noQuoteEnv.invoke(noQuoteAgent, 'chain_run', request)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' } },
    })
    expect(noQuoteApprove).not.toHaveBeenCalled()
    expect(noQuoteRun).not.toHaveBeenCalled()

    // 5. Price or quotaSource drifts during approval wait -> HUA_SPEND_NOT_APPROVED and zero run calls
    let amount = 0.25
    let source: 'byok' | 'cloud' = 'byok'
    const driftEnv = await createChainToolHost({
      quote: () => ({ currency: 'USD', amount, metrics: { units: 1 } }),
      quotaSource: () => source,
    })
    const driftAgent = await driftEnv.openAgent('drift')
    const driftCanvas = driftEnv.ctx.canvas.create({ title: '漂移画布' })
    driftEnv.ctx.canvas.bindSession(driftCanvas.id, driftAgent.session.id)
    const driftRun = vi.spyOn(driftEnv.chains, 'run')
    vi.spyOn(driftEnv.ctx.approval, 'request').mockImplementation(async () => {
      amount = 0.4
      source = 'cloud'
      return 'allowed-once'
    })
    expect(await driftEnv.invoke(driftAgent, 'chain_run', request)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
    expect(driftRun).not.toHaveBeenCalled()
  })

  it('discloses watch media IDs and time ranges before approval and separates draft apply/cancel from paid spend', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { ctx, chains, documents, storyAssets, insertPlan, openAgent, invoke } = await createChainToolHost({
      sessionBudget: { USD: 5, CNY: 50 },
      executors: {
        style: async (_request, execution) => {
          await new Promise<void>(resolve => {
            if (execution.signal.aborted) { resolve(); return }
            execution.signal.addEventListener('abort', () => { resolve() }, { once: true })
            void gate.promise.then(() => { resolve() })
          })
          return { status: 'cancelled', usage: { currency: 'USD', amount: 0, metrics: {} }, diagnostics: [] }
        },
      },
    })
    const agent = await openAgent('watch-and-draft')
    const canvas = ctx.canvas.create({ title: '区分副作用' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    const mediaA = newMediaObjectId()
    const mediaB = newMediaObjectId()

    const askedReasons: string[] = []
    const approveSpy = vi.spyOn(ctx.approval, 'request').mockImplementation(async req => {
      askedReasons.push(req.reason ?? '')
      return 'allowed-once'
    })

    // Watch chain approval reason explicitly lists every mediaId and [fromMs-toMs ms] interval
    const watchRun = await invoke(agent, 'chain_run', {
      chain: 'watch',
      locale: 'zh-Hans',
      idempotencyKey: 'watch-1',
      intent: {
        segments: [
          { mediaId: mediaA, fromMs: 0, toMs: 4000 },
          { mediaId: mediaB, fromMs: 4000, toMs: 9500 },
        ],
      },
    })
    expect(watchRun).toMatchObject({
      isError: false,
      meta: {
        schema: 'hua.chain.run.v1',
        chain: 'watch',
        watchSegments: [
          { mediaId: mediaA, fromMs: 0, toMs: 4000 },
          { mediaId: mediaB, fromMs: 4000, toMs: 9500 },
        ],
      },
    })
    expect(askedReasons[0]).toContain(`${mediaA}[0-4000ms]`)
    expect(askedReasons[0]).toContain(`${mediaB}[4000-9500ms]`)
    await flushMicrotasks()

    // Applying a report chain is forbidden without hitting spend approval
    approveSpy.mockClear()
    const watchRunId = (watchRun.value as { runId: string }).runId
    expect(await invoke(agent, 'chain_apply', { runId: watchRunId })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } },
    })
    expect(approveSpy).not.toHaveBeenCalled()

    // Start a running style chain and cancel it locally (draft sideEffect -> zero approval prompt)
    const styleRun = await invoke(agent, 'chain_run', {
      chain: 'style',
      locale: 'zh-Hans',
      idempotencyKey: 'style-cancel-1',
      intent: { description: '霓虹赛博' },
    })
    expect(styleRun.isError).toBe(false)
    const styleRunId = (styleRun.value as { runId: string }).runId
    approveSpy.mockClear()
    const cancelled = await invoke(agent, 'chain_cancel', { runId: styleRunId })
    expect(cancelled).toMatchObject({
      isError: false,
      value: { runId: styleRunId, chain: 'style', status: 'cancelled' },
      meta: { schema: 'hua.chain.cancel.v1', version: 1, runId: styleRunId, status: 'cancelled' },
    })
    expect(approveSpy).not.toHaveBeenCalled()
    gate.resolve(undefined)

    // Run assets_extract and apply one item locally (draft sideEffect -> zero approval prompt, no re-run)
    const script = documents.create({ kind: 'canvas', id: canvas.id }, {
      kind: 'script', title: '剧本', content: '林雾走进霓虹巷口。', author: 'person',
    })
    const assetsRun = await invoke(agent, 'chain_run', {
      chain: 'assets_extract',
      locale: 'zh-Hans',
      idempotencyKey: 'assets-1',
      intent: { script: { documentId: script.id, version: 1 }, assets: {} },
    })
    expect(assetsRun.isError).toBe(false)
    await flushMicrotasks()
    const assetsRunId = (assetsRun.value as { runId: string }).runId

    const runSpy = vi.spyOn(chains, 'run')
    approveSpy.mockClear()
    expect(await invoke(agent, 'chain_apply', { runId: assetsRunId })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } },
    })
    const appliedAsset = await invoke(agent, 'chain_apply', { runId: assetsRunId, itemId: 'cand-1' })
    expect(appliedAsset).toMatchObject({
      isError: false,
      value: {
        runId: assetsRunId,
        chain: 'assets_extract',
        receipt: { kind: 'asset', itemId: 'cand-1' },
      },
      meta: { schema: 'hua.chain.apply.v1', version: 1, runId: assetsRunId },
    })
    expect(storyAssets.list({ kind: 'canvas', id: canvas.id })).toHaveLength(1)
    expect(approveSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()

    // Run shots_compile and apply locally -> returns plan receipt + skipped nodes + orphanNodeIds
    const board = documents.create({ kind: 'canvas', id: canvas.id }, {
      kind: 'storyboard', title: '分镜', content: 's01\ns02', author: 'person',
    })
    const planRun = await invoke(agent, 'chain_run', {
      chain: 'shots_compile',
      locale: 'zh-Hans',
      idempotencyKey: 'plan-1',
      intent: {
        storyboard: { documentId: board.id, version: 1 },
        shotIds: [shotId('s01'), shotId('s02')],
        assets: {},
        video: { model: modelKey('volcengine/seedance-2.0'), params: {} },
      },
    })
    expect(planRun.isError).toBe(false)
    await flushMicrotasks()
    const planRunId = (planRun.value as { runId: string }).runId
    approveSpy.mockClear()
    const appliedPlan = await invoke(agent, 'chain_apply', { runId: planRunId })
    expect(appliedPlan).toMatchObject({
      isError: false,
      value: {
        runId: planRunId,
        chain: 'shots_compile',
        skipped: {
          skippedNodes: [{ shotId: 's02', action: 'skipped', skipReason: 'prompt_edited', staleOutput: true }],
        },
      },
      meta: { schema: 'hua.chain.apply.v1', version: 1, runId: planRunId },
    })
    expect((appliedPlan.value as { skipped: { orphanNodeIds: string[] } }).skipped.orphanNodeIds).toHaveLength(1)
    expect(insertPlan).toHaveBeenCalledOnce()
    expect(approveSpy).not.toHaveBeenCalled()

    // 带分集归属的计划：审批目标写明分区，应用摘要与回执给出分区节点
    const episodeId = { scriptId: uuidv7(), episode: 2 }
    const sectionNodeId = newNodeId()
    insertPlan.mockImplementation((canvasId, graph) => ({ ...makeInsertResult(canvasId, graph), sectionNodeId }))
    const episodeIntent = {
      storyboard: { documentId: board.id, version: 1 }, shotIds: [shotId('s01'), shotId('s02')], assets: {},
      video: { model: modelKey('volcengine/seedance-2.0'), params: {} }, episodeId,
    }
    const header = { chain: 'shots_compile', locale: 'zh-Hans' }
    askedReasons.length = 0
    const episodeRun = await invoke(agent, 'chain_run', { ...header, idempotencyKey: 'plan-episode', intent: episodeIntent })
    expect(episodeRun.isError).toBe(false)
    expect(askedReasons.join()).toContain('第 2 集分镜视频分区')
    await flushMicrotasks()
    const applied = await invoke(agent, 'chain_apply', { runId: (episodeRun.value as { runId: string }).runId })
    expect(applied).toMatchObject({ isError: false, value: { receipt: { result: { sectionNodeId } } } })
    expect(JSON.stringify(applied.content)).toContain(`分镜视频分区 ${sectionNodeId}`)
    expect(await invoke(agent, 'chain_run', {
      ...header, idempotencyKey: 'plan-invalid', intent: { ...episodeIntent, episodeId: { ...episodeId, episode: 0 } },
    })).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } } })
  })

  it('enforces cross-scope, cross-canvas, unbound-session, and playbook-run boundaries', async () => {
    const { ctx, chains, playbooks, documents, openAgent, invoke } = await createChainToolHost()
    const unbound = await openAgent('unbound')
    expect(await invoke(unbound, 'chain_list', {})).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } },
    })

    const projectA = newProjectId()
    const canvasA1 = ctx.canvas.create({ title: '项目A-画布1', projectId: projectA })
    const canvasA2 = ctx.canvas.create({ title: '项目A-画布2', projectId: projectA })
    const canvasB = ctx.canvas.create({ title: '独立画布B' })

    const agentA1 = await openAgent('agent-a1')
    const agentA2 = await openAgent('agent-a2')
    const agentB = await openAgent('agent-b')
    ctx.canvas.bindSession(canvasA1.id, agentA1.session.id)
    ctx.canvas.bindSession(canvasA2.id, agentA2.session.id)
    ctx.canvas.bindSession(canvasB.id, agentB.session.id)

    const approveSpy = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
    const runSpy = vi.spyOn(chains, 'run')

    // Cross-canvas shots_compile is rejected before approval
    const boardA = documents.create({ kind: 'project', id: projectA }, {
      kind: 'storyboard', title: 'A分镜', content: 's01', author: 'person',
    })
    const crossCanvasRun = await invoke(agentA1, 'chain_run', {
      chain: 'shots_compile',
      locale: 'zh-Hans',
      idempotencyKey: 'cross-canvas',
      intent: {
        storyboard: { documentId: boardA.id, version: 1 },
        shotIds: [shotId('s01')],
        assets: {},
        canvasId: canvasA2.id,
        video: { model: modelKey('volcengine/seedance-2.0'), params: {} },
      },
    })
    expect(crossCanvasRun).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } } })
    expect(approveSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()

    // Legitimate shots_compile on canvasA1
    const okPlan = await invoke(agentA1, 'chain_run', {
      chain: 'shots_compile',
      locale: 'zh-Hans',
      idempotencyKey: 'ok-plan-a1',
      intent: {
        storyboard: { documentId: boardA.id, version: 1 },
        shotIds: [shotId('s01')],
        assets: {},
        canvasId: canvasA1.id,
        video: { model: modelKey('volcengine/seedance-2.0'), params: {} },
      },
    })
    expect(okPlan.isError).toBe(false)
    await flushMicrotasks()
    const planRunId = (okPlan.value as { runId: string }).runId

    // Agent in another scope (canvasB) cannot read, apply, or cancel projectA's run
    for (const tool of ['chain_read', 'chain_apply', 'chain_cancel'] as const) {
      const denied = await invoke(agentB, tool, { runId: planRunId })
      expect(denied).toMatchObject({ isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } } })
      expect(JSON.stringify(denied)).not.toContain('s01')
    }

    // Agent on canvasA2 (same project, different canvas) can read, but cannot apply canvasA1's compiled plan
    const sameProjectRead = await invoke(agentA2, 'chain_read', { runId: planRunId })
    expect(sameProjectRead.isError).toBe(false)
    expect(await invoke(agentA2, 'chain_apply', { runId: planRunId })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } },
    })

    // Playbook-owned run cannot be directly applied through chain_apply
    const pbRun = playbooks.run(brandString<PlaybookRunId>('pb-1'), {
      scope: { kind: 'project', id: projectA },
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'pb-script',
      intent: { instruction: '工作台剧本', target: { kind: 'create', title: '工作台稿' } },
    })
    await flushMicrotasks()
    expect(await invoke(agentA1, 'chain_apply', { runId: pbRun.id })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_FORBIDDEN' } },
    })
  })

  it('paginates long screenplay text (UTF-16 surrogate safe), long review reports, blocked plans, and failed diagnostics', async () => {
    const longScreenplay = `${'第一幕雨夜霓虹。'.repeat(160)}🎬${'第二幕追逐戏。'.repeat(160)}`
    const twelveShots = Array.from({ length: 12 }, (_, index) => shotId(`s${String(index + 1).padStart(2, '0')}`))

    const { ctx, documents, openAgent, invoke } = await createChainToolHost({
      executors: {
        screenplay: async () => ({
          status: 'succeeded',
          usage: { currency: 'USD', amount: 0.15, metrics: { inputTokens: 200, outputTokens: 900 } },
          diagnostics: [],
          candidate: { chain: 'screenplay', content: longScreenplay, basisRefs: [] },
        }),
        shots_compile: async request => ({
          status: 'succeeded',
          usage: { currency: 'USD', amount: 0.2, metrics: { units: 3 } },
          diagnostics: [{ code: 'HUA_CHAIN_PLAN_BLOCKED', message: '镜头 s02 缺少主图', shotId: shotId('s02') }],
          candidate: {
            chain: 'shots_compile',
            graph: makePlanGraph(
              request.chain === 'shots_compile' ? request.intent.storyboard.documentId : documents.list({ kind: 'canvas', id: ctx.canvas.list()[0]!.id })[0]!.id,
              's02',
              3,
            ),
          },
        }),
        review: async () => ({
          status: 'succeeded',
          usage: { currency: 'USD', amount: 0.18, metrics: { units: 12 } },
          diagnostics: [],
          candidate: {
            chain: 'review',
            shots: twelveShots.map((id, i) => ({
              shotId: id,
              evidence: `第 ${i + 1} 镜详细对照依据`,
              deviations: i % 2 === 0 ? [`${id} 构图偏差`] : [],
              suggestions: [`调整 ${id} 景别`],
              unknowns: i === 11 ? ['尾帧遮挡无法判断'] : [],
            })),
          },
        }),
        style: async () => ({
          status: 'failed',
          errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
          usage: { currency: 'USD', amount: 0.08, metrics: { attempts: 3 } },
          diagnostics: Array.from({ length: 7 }, (_, i) => ({
            code: 'HUA_CHAIN_OUTPUT_INVALID',
            message: `诊断条目 ${i + 1}`,
          })),
        }),
      },
    })

    const agent = await openAgent('pagination')
    const canvas = ctx.canvas.create({ title: '分页画布' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')

    // 1. Long screenplay: compact summary <= 200 tokens, full text reconstructed via UTF-16 safe pagination
    const spRun = await invoke(agent, 'chain_run', {
      chain: 'screenplay',
      locale: 'zh-Hans',
      idempotencyKey: 'long-sp',
      intent: { instruction: '长剧本', target: { kind: 'create', title: '长剧本' } },
    })
    await flushMicrotasks()
    const spRunId = (spRun.value as { runId: string }).runId
    const spSummary = await invoke(agent, 'chain_read', { runId: spRunId })
    expect(spSummary.isError).toBe(false)
    expect(spSummary.value).toMatchObject({ mode: 'summary' })
    expect(JSON.stringify(spSummary.content)).not.toContain('第二幕追逐戏')
    expect(estimateMessage(createToolResultMessage({
      callId: ToolCallId('sp-sum'), content: spSummary.content, isError: false,
    }))).toBeLessThanOrEqual(200)

    const emojiOffset = longScreenplay.indexOf('🎬')
    // Request a page ending right on the high surrogate of 🎬; pagination must not split the surrogate pair
    const boundary = await invoke(agent, 'chain_read', {
      runId: spRunId, itemKey: 'content', offset: emojiOffset - 3, limit: 4,
    })
    expect(boundary).toMatchObject({
      isError: false,
      value: { page: { content: longScreenplay.slice(emojiOffset - 3, emojiOffset), nextOffset: emojiOffset } },
    })

    let collected = ''
    let nextOffset: number | undefined = 0
    while (nextOffset !== undefined) {
      const pageRes = await invoke(agent, 'chain_read', {
        runId: spRunId, itemKey: 'content', offset: nextOffset, limit: 700,
      })
      expect(pageRes.isError).toBe(false)
      const page = (pageRes.value as { page: { content: string; nextOffset?: number } }).page
      collected += page.content
      nextOffset = page.nextOffset
    }
    expect(collected).toBe(longScreenplay)

    // 2. Blocked plan: summary highlights blockedShotIds; apply fails with HUA_CHAIN_PLAN_BLOCKED; single shot lookup works
    const board = documents.create({ kind: 'canvas', id: canvas.id }, {
      kind: 'storyboard', title: '长分镜', content: 's01..s12', author: 'person',
    })
    const planRun = await invoke(agent, 'chain_run', {
      chain: 'shots_compile',
      locale: 'zh-Hans',
      idempotencyKey: 'blocked-plan',
      intent: {
        storyboard: { documentId: board.id, version: 1 },
        shotIds: [shotId('s01'), shotId('s02'), shotId('s03')],
        assets: {},
        video: { model: modelKey('volcengine/seedance-2.0'), params: {} },
      },
    })
    await flushMicrotasks()
    const planRunId = (planRun.value as { runId: string }).runId
    const planSummary = await invoke(agent, 'chain_read', { runId: planRunId })
    expect(planSummary).toMatchObject({
      isError: false,
      meta: { schema: 'hua.chain.read.v1', blockedShotIds: ['s02'], diagnosticCount: 1 },
    })
    expect(estimateMessage(createToolResultMessage({
      callId: ToolCallId('plan-sum'), content: planSummary.content, isError: false,
    }))).toBeLessThanOrEqual(200)
    expect(await invoke(agent, 'chain_apply', { runId: planRunId })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_PLAN_BLOCKED' } },
    })
    const shotDetail = await invoke(agent, 'chain_read', { runId: planRunId, itemKey: 's02' })
    expect(shotDetail).toMatchObject({
      isError: false,
      value: {
        page: {
          kind: 'items',
          itemKey: 's02',
          items: [{ shotId: 's02', blocked: true, report: { blockedRefs: [{ refKey: 'char_lin' }] } }],
        },
      },
    })

    // 3. Long 12-shot review report: summary <= 200 tokens, paginated 5 + 5 + 2, and single-shot lookup
    const reviewRun = await invoke(agent, 'chain_run', {
      chain: 'review',
      locale: 'zh-Hans',
      idempotencyKey: 'long-review',
      intent: {
        storyboard: { documentId: board.id, version: 1 },
        shotIds: twelveShots,
        subject: { kind: 'plan', runId: brandString<ChainRunId>(planRunId) },
      },
    })
    await flushMicrotasks()
    const reviewRunId = (reviewRun.value as { runId: string }).runId
    const reviewSummary = await invoke(agent, 'chain_read', { runId: reviewRunId })
    expect(reviewSummary.isError).toBe(false)
    expect(estimateMessage(createToolResultMessage({
      callId: ToolCallId('review-sum'), content: reviewSummary.content, isError: false,
    }))).toBeLessThanOrEqual(200)

    const seenShots: string[] = []
    let pageOffset: number | undefined = 0
    while (pageOffset !== undefined) {
      const res = await invoke(agent, 'chain_read', { runId: reviewRunId, offset: pageOffset, limit: 5 })
      expect(res.isError).toBe(false)
      const page = (res.value as { page: { items: { shotId: string }[]; nextOffset?: number; total: number } }).page
      expect(page.total).toBe(12)
      seenShots.push(...page.items.map(item => item.shotId))
      pageOffset = page.nextOffset
    }
    expect(seenShots).toEqual(twelveShots)

    const singleShot = await invoke(agent, 'chain_read', { runId: reviewRunId, itemKey: 's12' })
    expect(singleShot).toMatchObject({
      isError: false,
      value: { page: { items: [{ shotId: 's12', unknowns: ['尾帧遮挡无法判断'] }] } },
    })

    // Out-of-range offset & conflicting view="summary" + offset are rejected
    expect(await invoke(agent, 'chain_read', { runId: reviewRunId, offset: 12 })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } },
    })
    expect(await invoke(agent, 'chain_read', { runId: reviewRunId, view: 'summary', offset: 0 })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } },
    })

    // 4. Failed run paginates diagnostics cleanly
    const failedRun = await invoke(agent, 'chain_run', {
      chain: 'style',
      locale: 'zh-Hans',
      idempotencyKey: 'failed-style',
      intent: { description: '失败样式' },
    })
    await flushMicrotasks()
    const failedRunId = (failedRun.value as { runId: string }).runId
    const diagPage = await invoke(agent, 'chain_read', { runId: failedRunId, offset: 5, limit: 5 })
    expect(diagPage).toMatchObject({
      isError: false,
      value: {
        status: 'failed',
        errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
        page: { kind: 'diagnostics', offset: 5, total: 7, items: [{ message: '诊断条目 6' }, { message: '诊断条目 7' }] },
      },
    })
  })

  it('replays model-visible tool summaries and persisted presentationMeta across session restoration without re-querying chains', async () => {
    const { ctx, chains, openAgent } = await createChainToolHost()
    const agent = await openAgent('replay-source')
    const canvas = ctx.canvas.create({ title: '回放画布' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

    // Turn 1: chain_list -> chain_run (concludes turn on running job)
    const turn1 = new Playback({
      prompt: '查看可用链并生成一版雨夜剧本。',
      replies: [
        { name: 'chain_list', args: {} },
        {
          name: 'chain_run',
          args: {
            chain: 'screenplay',
            locale: 'zh-Hans',
            idempotencyKey: 'replay-sp-1',
            intent: { instruction: '雨夜重逢', target: { kind: 'create', title: '回放剧本' } },
          },
        },
      ],
      tools: ['chain_list', 'chain_run'],
      errors: [],
    })
    const stop1 = ctx.llm.registerAdapter([route.provider], turn1)
    const first = await replay(agent, turn1)
    stop1()
    expect(first.errors).toEqual([])
    expect(first.tools).toEqual(['chain_list', 'chain_run'])
    await flushMicrotasks()

    const runMeta = first.events
      .filter(event => event.type === 'tool/result')
      .find(event => event.data.meta && (event.data.meta as { schema?: string }).schema === 'hua.chain.run.v1')?.data.meta as { runId: string; schema: string } | undefined
    assert.isDefined(runMeta)

    // Turn 2: chain_read summary -> chain_apply -> final assistant text
    const turn2 = new Playback({
      prompt: '读取结果摘要并应用到本地文档。',
      replies: [
        { name: 'chain_read', args: { runId: runMeta.runId } },
        { name: 'chain_apply', args: { runId: runMeta.runId } },
        '已应用剧本并保存为第 1 版。',
      ],
      tools: ['chain_read', 'chain_apply'],
      errors: [],
    })
    const stop2 = ctx.llm.registerAdapter([route.provider], turn2)
    const second = await replay(agent, turn2)
    stop2()
    expect(second.errors).toEqual([])

    const toolResults = second.events.filter(event => event.type === 'tool/result')
    expect(toolResults.map(event => (event.data.meta as { schema?: string } | undefined)?.schema)).toEqual([
      'hua.chain.catalog.v1',
      'hua.chain.run.v1',
      'hua.chain.read.v1',
      'hua.chain.apply.v1',
    ])

    // Every single result summary stays within token budget (<= 300 catalog, <= 200 single result)
    for (const [index, result] of toolResults.entries()) {
      const budget = index === 0 ? 300 : 200
      expect(estimateMessage(result.data.message)).toBeLessThanOrEqual(budget)
    }

    // Restore session from durable events and verify historical summaries & meta replay without calling ctx.chains
    const listSpy = vi.spyOn(chains, 'list')
    const getSpy = vi.spyOn(chains, 'get')
    const outcomeSpy = vi.spyOn(chains, 'outcome')
    listSpy.mockClear()
    getSpy.mockClear()
    outcomeSpy.mockClear()

    const seed = structuredClone(second.events)
    const data = await ctx.sessionData.create(SessionId('replay-restored'), {}, { seed })
    const restored = await ctx.agents.createFromData(data, {
      mode: 'restore',
      setup: async scoped => {
        await scoped.plugin(toolChains)
      },
    })
    const replayedMessages = restored.agent.session.deriveMessages()
    const replayedToolTexts = replayedMessages
      .filter(message => message.role === 'tool')
      .map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))

    expect(replayedToolTexts).toHaveLength(4)
    expect(replayedToolTexts[0]).toContain('可用链目录（7）：')
    expect(replayedToolTexts[1]).toContain(`链 screenplay 运行 ${runMeta.runId}`)
    expect(replayedToolTexts[2]).toContain(`链 screenplay ${runMeta.runId} [succeeded/`)
    expect(replayedToolTexts[3]).toContain(`已应用链运行 ${runMeta.runId} 到文档`)
    expect(listSpy).not.toHaveBeenCalled()
    expect(getSpy).not.toHaveBeenCalled()
    expect(outcomeSpy).not.toHaveBeenCalled()
  })

  it('covers style, assets, storyboard, watch detail reads, key conflict, and terminal cancel preservation', async () => {
    const { ctx, documents, openAgent, invoke } = await createChainToolHost()
    const agent = await openAgent('all-kinds')
    const canvas = ctx.canvas.create({ title: '全链读取' })
    ctx.canvas.bindSession(canvas.id, agent.session.id)
    vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')

    const script = documents.create({ kind: 'canvas', id: canvas.id }, {
      kind: 'script', title: '剧本', content: '雨夜霓虹。', author: 'person',
    })

    // style: summary + itemKey="profile" + apply style + cancel preserves succeeded
    const styleRun = await invoke(agent, 'chain_run', {
      chain: 'style',
      locale: 'zh-Hans',
      idempotencyKey: 'k-style',
      intent: { description: '冷青霓虹' },
    })
    await flushMicrotasks()
    const styleId = (styleRun.value as { runId: string }).runId
    expect(await invoke(agent, 'chain_read', { runId: styleId })).toMatchObject({
      isError: false, value: { mode: 'summary' },
    })
    expect(await invoke(agent, 'chain_read', { runId: styleId, itemKey: 'profile' })).toMatchObject({
      isError: false,
      value: { page: { kind: 'style', profile: { summary: '赛博雨夜高对比电影质感' } } },
    })
    expect(await invoke(agent, 'chain_apply', { runId: styleId })).toMatchObject({
      isError: false,
      value: { receipt: { kind: 'style', rev: 1 } },
    })
    expect(await invoke(agent, 'chain_cancel', { runId: styleId })).toMatchObject({
      isError: false,
      value: { status: 'succeeded' },
    })

    // Same idempotencyKey with different intent returns HUA_CHAIN_KEY_CONFLICT
    expect(await invoke(agent, 'chain_run', {
      chain: 'style',
      locale: 'zh-Hans',
      idempotencyKey: 'k-style',
      intent: { description: '完全不同的风格' },
    })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_KEY_CONFLICT' } },
    })

    // assets_extract: paginated list + single itemKey + invalid itemKey
    const assetsRun = await invoke(agent, 'chain_run', {
      chain: 'assets_extract',
      locale: 'zh-Hans',
      idempotencyKey: 'k-assets',
      intent: { script: { documentId: script.id, version: 1 }, assets: {} },
    })
    await flushMicrotasks()
    const assetsId = (assetsRun.value as { runId: string }).runId
    expect(await invoke(agent, 'chain_read', { runId: assetsId, offset: 0, limit: 1 })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', total: 2, nextOffset: 1, items: [{ itemId: assetCandidateId('cand-1') }] } },
    })
    expect(await invoke(agent, 'chain_read', { runId: assetsId, itemKey: 'cand-2' })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', itemKey: 'cand-2', items: [{ itemId: 'cand-2' }] } },
    })

    // storyboard: shots pagination + single shot + full text content
    const boardRun = await invoke(agent, 'chain_run', {
      chain: 'storyboard',
      locale: 'zh-Hans',
      idempotencyKey: 'k-board',
      intent: { script: { documentId: script.id, version: 1 }, assets: {}, target: { kind: 'create', title: '分镜' } },
    })
    await flushMicrotasks()
    const boardId = (boardRun.value as { runId: string }).runId
    expect(await invoke(agent, 'chain_read', { runId: boardId, offset: 0, limit: 1 })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', total: 2, nextOffset: 1, items: [{ shotId: 's01' }] } },
    })
    expect(await invoke(agent, 'chain_read', { runId: boardId, itemKey: 's02' })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', items: [{ shotId: 's02', predecessor: 's01' }] } },
    })
    expect(await invoke(agent, 'chain_read', { runId: boardId, itemKey: 'content', offset: 0, limit: 100 })).toMatchObject({
      isError: false,
      value: { page: { kind: 'text', content: 's01: 雨夜开场\ns02: 人物回眸' } },
    })

    // watch: paginated segments + single index itemKey
    const media = newMediaObjectId()
    const watchRun = await invoke(agent, 'chain_run', {
      chain: 'watch',
      locale: 'zh-Hans',
      idempotencyKey: 'k-watch',
      intent: {
        segments: [
          { mediaId: media, fromMs: 0, toMs: 2000 },
          { mediaId: media, fromMs: 2000, toMs: 4000 },
        ],
      },
    })
    await flushMicrotasks()
    const watchId = (watchRun.value as { runId: string }).runId
    expect(await invoke(agent, 'chain_read', { runId: watchId, offset: 1, limit: 1 })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', offset: 1, total: 2, items: [{ fromMs: 2000, toMs: 4000 }] } },
    })
    expect(await invoke(agent, 'chain_read', { runId: watchId, itemKey: '0' })).toMatchObject({
      isError: false,
      value: { page: { kind: 'items', offset: 0, total: 2, items: [{ fromMs: 0, toMs: 2000 }] } },
    })
    expect(await invoke(agent, 'chain_read', { runId: watchId, itemKey: 'bad' })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_CHAIN_INVALID_INPUT' } },
    })
  })
})

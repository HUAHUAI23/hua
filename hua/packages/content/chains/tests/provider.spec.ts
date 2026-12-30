/** 参考片面板与 Agent 共用的本地计划存储和预览授权。 */
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { InsertPlanInput } from '@hua/canvas'
import * as chains from '@hua/chains'
import { ModelKeySchema, ScriptIdSchema, ShotIdSchema } from '@hua/contracts'
import { newCanvasId, newNodeId, uuidv7, type CanvasId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { base, fixture, scope } from './model-fixture.ts'

async function host() {
  const { services, database } = fixture()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const sessionId = SessionId('draft')
  const canvasId = newCanvasId()
  const start = vi.fn()
  const insertPlan = vi.fn()
  const settled = vi.fn()
  ctx.on('hua/chains/settled', settled)
  ctx.provide('huaDb', database)
  ctx.provide('jobs', { start })
  ctx.provide('canvas', {
    canvasForSession: () => canvasId,
    get: () => ({ id: canvasId, sessionId, projectId: scope.id }),
    fingerprint: () => 'before', insertPlan,
  })
  ctx.provide('documents', services.documents)
  ctx.provide('storyAssets', services.storyAssets)
  ctx.provide('styleProfiles', services.styleProfiles)
  ctx.provide('generation', services.generation)
  await ctx.plugin(chains)
  const doc = services.documents.create(scope, {
    kind: 'storyboard', title: '分镜', author: 'person',
    content: '#shot 1 [sh_aaaa]\nduration: 4s\n---\n渡口\n#shot 2 [sh_bbbb]\nduration: 6s\n---\n@char_lin 离船',
  })
  const a = ShotIdSchema.parse('sh_aaaa')
  const b = ShotIdSchema.parse('sh_bbbb')
  const request: chains.ChainRequest<'shots_compile'> = {
    ...base, chain: 'shots_compile', intent: {
      canvasId, storyboard: { documentId: doc.id, version: 1 }, shotIds: [b, a], assets: { includeImages: true },
      edits: [{ shotId: a, body: '江面晨雾', firstFrame: null }],
      video: { model: ModelKeySchema.parse('video'), params: {} },
    },
  }
  const origin = { author: 'agent', sessionId, callId: ToolCallId('preview') } as const
  return { ctx, request, start, sessionId, origin, settled, insertPlan, services }
}

it('面板预览与工具按同键取回逐镜计划，零模型、零 job、阻塞图零写入', async () => {
  const { ctx, request, start, sessionId, origin, settled, insertPlan } = await host()
  expect(ctx.chains).not.toHaveProperty('preview')
  expect(ctx.chains).not.toHaveProperty('prepareSpend')
  expect(ctx.chains.list()).toEqual(chains.localChains.list())
  expect(ctx.chains.estimate(request, sessionId)).toMatchObject({ amount: 0 })
  const run = ctx.chains.run(request, undefined, sessionId)
  expect(run).toMatchObject({ jobId: null, status: 'succeeded', progress: { completed: 2, total: 2 } })
  expect(ctx.chainPreview.preview(request, origin)).toEqual({ run, planId: ctx.chainStore.planId(run.id) })
  expect(ctx.chains.outcome(run.id)).toMatchObject({
    usage: { amount: 0, metrics: { calls: 0 } },
    candidate: { graph: { items: [
      { identity: { shotId: 'sh_aaaa' }, nodes: [{ prompt: '江面晨雾' }], report: { durationSeconds: 4 } },
      { identity: { shotId: 'sh_bbbb' }, report: { blockedRefs: [{ refKey: 'char_lin' }] } },
    ] } },
  })
  expect(settled).toHaveBeenCalledTimes(1)
  expect(() => ctx.chains.apply(run.id, { kind: 'all' }, origin)).toThrow('HUA_CHAIN_PLAN_BLOCKED')
  expect(start).not.toHaveBeenCalled()
  expect(insertPlan).not.toHaveBeenCalled()
})

it('参考片预览重编保留提示词和其他阻塞，拒绝过期计划和其他会话', async () => {
  const { ctx, request, sessionId, services, insertPlan, start } = await host()
  services.generation.spec.mockImplementation(key => ({
    key, kind: 'video', displayName: '视频', apiFormats: [], pricing: { currency: 'CNY' },
    ui: { defaults: { durationSeconds: 6 }, fields: [{
      key: 'durationSeconds', label: '时长', kind: 'integer', section: 'basic', min: 6, max: 8, step: 2,
    }] },
    capabilities: { outputKind: 'video', maxInputImages: 2 },
  }))
  const run = ctx.chains.run(request, undefined, sessionId)
  const planId = ctx.chainStore.planId(run.id)
  const adjust = () => ctx.chainPreview.adjustDurations(sessionId, run.id)
  expect(() => ctx.chainPreview.adjustDurations(SessionId('other'), run.id)).toThrow('HUA_CHAIN_FORBIDDEN')
  const fingerprint = vi.spyOn(ctx.canvas, 'fingerprint').mockReturnValue('changed')
  expect(adjust).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(ctx.chains.get(run.id).seq).toBe(run.seq)
  fingerprint.mockRestore()
  const next = adjust()
  expect(next.seq).toBe(run.seq + 1)
  expect(ctx.chainStore.planId(run.id)).toBe(planId)
  expect(ctx.chains.outcome(run.id)).toMatchObject({ candidate: { graph: { items: [
    { nodes: [{ prompt: '江面晨雾', params: { durationSeconds: 6 } }], report: { adjustments: [] } },
    { report: { durationSeconds: 6, blockedRefs: [{ refKey: 'char_lin' }] } },
  ] } } })
  expect(() => ctx.chains.apply(run.id, { kind: 'all' }, { author: 'person' })).toThrow('HUA_CHAIN_PLAN_BLOCKED')
  expect(insertPlan).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

it('校验当前画布、幂等键和输入快照，拒绝沿用旧版本或把补写请求作为草稿放行', async () => {
  const { ctx, request, origin, sessionId, services, start } = await host()
  expect(() => ctx.chains.estimate(request, SessionId('other'))).toThrow('HUA_CHAIN_FORBIDDEN')
  expect(() => ctx.chains.run({ ...base, chain: 'style', intent: { description: '夜景' } }, undefined, sessionId))
    .toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  const one = { ...request, intent: { ...request.intent, shotIds: [ShotIdSchema.parse('sh_aaaa')] } }
  const run = ctx.chains.run(one, undefined, sessionId)
  expect(() => ctx.chainPreview.preview(request, origin)).toThrow('HUA_CHAIN_KEY_CONFLICT')
  services.generation.spec.mockImplementation(key => ({
    key, kind: 'video', displayName: '新模型', apiFormats: [], pricing: { currency: 'CNY' },
    capabilities: { outputKind: 'video', maxInputImages: 8 },
  }))
  expect(() => ctx.chains.apply(run.id, { kind: 'all' }, origin)).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(start).not.toHaveBeenCalled()
})

it('分镜直接落画布，旧请求的分集信息不再创建分区', async () => {
  const { ctx, request, origin, sessionId, insertPlan } = await host()
  const intent = { ...request.intent, shotIds: [ShotIdSchema.parse('sh_aaaa')] }
  const episodeId = { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 3 }
  insertPlan.mockImplementation((canvasId: CanvasId, input: InsertPlanInput) => ({
    canvasId, seq: 1, orphanNodeIds: [],
    items: input.graph.items.map(item => ({
      identity: item.identity, inputFingerprint: item.inputFingerprint,
      nodes: item.nodes.map(node => ({ key: node.key, nodeId: newNodeId(), action: 'created' as const })),
    })),
  }))
  const apply = (key: string, value: typeof intent & { episodeId?: typeof episodeId }) => {
    const run = ctx.chains.run({ ...request, idempotencyKey: key, intent: value }, undefined, sessionId)
    return ctx.chains.apply(run.id, { kind: 'all' }, origin)
  }


  expect(apply('episode', { ...intent, episodeId })).toMatchObject({ kind: 'plan' })
  expect(insertPlan.mock.lastCall?.[1]).not.toHaveProperty('section')
  apply('plain', intent)
  expect(insertPlan.mock.lastCall?.[1]).not.toHaveProperty('section')
  expect(() => ctx.chains.run({
    ...request, idempotencyKey: 'invalid', intent: { ...intent, episodeId: { ...episodeId, episode: 0 } },
  }, undefined, sessionId)).toThrow('HUA_CHAIN')
})

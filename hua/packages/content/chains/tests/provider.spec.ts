/** 参考片面板与 Agent 共用的本地计划存储和预览授权。 */
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as chains from '@hua/chains'
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { newCanvasId } from '@hua/ids'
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

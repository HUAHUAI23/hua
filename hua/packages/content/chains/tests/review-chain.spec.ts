/** 审阅链离线录制，覆盖报价、Session 持久化、受限修复与报告禁写。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import * as chains from '@hua/chains'
import { PlanGraphSchema, ShotIdSchema, type ShotId } from '@hua/contracts'
import { newDocumentId } from '@hua/documents'
import { newMediaObjectId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { base, fixture, scope } from './model-fixture.ts'

const a = ShotIdSchema.parse('sh_aaaa')
const b = ShotIdSchema.parse('sh_bbbb')
const missing = ShotIdSchema.parse('sh_cccc')
const first = { shotId: a, evidence: '日落', deviations: ['分镜要求日出'], suggestions: ['改为朝阳'], unknowns: [] }
const second = { shotId: b, evidence: 'duration: 6s', deviations: ['超出两秒'], suggestions: ['缩至四秒'], unknowns: [] }
const price = () => ({ currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 })
const inputTokens = () => 400

async function* reply(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 20 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function setup(
  content = '#shot 1 [sh_aaaa]\n---\n日出。\n#shot 2 [sh_bbbb]\nduration: 4s\n---\n街道。',
  range?: chains.ChainIntents['review']['storyboard']['range'],
) {
  const { database, open, services, model } = fixture()
  const { ctx, session, close } = await open()
  const done = Promise.withResolvers<undefined>()
  ctx.provide('jobs', {
    start(spec: JobSpec) {
      const id = brandString<JobId>('job-review')
      const handle = spec.run({ id, append() {}, updateProgress() {} })
      void handle.done.then(() => { done.resolve(undefined) })
      return id
    },
  })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => ({ ...chains.reviewChain, key })))
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => { throw new Error('未录制的请求') })
  const insertPlan = vi.fn<chains.ChainTargets['insertPlan']>()
  const doc = services.documents.create(scope, { kind: 'storyboard', title: '分镜', author: 'person', content })
  const plan = {
    chain: 'shots_compile',
    graph: PlanGraphSchema.parse({
      items: [a, b].map((shotId, index) => ({
        identity: { kind: 'shot', documentId: doc.id, shotId }, inputFingerprint: String(index).repeat(64),
        nodes: [{ key: shotId, nodeType: 'text', title: '镜头', text: index ? '街道' : '日落' }], edges: [],
        report: { adjustments: [], blockedRefs: [], issues: [], durationSeconds: 6 },
      })),
    }),
  } as const
  const runId = chains.newChainRunId()
  async function run(
    candidate: typeof plan | Extract<chains.ChainCandidate, { chain: 'watch' }>,
    shotIds: ShotId[], replies: readonly chains.ShotReview[], locale: 'en' | 'zh-Hans' = 'zh-Hans',
  ) {
    services.chains.get.mockReturnValue({
      id: runId, jobId: null, scope, chain: candidate.chain, status: 'succeeded', application: 'none',
      seq: 2, stage: 'running', attempt: 1, progress: { completed: 1, total: 1 },
    })
    services.chains.outcome.mockReturnValue({
      runId, status: 'succeeded', candidate, receipts: [], diagnostics: [], usage: { amount: 0, currency: 'CNY', metrics: {} },
    })
    const request: chains.ChainRequest<'review'> = {
      ...base, chain: 'review', locale, intent: {
        storyboard: { documentId: doc.id, version: 1, ...(range && { range }) }, shotIds, requirements: '检查节奏',
        subject: { kind: candidate.chain === 'watch' ? 'watch' : 'plan', runId },
      },
    }
    const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
      protocols: registry.resolve('review', locale).protocols, signal: new AbortController().signal,
      session, services, model, limits: { maxRepairs: 1, maxInputTokens: 20000, maxTokens: 1000 }, price, inputTokens,
    })
    for (const value of replies) stream.mockImplementationOnce(() => reply(JSON.stringify(value)))
    const approval = () => ({ digest: quote.digest, ...quote.estimate })
    const { id } = ctx.chainJobs.run(quote.input, {
      registry, sessionId: session.id, currency: 'CNY',
      model: { ctx, session, quote, policy: { price, inputTokens, approval }, recordUsage: vi.fn() },
    })
    await done.promise
    const apply = () => chains.applyStoredCandidate(ctx.chainStore, {
      authorize() {}, verify: () => undefined, context: () => quote.units[0].context,
      targets: { ...services, insertPlan, resolveBinding: () => undefined },
    }, id, { kind: 'all' }, { author: 'person' })
    return { id, apply, quote, outcome: ctx.chainStore.outcome(id), state: ctx.chainJobs.get(id) }
  }
  return { database, services, plan, stream, run, insertPlan, close, reopen: () => open(true) }
}

it('按选镜顺序回放计划审阅和错镜修复，缺失分镜跳过调用，报告不可应用', async () => {
  const host = await setup()
  const { id, quote, outcome, state, apply } = await host.run(host.plan, [b, missing, a], [first, second, first])
  expect(host.services.chains.outcome).toHaveBeenCalledTimes(1)
  expect(state).toMatchObject({ application: 'none', progress: { completed: 3, total: 3 } })
  expect(outcome).toMatchObject({
    status: 'succeeded', receipts: [], usage: { metrics: { calls: 3 } },
    candidate: { chain: 'review', shots: [
      second, { shotId: missing, evidence: '', deviations: [], suggestions: [], unknowns: [expect.stringContaining('分镜')] }, first,
    ] },
  })
  expect(() => apply()).toThrow('HUA_CHAIN_FORBIDDEN')
  expect(host.insertPlan).not.toHaveBeenCalled()
  await host.close()
  const restored = await host.reopen()
  const snapshots = await chains.readChainInputSnapshots(restored.session)
  expect(snapshots.map(item => [item.context.review?.shotId, item.attempt])).toEqual([[b, 1], [b, 2], [a, 1]])
  expect(snapshots[0]?.request).toEqual(quote.units[0].request)
  expect(snapshots[0]?.request.system).toContain(chains.reviewProtocols['zh-Hans'].output)
  expect(JSON.stringify(snapshots[0]?.request.messages)).not.toContain('日落')
  expect(snapshots[1]?.request.messages[0]).toEqual(snapshots[0]?.request.messages[0])
  expect(JSON.stringify(snapshots[1]?.request.messages)).toContain('REVIEW_SHOT_MISMATCH')
  expect(new chains.ChainStore(host.database).outcome(id)).toEqual(outcome)
})

const watched = {
  chain: 'watch', observations: [{
    mediaId: newMediaObjectId(), fromMs: 500, toMs: 2000, observation: 'Sunset', matches: [], differences: [], unknowns: ['Audio'],
  }],
} as const

it('看片引文含源时间并保留原未知项，修复凭空给出的依据', async () => {
  const host = await setup()
  const review = { ...first, evidence: '0.5s–2s Sunset', deviations: ['Expected sunrise'], suggestions: ['Change the light'] }
  const { outcome, quote } = await host.run(watched, [a], [{ ...review, evidence: 'Night' }, review], 'en')
  expect(outcome).toMatchObject({
    status: 'succeeded', usage: { metrics: { calls: 2 } }, candidate: { shots: [{ ...review, unknowns: ['Audio'] }] },
  })
  const { request } = quote.units[0]
  expect(request.system).toContain(chains.reviewProtocols.en.system)
  expect(JSON.stringify(request.messages)).not.toContain(watched.observations[0].mediaId)
  expect(host.services.readMedia).not.toHaveBeenCalled()
})

it('多镜看片逐条核对镜号，跨镜引文触发修复，未知项不串镜', async () => {
  const host = await setup()
  const parsed = chains.parseWatchObservation(JSON.stringify({
    observation: 'sh_aaaa 推镜',
    matches: ['sh_aaaa 景别一致', 'sh_bbbb 静止', 'sh_aaaa 与 sh_bbbb 同景', '未标镜号'],
    differences: ['sh_bbbb 逆光'],
    unknowns: ['sh_bbbb 声音不明', 'sh_aaaa 台词不明', '光线不明'],
  }), { mediaId: newMediaObjectId(), fromMs: 0, toMs: 2000 })
  if (!parsed.ok) throw new Error('看片记录解析失败')
  const review = { shotId: a, evidence: '0s–2s sh_aaaa 推镜', deviations: [], suggestions: [], unknowns: [] }
  const { quote, outcome } = await host.run({ chain: 'watch', observations: [parsed.value] }, [a, b], [
    { ...review, evidence: '0s–2s sh_bbbb 逆光' }, review,
  ])
  expect(quote.units[0].context.review?.subject).toEqual({
    chain: 'watch', observations: [review.evidence, '0s–2s sh_aaaa 景别一致'], unknowns: ['sh_aaaa 台词不明'],
  })
  expect(outcome).toMatchObject({
    status: 'succeeded', usage: { metrics: { calls: 2 } },
    candidate: { shots: [
      { ...review, unknowns: ['sh_aaaa 台词不明'] },
      { shotId: b, evidence: '', unknowns: [expect.stringContaining('证据')] },
    ] },
  })
  await host.close()
  const restored = await host.reopen()
  const snapshots = await chains.readChainInputSnapshots(restored.session)
  expect(JSON.stringify(snapshots[1]?.request.messages)).toContain('REVIEW_EVIDENCE_MISMATCH')
})

it('未标镜号的看片区间不能按顺序分配给多镜，整份报告零调用', async () => {
  const host = await setup()
  const { outcome } = await host.run(watched, [a, b], [])
  expect(outcome).toMatchObject({
    status: 'succeeded', usage: { metrics: { calls: 0 } },
    candidate: { shots: [a, b].map(shotId => ({
      shotId, evidence: '', deviations: [], suggestions: [], unknowns: [expect.stringContaining('证据')],
    })) },
  })
  expect(host.stream).not.toHaveBeenCalled()
})

it.each([false, true])('前驱在读取范围外仅影响接续判断，仍审阅第二、三镜（范围读取 %s）', async partial => {
  const c = ShotIdSchema.parse('sh_cccc')
  const previous = '#shot 1 [sh_aaaa]\n---\n日出。\n'
  const continuation = '#shot 2 [sh_bbbb]\ncontinues: sh_aaaa\n---\n街道。'
  const independent = '#shot 3 [sh_cccc]\n---\n车站。'
  const content = previous + continuation + '\n' + independent
  const host = await setup(content, partial ? { from: previous.length, to: content.length } : undefined)
  const observations = ['sh_bbbb 街道', 'sh_cccc 车站'].map(observation => ({ ...watched.observations[0], observation, unknowns: [] }))
  const reviews = [b, c].map((shotId, i) => ({
    shotId, evidence: `0.5s–2s ${observations[i]!.observation}`, deviations: [], suggestions: [], unknowns: [],
  }))
  const { quote, outcome } = await host.run({ chain: 'watch', observations }, [b, c], reviews)
  expect(quote.units.map(unit => unit.context.review?.storyboard)).toEqual([continuation, independent])
  expect(outcome).toMatchObject({
    status: 'succeeded', usage: { metrics: { calls: 2 } },
    candidate: { shots: [
      { ...reviews[0], unknowns: partial ? [expect.stringContaining('接续')] : [] }, reviews[1],
    ] },
  })
})

it('同镜号的其他文档计划不能作为依据', async () => {
  const host = await setup()
  host.plan.graph.items[0]!.identity.documentId = newDocumentId()
  const { outcome } = await host.run(host.plan, [a], [])
  expect(outcome).toMatchObject({ status: 'succeeded', candidate: { shots: [{ shotId: a, evidence: '', deviations: [] }] } })
  expect(host.stream).not.toHaveBeenCalled()
})

it('无依据却给出偏差和建议，修复耗尽后不发布前一镜的报告', async () => {
  const host = await setup()
  const unsupported = { ...second, evidence: '', unknowns: ['声音'] }
  const { outcome } = await host.run(host.plan, [a, b], [first, unsupported, unsupported])
  expect(outcome).toMatchObject({
    status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: { metrics: { calls: 3 } },
  })
  expect(outcome?.diagnostics).toContainEqual(expect.objectContaining({ code: 'REVIEW_EVIDENCE_MISMATCH', shotId: b }))
  expect(outcome).not.toHaveProperty('candidate')
})

it('有计划但缺少实拍依据时可只列未知项', async () => {
  const host = await setup()
  const unknown = { shotId: a, evidence: '', deviations: [], suggestions: [], unknowns: ['计划未提供实拍声音'] }
  const { outcome } = await host.run(host.plan, [a], [unknown])
  expect(outcome).toMatchObject({ status: 'succeeded', candidate: { shots: [unknown] }, usage: { metrics: { calls: 1 } } })
})

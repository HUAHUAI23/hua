/** 离线流与真实 Session、SQLite 之间的派发、预览和用量。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import * as chains from '@hua/chains'
import { expect, it, vi } from 'vitest'
import { writingRules } from '../src/types.ts'
import { base, fixture, target } from './model-fixture.ts'

const tokens = { inputTokens: 30, outputTokens: 10, cacheReadTokens: 8, cacheWriteTokens: 2, reasoningTokens: 5 }
async function* answer(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'reasoning-delta', index: 0, text: '不展示' }
  yield { type: 'text-delta', index: 1, text: '预' }
  yield { type: 'text-delta', index: 1, text: '览' }
  yield { type: 'block-end', index: 1, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 1 } }
  yield { type: 'usage', usage: tokens }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function host(custom?: chains.ChainExecutor, step?: chains.ChainIntents['screenplay']['step']) {
  const { database, open, execution, services, model } = fixture()
  const { session, ctx } = await open()
  const done = Promise.withResolvers<undefined>()
  const start = vi.fn((spec: JobSpec) => {
    const id = brandString<JobId>('job')
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => { done.resolve(undefined) })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  const source = services.documents.create(base.scope, { kind: 'text', title: '原文', content: '井底的回声', author: 'person' })
  const request: chains.ChainRequest = {
    ...base, chain: 'screenplay', intent: {
      instruction: '开场', target,
      ...(step && { step, creativeNotes: '语气克制', authorRequest: '只用一句话', source: { documentId: source.id, version: 1 } }),
    },
  }
  const limits = { maxRepairs: 1, maxInputTokens: 1000, maxTokens: 100 }
  const rates = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn(() => 500)
  const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
    ...execution, session, services, model, limits, price, inputTokens,
  })
  const grant = { digest: quote.digest, ...quote.estimate }
  const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => grant)
  const preview = vi.fn<NonNullable<chains.ChainModelBinding['preview']>>()
  const recordUsage = vi.fn()
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => answer('终稿'))
  const execute: chains.ChainExecutor = async (_, job) => {
    const first = await job.model!.streamChainText(0)
    const content = first === '缺标题' ? await job.model!.streamChainText(0, '第一行请补标题') : first
    return {
      status: 'succeeded', candidate: { chain: 'screenplay', content, basisRefs: [] },
      diagnostics: [], usage: quote.estimate,
    }
  }
  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => ({
    key, execute: custom ?? execute, protocols: { en: execution.protocols, 'zh-Hans': execution.protocols },
  })))
  const binding = {
    registry, sessionId: session.id, currency: rates.currency,
    model: { ctx, quote, session, policy: { price, inputTokens, approval }, preview, recordUsage },
  }
  const jobs = ctx.chainJobs
  const run = () => jobs.run(quote.input, binding)
  return {
    run, jobs, ctx, store: new chains.ChainStore(database), done: done.promise, session, start, stream, preview,
    recordUsage, approval, grant, rates, price, inputTokens, quote, binding,
  }
}

it('缺价、拒绝、超额、变价或目标改变都不登记 job，也不调用模型', async () => {
  const { price, rates, approval, grant, start, stream, run, quote, binding, jobs } = await host()
  price.mockReturnValueOnce(undefined)
  expect(run).toThrow('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  approval.mockReturnValueOnce(undefined)
  expect(run).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  approval.mockReturnValueOnce({ ...grant, amount: 0 })
  expect(run).toThrow('HUA_CHAIN_BUDGET_EXCEEDED')
  price.mockReturnValueOnce({ ...rates, cacheRead: 0 })
  expect(run).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  const request: chains.ChainRequest = { ...base, chain: 'screenplay', intent: { instruction: '结尾', target } }
  expect(() => jobs.run({ ...quote.input, request }, binding)).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  const changed = { ...quote, limits: { ...quote.limits, maxRepairs: 10 } }
  expect(() => jobs.run(quote.input, { ...binding, model: { ...binding.model, quote: changed } }))
    .toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  expect(start).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
})

it.each(['变价', '撤销'])('Session 落盘时%s，最后复核拦截派发', async mode => {
  const { run, jobs, ctx, done, stream, rates, approval, recordUsage } = await host()
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async session => {
    if (mode === '变价') rates.output++
    else approval.mockReturnValue(undefined)
    return flush(session)
  })
  const runId = run().id
  await done
  expect(jobs.outcome(runId)).toMatchObject({ status: 'failed', errorCode: 'HUA_CHAIN_APPROVAL_REQUIRED' })
  expect(stream).not.toHaveBeenCalled()
  expect(recordUsage).not.toHaveBeenCalled()
})

it('预览不可应用，初次和修复各计一次，最终正文只取已结束的块', async () => {
  const { run, jobs, done, store, session, stream, preview, recordUsage } = await host()
  const gate = Promise.withResolvers<undefined>()
  const received = Promise.withResolvers<undefined>()
  stream.mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 1, text: '草稿' }
    received.resolve(undefined)
    await gate.promise
    yield* answer('缺标题')
  })
  const { id } = run()
  await received.promise
  expect(jobs.outcome(id)).toBeUndefined()
  expect(() => store.beginApplication(id, { kind: 'all' }, { author: 'person' })).toThrow('HUA_CHAIN_INVALID_INPUT')
  const first = { runId: id, unit: 0, attempt: 1 }
  expect(preview.mock.calls).toEqual([[{ ...first, kind: 'request' }], [{ ...first, kind: 'text', delta: '草稿' }]])
  gate.resolve(undefined)
  await done
  expect(preview.mock.calls.slice(-5)).toEqual([
    [{ ...first, attempt: 2, kind: 'request' }],
    // 思考单独标记，不混入正文。
    [{ ...first, attempt: 2, kind: 'thinking', delta: '不展示' }],
    [{ ...first, attempt: 2, kind: 'text', delta: '预' }],
    [{ ...first, attempt: 2, kind: 'text', delta: '览' }],
    [{ ...first, attempt: 2, kind: 'received' }],
  ])
  const logged = await chains.readChainInputSnapshots(session)
  expect(logged.map(item => [item.runId, item.attempt])).toEqual([[id, 1], [id, 2]])
  expect(JSON.stringify(logged[1]?.request.messages)).toMatch(/缺标题.*第一行请补标题/)
  for (const [index, snapshot] of logged.entries()) {
    const { signal, ...request } = stream.mock.calls[index]![0]
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(request).toEqual(snapshot.request)
  }
  expect(jobs.outcome(id)).toMatchObject({
    status: 'succeeded', candidate: { content: '终稿' },
    usage: {
      currency: 'CNY', amount: 0.000352,
      metrics: { calls: 2, unknownCalls: 0, inputTokens: 60, outputTokens: 20, reasoningTokens: 10, cacheReadTokens: 16, cacheWriteTokens: 4 },
    },
  })
  expect(recordUsage).toHaveBeenCalledTimes(2)
  expect(recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
    callRef: `chain:${id}:0:2`, quantity: 50, costRef: 0.000176, outcome: 'succeeded',
  }))
  expect(run().status).toBe('succeeded')
  expect(stream).toHaveBeenCalledTimes(2)
})

it.each(['超出输入上限', '审批撤销'])('修复前%s，保留首次用量，停止后续调用', async mode => {
  const { run, jobs, done, stream, inputTokens, approval } = await host()
  stream.mockImplementationOnce(() => {
    if (mode === '审批撤销') approval.mockReturnValue(undefined)
    else inputTokens.mockReturnValue(1001)
    return answer('缺标题')
  })
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({
    status: 'failed', errorCode: mode === '审批撤销' ? 'HUA_CHAIN_APPROVAL_REQUIRED' : 'HUA_CHAIN_BUDGET_EXCEEDED',
    usage: { amount: 0.000176, metrics: { calls: 1 } },
  })
  expect(stream).toHaveBeenCalledOnce()
})

it('修复失败也计入累计用量，无用量的流单列未知，均不产生候选', async () => {
  const { run, jobs, done, stream } = await host()
  stream.mockImplementationOnce(() => answer('缺标题')).mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text: '未完成' }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNKNOWN', message: '未知' } } }
  })
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({
    status: 'unknown', errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN', usage: { amount: 0.000176, metrics: { calls: 2, unknownCalls: 1 } },
  })
  expect(jobs.outcome(id)).not.toHaveProperty('candidate')
})

it('取消时保留已派发但用量未知的尝试，迟到的增量和结果无效', async () => {
  const { run, jobs, preview, stream, recordUsage } = await host()
  const pending = Promise.withResolvers<undefined>()
  const written = Promise.withResolvers<undefined>()
  recordUsage.mockImplementation(() => { written.resolve(undefined) })
  stream.mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text: '开头' }
    await pending.promise
    yield* answer('已过期')
  })
  const received = Promise.withResolvers<undefined>()
  preview.mockImplementation(({ kind }) => { if (kind === 'text') received.resolve(undefined) })
  const { id } = run()
  await received.promise
  jobs.cancel(id)
  pending.resolve(undefined)
  await written.promise
  expect(stream.mock.calls[0]?.[0].signal?.aborted).toBe(true)
  expect(preview.mock.calls.map(([event]) => event.kind)).toEqual(['request', 'text'])
  expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'cancelled' }))
  expect(jobs.outcome(id)).toMatchObject({
    status: 'cancelled', usage: { metrics: { calls: 1, unknownCalls: 1 } },
  })
})

it('同一项在途时禁止重复派发，修复耗尽后不再写入调用日志', async () => {
  const { run, jobs, done, stream, session } = await host(async (_, job) => {
    const model = job.model!
    const first = model.streamChainText(0)
    await expect(model.streamChainText(0)).rejects.toThrow('HUA_CHAIN_KEY_CONFLICT')
    await first
    await model.streamChainText(0, '第一处')
    await model.streamChainText(0, '第二处')
    throw new Error('不应获得第三次输出')
  })
  const { id } = run()
  await done
  expect(stream).toHaveBeenCalledTimes(2)
  expect(await chains.readChainInputSnapshots(session)).toHaveLength(2)
  expect(jobs.outcome(id)).toMatchObject({
    status: 'failed', errorCode: 'HUA_CHAIN_BUDGET_EXCEEDED', usage: { metrics: { calls: 2 } },
  })
})

it('执行器不能在缺少完整输出时提交成功候选', async () => {
  const { run, jobs, done } = await host(async (_, job) => ({
    status: 'succeeded', diagnostics: [], usage: job.model!.usage,
    candidate: { chain: 'screenplay', content: '预览', basisRefs: [] },
  }))
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
  expect(jobs.outcome(id)).not.toHaveProperty('candidate')
})

it('失败流报告的用量也累计，不能把截断正文交给执行器', async () => {
  const { run, jobs, done, stream } = await host()
  stream.mockImplementationOnce(() => answer('缺标题')).mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text: '未完成' }
    yield { type: 'usage', usage: tokens }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({
    status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: { amount: 0.000352, metrics: { calls: 2, unknownCalls: 0 } },
  })
  expect(jobs.outcome(id)).not.toHaveProperty('candidate')
})

it.each(['裸 JSON', '带围栏的 JSON'])('路由返回 %s 时按白名单加载模块，修复沿用选择并逐次记录实际发送内容', async format => {
  const fixed = { key: 'M1', name: '节奏', version: 3, body: '固定指导' }
  const { run, jobs, done, session, stream, preview, quote, recordUsage } = await host(undefined, {
    title: '设计', episode: null, result: '方案', stageInstruction: '阶段目标', modules: [fixed],
    mayActivate: [
      { ...fixed, key: 'M2', body: '声音指导', activateWhen: ['有声音'] },
      { ...fixed, key: 'M3', body: '未选正文', activateWhen: ['有雪'] },
      { ...fixed, key: 'M4', body: '漏判正文', activateWhen: ['有风'] },
    ],
  })
  expect(quote.estimate.metrics).toMatchObject({ calls: 3, units: 1 })
  const json = JSON.stringify({ decisions: [
    { key: 'M2', activate: true }, { key: 'M3', activate: false }, { key: 'UNKNOWN', activate: true },
  ] })
  const reply = format === '裸 JSON' ? json : ['```json', json, '```'].join('\n')
  stream.mockImplementationOnce(() => answer(reply)).mockImplementationOnce(() => answer('缺标题'))
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({ status: 'succeeded', usage: { metrics: { calls: 3 } } })
  expect(recordUsage).toHaveBeenCalledTimes(3)
  // 挑选写作模块的调用不通知。
  expect(preview.mock.calls.filter(([event]) => event.kind === 'request')).toHaveLength(2)
  const logged = await chains.readChainInputSnapshots(session)
  expect(logged).toHaveLength(3)
  for (const [i, snapshot] of logged.entries()) {
    const { signal: _signal, ...sent } = stream.mock.calls[i]![0]
    expect(sent).toEqual(snapshot.request)
    expect(snapshot.prompt.modules).toEqual([])
    const text = JSON.stringify(sent)
    expect(text).toContain('井底的回声')
    expect(text).toContain('只用一句话')
    expect(text).toContain('阶段目标')
    expect(text).not.toMatch(/未选正文|漏判正文|UNKNOWN|写入目标/)
    if (i === 0) {
      expect(text).toContain('有声音')
      expect(text).not.toMatch(/固定指导|声音指导/)
    } else {
      expect(text).toContain('固定指导')
      expect(text).toContain('声音指导')
      expect(text).not.toContain('有声音')
    }
  }
})

it.each([true, false])('平台规则与规则引用的数据一起发送，末步标记为 %s', async isLast => {
  const { run, done, stream, session } = await host(undefined, {
    title: '设计', episode: 2, result: '方案', modules: [], mayActivate: [], isLast,
    work: { title: '潮汐', episodeCount: 12 }, references: [],
    current: { text: '# 当前稿', authorEdits: ['作者改过的话'], previousRequests: ['以往要求'] },
  })
  run()
  await done
  const { system, messages } = stream.mock.calls[0]![0]
  const rules = writingRules('zh-Hans', { title: '设计', isLast })
  for (const part of Object.values(rules)) expect(system).toContain(part)
  const [block] = messages[0]!.content
  const data: unknown = JSON.parse(block?.type === 'text' ? block.text : '')
  expect(data).toHaveProperty('instruction')
  expect(data).toMatchObject({
    work: { title: '潮汐', episodeCount: 12 }, references: [], episode: 2, result: '方案',
    creativeNotes: '语气克制', authorRequest: '只用一句话', currentText: '# 当前稿', authorEdits: ['作者改过的话'], previousRequests: ['以往要求'],
  })
  // 会话日志可还原发送的规则与数据，快照用于审阅规则改动。
  const [logged] = await chains.readChainInputSnapshots(session)
  expect(logged?.request.system).toBe(system)
  expect(logged?.request.messages).toEqual(messages)
  expect(system).toMatchSnapshot()
})

it.each(['非 JSON', '{"decisions":false}'])('按需判断返回无效内容 %s 时停止，不派发正文', async reply => {
  const { run, jobs, done, stream } = await host(undefined, {
    title: '设计', episode: 2, result: '方案', modules: [],
    mayActivate: [{ key: 'M2', name: '结构', version: 1, body: '正文', activateWhen: ['倒叙'] }],
  })
  stream.mockImplementationOnce(() => answer(reply))
  const { id } = run()
  await done
  expect(jobs.outcome(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
  expect(stream).toHaveBeenCalledTimes(1)
})

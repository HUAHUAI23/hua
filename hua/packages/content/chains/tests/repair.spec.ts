/** 离线验证共享输出解析、有限修复、预算停止、取消与失败分类。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import * as chains from '@hua/chains'
import { ShotIdSchema } from '@hua/contracts'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { base, fixture, target } from './model-fixture.ts'

const shotId = ShotIdSchema.parse('sh_1001')
const tokens = { inputTokens: 30, outputTokens: 10, cacheReadTokens: 8, cacheWriteTokens: 2, reasoningTokens: 5 }

async function* reply(text: string, usage = tokens): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

const scriptSchema = z.object({
  shotId: ShotIdSchema,
  content: z.string().min(1),
  note: z.string().optional(),
  refused: z.boolean().optional(),
}).strict()

const parseScript = chains.jsonOutputParser(scriptSchema, value => {
  if (value.refused) {
    return {
      ok: false, kind: 'unrepairable', errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      issues: [{ code: 'MODALITY_MISSING', message: '模型未具备读取画面能力，无法臆测内容' }],
    }
  }
  if (value.content.includes('@char_ghost')) {
    return {
      ok: false, kind: 'semantic',
      issues: [{ code: 'UNKNOWN_REF', path: 'content', shotId: value.shotId, message: '未授权引用 @char_ghost' }],
    }
  }
  return { ok: true, value }
})

async function setup<T extends { readonly content: string } = z.infer<typeof scriptSchema>>(options: {
  maxRepairs?: number
  locale?: 'zh-Hans' | 'en'
  onAttempt?: (record: chains.ChainOutputAttemptRecord, runId: chains.ChainRunId) => void
  parse?: chains.ChainOutputParser<T>
  overrideMaxRepairs?: number
} = {}) {
  const { database, open, execution, services, model } = fixture()
  const { session, ctx } = await open()
  const done = Promise.withResolvers<undefined>()
  const start = vi.fn((spec: JobSpec) => {
    const id = brandString<JobId>('job-repair')
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => { done.resolve(undefined) })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  const locale = options.locale ?? 'zh-Hans'
  const request: chains.ChainRequest = { ...base, locale, chain: 'screenplay', intent: { instruction: '开场', target } }
  const limits = { maxRepairs: options.maxRepairs ?? 2, maxInputTokens: 1000, maxTokens: 100 }
  const rates = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn<chains.ChainPricing['inputTokens']>(() => 500)
  const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
    ...execution, session, services, model, limits, price, inputTokens,
  })
  const grant = { digest: quote.digest, ...quote.estimate }
  const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => grant)
  const preview = vi.fn<NonNullable<chains.ChainModelBinding['preview']>>()
  const recordUsage = vi.fn<chains.ChainModelBinding['recordUsage']>()
  const stream = vi.spyOn(ctx.llm, 'stream')
  const progressEvents: chains.ChainProgressEvent[] = []
  ctx.on('hua/chains/progress', event => { progressEvents.push(event) })
  let lastResult: chains.ChainOutputResult<T> | undefined
  const parse = (options.parse ?? parseScript) as chains.ChainOutputParser<T>
  const execute: chains.ChainExecutor = async (_, job) => {
    const output = await chains.runChainOutput({
      unit: 0,
      model: job.model!,
      signal: job.signal,
      locale,
      parse,
      ...(options.overrideMaxRepairs !== undefined && { maxRepairs: options.overrideMaxRepairs }),
      ...(options.onAttempt && { onAttempt: record => { options.onAttempt!(record, job.runId) } }),
    })
    lastResult = output
    if (!output.ok) return chains.toChainFailureCompletion(output, job.model!.usage)
    return {
      status: 'succeeded',
      candidate: { chain: 'screenplay', content: output.value.content, basisRefs: [] },
      diagnostics: output.diagnostics,
      usage: job.model!.usage,
    }
  }
  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => ({
    key, execute, protocols: { en: execution.protocols, 'zh-Hans': execution.protocols },
  })))
  const binding = {
    registry, sessionId: session.id, currency: rates.currency,
    model: { ctx, quote, session, policy: { price, inputTokens, approval }, preview, recordUsage },
  }
  const jobs = ctx.chainJobs
  return {
    database, jobs, session, stream, preview, recordUsage, approval, grant, inputTokens, quote,
    done: done.promise, progressEvents,
    run: () => jobs.run(quote.input, binding),
    result: () => lastResult,
  }
}

describe('shared output repair & failure classification', () => {
  it('格式与可纠正语义依次修复成功，记录原输出、诊断与修复请求，冻结输入保持不变', async () => {
    const observed: chains.ChainOutputAttemptRecord[] = []
    const host = await setup({ maxRepairs: 2, onAttempt: record => { observed.push(record) } })
    const raw1 = '{"shotId":'
    const raw2 = '{"shotId":"sh_1001","content":"@char_ghost 走入雨巷"}'
    const raw3 = '```json\n{"shotId":"sh_1001","content":"@char_lin 走入雨巷","note":null}\n```'
    host.stream
      .mockImplementationOnce(() => reply(raw1))
      .mockImplementationOnce(() => reply(raw2))
      .mockImplementationOnce(() => reply(raw3))

    const { id } = host.run()
    await host.done

    const output = host.result()
    expect(output).toMatchObject({
      ok: true, repairs: 2, raw: raw3, value: { shotId, content: '@char_lin 走入雨巷' },
    })
    expect(observed).toHaveLength(3)
    expect(observed[0]).toMatchObject({
      unit: 0, attempt: 1, raw: raw1, outcome: 'format',
      issues: [{ code: 'JSON_SYNTAX', path: '$' }],
    })
    expect(observed[0]?.repairRequest).toContain('格式/结构错误')
    expect(observed[1]).toMatchObject({
      unit: 0, attempt: 2, raw: raw2, outcome: 'semantic',
      issues: [{ code: 'UNKNOWN_REF', path: 'content', shotId }],
    })
    expect(observed[1]?.repairRequest).toContain('sh_1001')
    expect(observed[1]?.repairRequest).toContain('@char_ghost')
    expect(observed[1]?.repairRequest).toContain('不得改写无关镜头')
    expect(observed[2]).toEqual({ unit: 0, attempt: 3, raw: raw3, outcome: 'valid', issues: [] })

    const snapshots = await chains.readChainInputSnapshots(host.session)
    expect(snapshots.map(item => item.attempt)).toEqual([1, 2, 3])
    expect(snapshots[1]?.request.system).toBe(snapshots[0]?.request.system)
    expect(snapshots[1]?.context).toEqual(snapshots[0]?.context)
    expect(snapshots[1]?.request.messages[0]).toEqual(snapshots[0]?.request.messages[0])
    expect(snapshots[1]?.request.messages.slice(1)).toMatchObject([
      { role: 'assistant', content: [{ text: raw1 }] },
      { role: 'user', content: [{ text: observed[0]?.repairRequest }] },
    ])
    expect(snapshots[2]?.request.messages.slice(3)).toMatchObject([
      { role: 'assistant', content: [{ text: raw2 }] },
      { role: 'user', content: [{ text: observed[1]?.repairRequest }] },
    ])

    expect(host.progressEvents.some(event => event.stage === 'repair' && event.attempt === 2)).toBe(true)
    expect(host.progressEvents.some(event => event.stage === 'repair' && event.attempt === 3)).toBe(true)
    expect(host.jobs.outcome(id)).toMatchObject({
      status: 'succeeded',
      candidate: { chain: 'screenplay', content: '@char_lin 走入雨巷' },
      usage: { metrics: { calls: 3, unknownCalls: 0, inputTokens: 90, outputTokens: 30 } },
    })
  })

  it('不可修复错误不发起任何修复调用，直接落盘失败码与诊断', async () => {
    const host = await setup({ maxRepairs: 2 })
    const raw = '{"shotId":"sh_1001","content":"无法识别画面","refused":true}'
    host.stream.mockImplementationOnce(() => reply(raw))

    const { id } = host.run()
    await host.done

    expect(host.stream).toHaveBeenCalledOnce()
    expect(await chains.readChainInputSnapshots(host.session)).toHaveLength(1)
    expect(host.result()).toEqual({
      ok: false,
      status: 'failed',
      category: 'availability',
      errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      repairs: 0,
      attempts: [{
        unit: 0, attempt: 1, raw, outcome: 'unrepairable',
        issues: [{ code: 'MODALITY_MISSING', message: '模型未具备读取画面能力，无法臆测内容' }],
      }],
      diagnostics: [{ code: 'MODALITY_MISSING', message: '模型未具备读取画面能力，无法臆测内容' }],
    })
    expect(host.jobs.outcome(id)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      diagnostics: [{ code: 'MODALITY_MISSING' }],
      usage: { metrics: { calls: 1, unknownCalls: 0 } },
    })
    expect(host.jobs.outcome(id)).not.toHaveProperty('candidate')
  })

  it('修复次数耗尽后报 HUA_CHAIN_OUTPUT_INVALID，保留定位、次数与历次记录，不再追加调用', async () => {
    const host = await setup({ maxRepairs: 2 })
    const raw1 = 'not json'
    const raw2 = '{"shotId":"sh_1001","content":"@char_ghost 第一轮"}'
    const raw3 = '{"shotId":"sh_1001","content":"@char_ghost 仍未修正"}'
    host.stream
      .mockImplementationOnce(() => reply(raw1))
      .mockImplementationOnce(() => reply(raw2))
      .mockImplementationOnce(() => reply(raw3))

    const { id } = host.run()
    await host.done

    expect(host.stream).toHaveBeenCalledTimes(3)
    expect(await chains.readChainInputSnapshots(host.session)).toHaveLength(3)
    const output = host.result()
    expect(output).toMatchObject({
      ok: false, status: 'failed', category: 'output', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', repairs: 2,
    })
    expect(output?.attempts.map(item => [item.attempt, item.raw, Boolean(item.repairRequest)])).toEqual([
      [1, raw1, true],
      [2, raw2, true],
      [3, raw3, false],
    ])
    expect(host.jobs.get(id)).toMatchObject({ status: 'failed', stage: 'repair', attempt: 3 })
    const exhaustedOutcome = host.jobs.outcome(id)
    expect(exhaustedOutcome).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      usage: { metrics: { calls: 3, unknownCalls: 0 } },
    })
    expect(exhaustedOutcome?.diagnostics[0]).toEqual({
      code: 'UNKNOWN_REF', shotId, message: 'content: 未授权引用 @char_ghost',
    })
    expect(exhaustedOutcome?.diagnostics[1]).toMatchObject({ code: 'REPAIR_EXHAUSTED' })
    expect(exhaustedOutcome?.diagnostics[1]?.message).toContain('2/2')
    expect(exhaustedOutcome).not.toHaveProperty('candidate')
  })

  it('允许向下限制 maxRepairs 为 0，拒绝超过报价上限的 maxRepairs', async () => {
    const zero = await setup({ maxRepairs: 2, overrideMaxRepairs: 0 })
    zero.stream.mockImplementationOnce(() => reply('{"shotId":'))
    const zeroId = zero.run().id
    await zero.done
    expect(zero.stream).toHaveBeenCalledOnce()
    const zeroOutcome = zero.jobs.outcome(zeroId)
    expect(zeroOutcome).toMatchObject({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
    expect(zeroOutcome?.diagnostics[0]).toMatchObject({ code: 'JSON_SYNTAX' })
    expect(zeroOutcome?.diagnostics[1]).toMatchObject({ code: 'REPAIR_EXHAUSTED' })
    expect(zeroOutcome?.diagnostics[1]?.message).toContain('0/0')

    const exceeded = await setup({ maxRepairs: 1, overrideMaxRepairs: 2 })
    const exceededId = exceeded.run().id
    await exceeded.done
    expect(exceeded.stream).not.toHaveBeenCalled()
    expect(exceeded.jobs.outcome(exceededId)).toMatchObject({
      status: 'failed', errorCode: 'HUA_CHAIN_INVALID_INPUT',
    })
  })

  it.each(['输入超限', '额度不足', '审批撤销', '首轮输出超限'] as const)(
    '预算或审批拦截（%s）在下次修复前停止并保留已有诊断与用量',
    async mode => {
      const host = await setup({ maxRepairs: 2 })
      const raw1 = '{"shotId":"sh_1001","content":"@char_ghost 触发修复"}'
      if (mode === '首轮输出超限') {
        host.stream.mockImplementationOnce(() => reply(raw1, { ...tokens, outputTokens: 101 }))
      } else {
        host.stream.mockImplementationOnce(() => {
          if (mode === '输入超限') host.inputTokens.mockReturnValue(1001)
          if (mode === '额度不足') host.approval.mockReturnValue({ ...host.grant, amount: 0 })
          if (mode === '审批撤销') host.approval.mockReturnValue(undefined)
          return reply(raw1)
        })
      }

      const { id } = host.run()
      await host.done

      const expectedCode = mode === '审批撤销' ? 'HUA_CHAIN_APPROVAL_REQUIRED' : 'HUA_CHAIN_BUDGET_EXCEEDED'
      expect(host.stream).toHaveBeenCalledOnce()
      expect(await chains.readChainInputSnapshots(host.session)).toHaveLength(1)
      expect(host.result()).toMatchObject({
        ok: false, status: 'failed', category: 'budget', errorCode: expectedCode, repairs: 0,
      })
      if (mode !== '首轮输出超限') {
        expect(host.result()?.attempts).toHaveLength(1)
        expect(host.result()?.attempts[0]?.raw).toBe(raw1)
        expect(host.result()?.attempts[0]?.repairRequest).toContain('@char_ghost')
      }
      const budgetOutcome = host.jobs.outcome(id)
      expect(budgetOutcome).toMatchObject({
        status: 'failed',
        errorCode: expectedCode,
        usage: { metrics: { calls: 1, unknownCalls: 0 } },
      })
      expect(budgetOutcome?.diagnostics.some(item => item.code === expectedCode)).toBe(true)
      expect(budgetOutcome).not.toHaveProperty('candidate')
    },
  )

  it('解析后修复派发前取消：记录首轮原输出和修复请求但不派发修复调用', async () => {
    const host = await setup({
      maxRepairs: 2,
      onAttempt: (record, runId) => {
        if (record.attempt === 1) host.jobs.cancel(runId)
      },
    })
    const raw1 = '{"shotId":"sh_1001","content":"@char_ghost"}'
    host.stream.mockImplementationOnce(() => reply(raw1))
    const run = host.run()
    await host.done

    expect(host.stream).toHaveBeenCalledOnce()
    expect(await chains.readChainInputSnapshots(host.session)).toHaveLength(1)
    expect(host.result()).toMatchObject({
      ok: false, status: 'cancelled', category: 'cancelled', repairs: 0,
    })
    expect(host.result()?.attempts[0]?.raw).toBe(raw1)
    expect(host.jobs.outcome(run.id)).toMatchObject({
      status: 'cancelled', usage: { metrics: { calls: 1, unknownCalls: 0 } },
    })
  })

  it('修复流进行中取消：中止底层流、保留首轮已知与修复未知用量，不发布候选', async () => {
    const host = await setup({ maxRepairs: 2 })
    const raw1 = '{"shotId":"sh_1001","content":"@char_ghost"}'
    const repairStarted = Promise.withResolvers<undefined>()
    const releaseRepair = Promise.withResolvers<undefined>()
    const usageRecorded = Promise.withResolvers<undefined>()
    host.recordUsage.mockImplementation(usage => {
      if (usage.outcome === 'cancelled') usageRecorded.resolve(undefined)
    })
    host.stream
      .mockImplementationOnce(() => reply(raw1))
      .mockImplementationOnce(async function* () {
        yield { type: 'text-delta', index: 0, text: '{"shotId":"sh_1001"' }
        repairStarted.resolve(undefined)
        await releaseRepair.promise
        yield* reply('{"shotId":"sh_1001","content":"迟到结果"}')
      })

    const { id } = host.run()
    await repairStarted.promise
    host.jobs.cancel(id)
    releaseRepair.resolve(undefined)
    await Promise.all([host.done, usageRecorded.promise])

    expect(host.stream).toHaveBeenCalledTimes(2)
    expect(host.stream.mock.calls[1]?.[0].signal?.aborted).toBe(true)
    expect(host.jobs.outcome(id)).toMatchObject({
      status: 'cancelled',
      usage: { amount: 0.000176, metrics: { calls: 2, unknownCalls: 1 } },
    })
    expect(host.jobs.outcome(id)).not.toHaveProperty('candidate')
  })

  it('调用前已中止的信号直接返回 cancelled，零模型调用', async () => {
    const controller = new AbortController()
    controller.abort()
    const streamChainText = vi.fn()
    const output = await chains.runChainOutput({
      unit: 0,
      model: { streamChainText, limits: { maxRepairs: 2, maxInputTokens: 1000, maxTokens: 100 } },
      signal: controller.signal,
      locale: 'en',
      parse: parseScript,
    })
    expect(streamChainText).not.toHaveBeenCalled()
    expect(output).toEqual({
      ok: false, status: 'cancelled', category: 'cancelled', attempts: [], repairs: 0, diagnostics: [],
    })
  })

  it('LLM 流终态与异常按失败码准确分类，仅持久化白名单错误码和受控文案，无用量异常维持 HUA_CHAIN_OUTCOME_UNKNOWN', async () => {
    const cases = [
      ['CONTENT_REFUSED', 'failed', 'HUA_CHAIN_OUTPUT_INVALID'],
      ['CONTEXT_WINDOW_EXCEEDED', 'failed', 'HUA_CHAIN_BUDGET_EXCEEDED'],
      ['UNSUPPORTED_CONTENT', 'failed', 'HUA_CHAIN_MEDIA_UNAVAILABLE'],
      ['SERVER', 'failed', 'HUA_CHAIN_MODEL_UNAVAILABLE'],
      ['TIMEOUT', 'unknown', 'HUA_CHAIN_OUTCOME_UNKNOWN'],
      ['ABORTED', 'interrupted', 'HUA_CHAIN_INTERRUPTED'],
    ] as const
    for (const [llmCode, status, errorCode] of cases) {
      const host = await setup({ maxRepairs: 2 })
      host.stream.mockImplementationOnce(async function* () {
        yield { type: 'usage', usage: tokens }
        yield { type: 'finish', reason: { kind: 'error', failure: { code: llmCode, message: `raw-provider-detail:${llmCode}` } } }
      })
      const { id } = host.run()
      await host.done
      expect(host.stream).toHaveBeenCalledOnce()
      const outcome = host.jobs.outcome(id)
      expect(outcome).toMatchObject({
        status, errorCode, diagnostics: [{ code: llmCode }],
      })
      expect(outcome?.diagnostics[0]?.message).not.toContain('raw-provider-detail')
    }

    // 派发后直接抛错且没有用量快照，必须维持 HUA_CHAIN_OUTCOME_UNKNOWN 与 unknownCalls=1，且不落盘原始报错消息。
    const thrown = await setup({ maxRepairs: 2 })
    thrown.stream.mockImplementationOnce(() => { throw new HarnessError('upstream reset secret-echo', 'SERVER') })
    const thrownId = thrown.run().id
    await thrown.done
    expect(thrown.stream).toHaveBeenCalledOnce()
    const thrownOutcome = thrown.jobs.outcome(thrownId)
    expect(thrownOutcome).toMatchObject({
      status: 'unknown',
      errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      usage: { metrics: { calls: 1, unknownCalls: 1 } },
      diagnostics: [{ code: 'SERVER' }],
    })
    expect(thrownOutcome?.diagnostics[0]?.message).not.toContain('secret-echo')
  })

  it('供应商报错中的临时签名链接和密钥不会写入 chain_runs.outcome_json 或读回结果', async () => {
    const signedUrl = 'https://signed.example.com/media/clip.mp4?X-Amz-Signature=deadbeef&token=secret-tok-123'
    const sensitiveMessage = `upstream 502 while fetching ${signedUrl} with Authorization: Bearer sk-live-secret-999`
    const assertNoSecrets = (host: Awaited<ReturnType<typeof setup>>, id: chains.ChainRunId) => {
      const row = host.database.read(db => db.get('SELECT outcome_json, error_code FROM chain_runs WHERE id=?', [id]))
      const persisted = String(row?.outcome_json ?? '')
      const readBack = JSON.stringify(host.jobs.outcome(id))
      for (const serialized of [persisted, readBack]) {
        expect(serialized).not.toContain('signed.example.com')
        expect(serialized).not.toContain('X-Amz-Signature')
        expect(serialized).not.toContain('secret-tok-123')
        expect(serialized).not.toContain('sk-live-secret-999')
      }
    }

    // 1. 流终态 SERVER（有用量）
    const streamWithUsage = await setup({ maxRepairs: 2 })
    streamWithUsage.stream.mockImplementationOnce(async function* () {
      yield { type: 'usage', usage: tokens }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: sensitiveMessage } } }
    })
    const streamWithUsageId = streamWithUsage.run().id
    await streamWithUsage.done
    expect(streamWithUsage.jobs.outcome(streamWithUsageId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE',
      diagnostics: [{ code: 'SERVER', message: '模型服务当前不可用，请检查模型配置或稍后再试。' }],
    })
    assertNoSecrets(streamWithUsage, streamWithUsageId)

    // 2. 流终态 SERVER（无用量）
    const streamNoUsage = await setup({ maxRepairs: 2 })
    streamNoUsage.stream.mockImplementationOnce(async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: sensitiveMessage } } }
    })
    const streamNoUsageId = streamNoUsage.run().id
    await streamNoUsage.done
    expect(streamNoUsage.jobs.outcome(streamNoUsageId)).toMatchObject({
      status: 'unknown',
      errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      usage: { metrics: { calls: 1, unknownCalls: 1 } },
      diagnostics: [{ code: 'SERVER', message: '模型服务当前不可用，请检查模型配置或稍后再试。' }],
    })
    assertNoSecrets(streamNoUsage, streamNoUsageId)

    // 3. 抛出的 HarnessError（含敏感消息，且用量已确认）
    const thrownAfterUsage = await setup({ maxRepairs: 2 })
    thrownAfterUsage.stream.mockImplementationOnce(async function* () {
      yield { type: 'usage', usage: tokens }
      throw new HarnessError(sensitiveMessage, 'AUTH')
    })
    const thrownAfterUsageId = thrownAfterUsage.run().id
    await thrownAfterUsage.done
    expect(thrownAfterUsage.jobs.outcome(thrownAfterUsageId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE',
      diagnostics: [{ code: 'AUTH', message: '模型凭证缺失或鉴权失败，请检查模型配置。' }],
    })
    assertNoSecrets(thrownAfterUsage, thrownAfterUsageId)

    // 4. 抛出的 HarnessError 带非白名单敏感错误码（派发后无用量）
    const thrownBadCode = await setup({ maxRepairs: 2 })
    thrownBadCode.stream.mockImplementationOnce(() => {
      throw new HarnessError(sensitiveMessage, signedUrl)
    })
    const thrownBadCodeId = thrownBadCode.run().id
    await thrownBadCode.done
    expect(thrownBadCode.jobs.outcome(thrownBadCodeId)).toMatchObject({
      status: 'unknown',
      errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      usage: { metrics: { calls: 1, unknownCalls: 1 } },
      diagnostics: [{ code: 'UNKNOWN', message: '模型调用超时或结果未确认，请核对远端状态与账单后再决定是否重新运行。' }],
    })
    assertNoSecrets(thrownBadCode, thrownBadCodeId)
  })

  it('结构校验与语法报错中的动态键名和临时签名链接不会写入 chain_runs.outcome_json 或读回结果，修复提示仍保留排错详情', async () => {
    const signedUrl = 'https://signed.example.com/media/clip.mp4?X-Amz-Signature=deadbeef&token=secret-tok-123'
    const assertNoSecrets = (host: { database: ReturnType<typeof fixture>['database']; jobs: chains.ChainJobs }, id: chains.ChainRunId) => {
      const row = host.database.read(db => db.get('SELECT outcome_json, error_code FROM chain_runs WHERE id=?', [id]))
      const persisted = String(row?.outcome_json ?? '')
      const readBack = JSON.stringify(host.jobs.outcome(id))
      for (const serialized of [persisted, readBack]) {
        expect(serialized).not.toContain('signed.example.com')
        expect(serialized).not.toContain('X-Amz-Signature')
        expect(serialized).not.toContain('secret-tok-123')
        expect(serialized).not.toContain('https://')
      }
    }

    // 1. strictObject 未允许键带模拟签名链接，maxRepairs=0 直接落库
    const strictParse = chains.jsonOutputParser(z.strictObject({ content: z.string() }))
    const strictHost = await setup({ maxRepairs: 0, parse: strictParse })
    strictHost.stream.mockImplementationOnce(() => reply(JSON.stringify({ content: 'ok', [signedUrl]: 'extra' })))
    const strictId = strictHost.run().id
    await strictHost.done
    expect(strictHost.jobs.outcome(strictId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      diagnostics: [
        { code: 'SCHEMA_INVALID', message: '$: 输出包含未允许的字段。' },
        { code: 'REPAIR_EXHAUSTED' },
      ],
    })
    assertNoSecrets(strictHost, strictId)

    // 2. 允许修复时，修复提示仍携带原始 Zod 详情帮助模型修正，成功后无泄露
    const observed: chains.ChainOutputAttemptRecord[] = []
    const repairHost = await setup({
      maxRepairs: 1,
      parse: strictParse,
      onAttempt: record => { observed.push(record) },
    })
    repairHost.stream
      .mockImplementationOnce(() => reply(JSON.stringify({ content: 'ok', [signedUrl]: 'extra' })))
      .mockImplementationOnce(() => reply(JSON.stringify({ content: 'ok' })))
    const repairId = repairHost.run().id
    await repairHost.done
    expect(observed[0]?.repairRequest).toContain(signedUrl)
    expect(repairHost.jobs.outcome(repairId)).toMatchObject({
      status: 'succeeded',
      candidate: { chain: 'screenplay', content: 'ok' },
      diagnostics: [],
    })
    assertNoSecrets(repairHost, repairId)

    // 3. 动态 record 键路径带模拟签名链接，落库路径脱敏为 meta.<key>.count
    const recordParse = chains.jsonOutputParser(z.strictObject({
      content: z.string(),
      meta: z.record(z.string(), z.strictObject({ count: z.number() })),
    }))
    const recordHost = await setup({ maxRepairs: 0, parse: recordParse })
    recordHost.stream.mockImplementationOnce(() => reply(JSON.stringify({
      content: 'ok',
      meta: { [signedUrl]: { count: 'bad' } },
    })))
    const recordId = recordHost.run().id
    await recordHost.done
    expect(recordHost.jobs.outcome(recordId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      diagnostics: [
        { code: 'SCHEMA_INVALID', message: 'meta.<key>.count: 输出字段类型不符合协议要求。' },
        { code: 'REPAIR_EXHAUSTED' },
      ],
    })
    assertNoSecrets(recordHost, recordId)

    // 4. 原始输出本身含签名链接导致 JSON_SYNTAX，落库也不回显链接片段
    const syntaxHost = await setup({ maxRepairs: 0, parse: strictParse })
    syntaxHost.stream.mockImplementationOnce(() => reply(signedUrl))
    const syntaxId = syntaxHost.run().id
    await syntaxHost.done
    expect(syntaxHost.jobs.outcome(syntaxId)).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      diagnostics: [
        { code: 'JSON_SYNTAX', message: '$: 输出不是合法的单段 JSON。' },
        { code: 'REPAIR_EXHAUSTED' },
      ],
    })
    assertNoSecrets(syntaxHost, syntaxId)
  })

  it('运行未取消时上游 AbortError 在首个 usage 前抛出，必须保留 unknown / HUA_CHAIN_OUTCOME_UNKNOWN 与未知用量流水', async () => {
    const host = await setup({ maxRepairs: 2 })
    let signalAbortedAtThrow: boolean | undefined
    host.stream.mockImplementationOnce(async function* (request) {
      yield { type: 'text-delta', index: 0, text: '{"shotId":"sh_1001"' }
      signalAbortedAtThrow = request.signal?.aborted
      throw new DOMException('upstream stopped', 'AbortError')
    })

    const { id } = host.run()
    await host.done

    expect(host.stream).toHaveBeenCalledOnce()
    expect(signalAbortedAtThrow).toBe(false)
    expect(host.result()).toMatchObject({
      ok: false,
      status: 'unknown',
      category: 'unknown',
      errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      repairs: 0,
    })
    expect(host.jobs.outcome(id)).toMatchObject({
      status: 'unknown',
      errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      usage: { metrics: { calls: 1, unknownCalls: 1 } },
    })
    expect(host.jobs.outcome(id)).not.toHaveProperty('candidate')
    expect(host.recordUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      outcome: 'unknown',
      quantity: 0,
    }))
    expect(host.recordUsage.mock.calls[0]?.[0]).not.toHaveProperty('costRef')
  })

  it('覆盖全部链错误码分类与英文修复提示截断', () => {
    const categories = new Map(chains.HUA_CHAIN_ERROR_CODES.map(code => [code, chains.classifyChainErrorCode(code)]))
    expect(categories.get('HUA_CHAIN_INVALID_INPUT')).toEqual({ status: 'failed', category: 'input' })
    expect(categories.get('HUA_CHAIN_FORBIDDEN')).toEqual({ status: 'failed', category: 'permission' })
    expect(categories.get('HUA_CHAIN_STALE_INPUT')).toEqual({ status: 'failed', category: 'conflict' })
    expect(categories.get('HUA_CHAIN_MEDIA_UNAVAILABLE')).toEqual({ status: 'failed', category: 'availability' })
    expect(categories.get('HUA_CHAIN_BUDGET_EXCEEDED')).toEqual({ status: 'failed', category: 'budget' })
    expect(categories.get('HUA_CHAIN_PLAN_BLOCKED')).toEqual({ status: 'failed', category: 'output' })
    expect(categories.get('HUA_CHAIN_INTERRUPTED')).toEqual({ status: 'interrupted', category: 'interrupted' })
    expect(categories.get('HUA_CHAIN_OUTCOME_UNKNOWN')).toEqual({ status: 'unknown', category: 'unknown' })
    expect(chains.classifyLlmFailure({ code: 'HTTP_429', message: 'too many requests' }).code).toBe('HUA_CHAIN_MODEL_UNAVAILABLE')
    expect(chains.classifyLlmFailure({ code: 'HTTP_400', message: 'bad request' }).code).toBe('HUA_CHAIN_INVALID_INPUT')
    const activeSignal = new AbortController().signal
    const abortedController = new AbortController()
    abortedController.abort()
    expect(chains.classifyChainFailure(new DOMException('upstream stopped', 'AbortError'))).toEqual({
      status: 'unknown', category: 'unknown', errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN', repairable: false, diagnostics: [],
    })
    expect(chains.classifyChainFailure(new DOMException('upstream stopped', 'AbortError'), activeSignal)).toEqual({
      status: 'unknown', category: 'unknown', errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN', repairable: false, diagnostics: [],
    })
    expect(chains.classifyChainFailure(new DOMException('aborted', 'AbortError'), abortedController.signal)).toEqual({
      status: 'cancelled', category: 'cancelled', repairable: false, diagnostics: [],
    })

    const manyIssues = Array.from({ length: 22 }, (_, index) => ({
      code: 'ISSUE', path: `items.${index}`, shotId, message: `error ${index}`,
    }))
    const [first, ...rest] = manyIssues
    const prompt = chains.buildChainRepairPrompt({
      kind: 'semantic', issues: [first!, ...rest], attempt: 1, maxRepairs: 2, locale: 'en',
    })
    expect(prompt).toContain('repair 1/2')
    expect(prompt).toContain('Allowed target shot ids: sh_1001')
    expect(prompt).toContain('2 additional issues omitted')
  })
})

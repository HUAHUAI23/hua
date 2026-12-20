/** 每个样本独立报价和派发，冷启动后核对 JSONL 与实际模型输入。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import * as chains from '@hua/chains'
import { newCanvasId, newMediaObjectId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { base, fixture, scope, target } from '../../../packages/content/chains/tests/model-fixture.ts'
import { board, drafts, instruction, observations, reply, reviews, scriptText, shotIds, video } from './samples.mts'

it.each(['正常', '修复', '耗尽'])('七链离线回放 %s', async mode => {
  const { database, services, model, open } = fixture()
  const { ctx, session, close } = await open()
  const { documents } = services
  const source = (kind: 'script' | 'storyboard', content: string) => ({
    documentId: documents.create(scope, { kind, content, title: kind, author: 'person' }).id, version: 1,
  })
  const script = source('script', scriptText)
  const storyboard = source('storyboard', board)
  const mediaId = newMediaObjectId()
  const segment = { mediaId, fromMs: 0, toMs: 4000 }
  const runId = chains.newChainRunId()
  services.chains.get.mockReturnValue({
    id: runId, jobId: null, scope, chain: 'watch', status: 'succeeded', application: 'none',
    seq: 2, stage: 'running', attempt: 1, progress: { completed: 1, total: 1 },
  })
  services.chains.outcome.mockReturnValue({
    runId, status: 'succeeded', receipts: [], diagnostics: [], usage: { amount: 0, currency: 'CNY', metrics: {} },
    candidate: { chain: 'watch', observations: [{ ...segment, observation: 'sh_aaaa 门口张望', matches: [], differences: [], unknowns: [] }] },
  })
  const selection = { storyboard, shotIds: shotIds.slice(0, 1) }
  const samples = {
    screenplay: [{ instruction, target }, scriptText],
    style: [{ script }, JSON.stringify({ summary: '暖色写实', image: { prompt: '暖光' }, video: { prompt: '慢推' } })],
    assets_extract: [{ script, assets: {} }, JSON.stringify({ assets: [], unresolved: [] })],
    storyboard: [{ script, assets: {}, target }, board],
    shots_compile: [{ ...selection, script, canvasId: newCanvasId(), assets: {}, video }, drafts[0]!],
    watch: [{ segments: [segment] }, observations[0]!],
    review: [{ ...selection, subject: { kind: 'watch', runId } }, reviews[0]!],
  } satisfies { [K in chains.ChainKey]: [chains.ChainIntents[K], string] }
  let done: Promise<unknown> | undefined
  let count = 0
  ctx.provide('jobs', { start(spec: JobSpec) {
    const id = brandString<JobId>(`job-${++count}`)
    done = spec.run({ id, append() {}, updateProgress() {} }).done
    return id
  } })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => { throw new Error('没有录制') })
  const price = () => ({ currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 })
  const inputTokens = () => 600
  for (const { key: chain } of chains.chainDefinitions) {
    const [intent, valid] = samples[chain]
    const request = { ...base, chain, intent, idempotencyKey: chain } as chains.ChainRequest
    const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
      session, services, model, price, inputTokens, signal: new AbortController().signal,
      protocols: chains.localChains.resolve(chain, base.locale).protocols,
      limits: { maxRepairs: 1, maxInputTokens: 20000, maxTokens: 1000 },
    })
    const responses = mode === '正常' ? [valid] : ['{}', mode === '修复' ? valid : '{}']
    for (const text of responses) stream.mockImplementationOnce(() => reply(text))
    const approval = () => ({ digest: quote.digest, ...quote.estimate })
    const { id } = ctx.chainJobs.run(quote.input, {
      registry: chains.localChains, sessionId: session.id, currency: 'CNY', compilerVersion: 'hua-1',
      model: { ctx, session, quote, policy: { approval, price, inputTokens }, recordUsage: vi.fn() },
    })
    await done
    const result = ctx.chainStore.outcome(id)
    expect(result, chain).toMatchObject(mode === '耗尽'
      ? { status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID' }
      : { status: 'succeeded', candidate: { chain } })
    expect(result?.usage.metrics.calls, chain).toBe(responses.length)
  }
  await close()
  const restored = await open(true)
  const snapshots = await chains.readChainInputSnapshots(restored.session)
  expect(stream).toHaveBeenCalledTimes(mode === '正常' ? 7 : 14)
  expect(snapshots).toHaveLength(stream.mock.calls.length)
  snapshots.forEach(({ request, attempt }, index) => {
    expect(stream.mock.calls[index]![0]).toMatchObject(request)
    if (mode !== '正常' && index % 2) {
      expect(attempt).toBe(2)
      expect(request.messages[1]).toMatchObject({ role: 'assistant', content: [{ text: '{}' }] })
    }
  })
  await restored.close()
})

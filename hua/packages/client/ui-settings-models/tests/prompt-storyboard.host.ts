/** Host-only half of the editor-to-model integration test. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import * as chains from '@hua/chains'
import { base, fixture, scope, target } from '../../../content/chains/tests/model-fixture.ts'
import { createPromptPacksService } from '@hua/prompt-packs'
import { expect, vi } from 'vitest'

/** @returns The package service and a job sharing the same local database. */
export function storyboardHost() {
  const env = fixture()
  const packs = createPromptPacksService(env.database, (_, locale) => chains.localChains.resolve('storyboard', locale).protocols)
  async function runStoryboard(locale: 'zh-Hans' | 'en' = base.locale) {
    const { database, open, services, model } = env
    const { session, ctx } = await open()
    const done = Promise.withResolvers<undefined>()
    ctx.provide('jobs', { start(spec: JobSpec) {
      const id = brandString<JobId>('job')
      const hooks = spec.run({ id, append() {}, updateProgress() {} })
      void hooks.done.then(() => { done.resolve(undefined) }, done.reject)
      return id
    } })
    ctx.provide('huaDb', database)
    await ctx.plugin(chains)
    const doc = services.documents.create(scope, { kind: 'script', title: '渡口', content: '林岚站在江边。', author: 'person' })
    const request = { ...base, locale, chain: 'storyboard', intent: { script: { documentId: doc.id, version: 1 }, assets: {}, target } } as const
    const registry = chains.localChains
    const price = () => ({ currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 })
    const inputTokens = () => 600
    const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
      session, services, model, signal: new AbortController().signal, protocols: registry.resolve('storyboard', locale).protocols,
      limits: { maxRepairs: 0, maxInputTokens: 4000, maxTokens: 1000 }, price, inputTokens,
    })
    const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* () {
      const text = '#shot 1 [sh_a1b2] - 渡口\nduration: 6s\nsource: 剧本第1场\n---\n【构图1｜0–6秒｜中景】林岚站在江边。'
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const approval = () => ({ digest: quote.digest, ...quote.estimate })
    const run = ctx.chainJobs.run(quote.input, {
      registry, sessionId: session.id, currency: 'CNY',
      model: { ctx, quote, session, policy: { price, inputTokens, approval }, preview: vi.fn(), recordUsage: vi.fn() },
    })
    await done.promise
    expect(ctx.chainJobs.outcome(run.id)?.status).toBe('succeeded')
    return stream.mock.calls[0]?.[0].system
  }
  return { packs, runStoryboard }
}

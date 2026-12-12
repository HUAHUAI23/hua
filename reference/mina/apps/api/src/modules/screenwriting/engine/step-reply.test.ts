import { expect, test } from 'bun:test'
import type { ScriptModelGateway, ScriptModelUsage, ScriptStreamingModelInput } from '../capability/model-gateway'
import { withScriptModelFailureUsage } from '../capability/model-failure-usage'
import { generateScriptReply, scriptReplyContext } from './step-reply'
import { ModelCallError } from '../../../lib/ai/model-errors'
import type { ScriptAuxiliaryFailure } from '../auxiliary-failure'
import { readScriptUserMessage } from '../capability/context-assembler'

const usage = { promptTokens: 41, completionTokens: 17, cachedTokens: 9 }
const input: ScriptStreamingModelInput = {
  ...scriptReplyContext({ locale: 'zh-Hans', stepTitle: '梗概', drafts: [] }), tier: 'main',
  trace: { accountId: 'account', scriptId: 'script', stepRunId: 'step', callId: 'reply_step', purpose: 'step', attempt: 0 },
}

test('reply context supports custom steps with no instruction and reads every draft whole', () => {
  const context = scriptReplyContext({ locale: 'zh-Hans', stepTitle: '自定义创作', userNotes: '保持原来的结尾',
    drafts: Array.from({ length: 160 }, (_, i) => ({ docType: 'episode_screenplay', episodeNumber: i + 1,
      before: '甲'.repeat(10_000), after: '乙'.repeat(10_000) })),
  })
  const sources = readScriptUserMessage(context.user)
  expect(sources.instruction).toBe('')
  expect(sources.authorRequest).toBe('保持原来的结尾')
  expect(sources.drafts).toHaveLength(160)
  expect(sources.drafts.every((draft: any) => draft.before === '甲'.repeat(10_000) && draft.after === '乙'.repeat(10_000))).toBe(true)
  expect(context.stableSystem).toContain('without JSON')
  expect(context.stableSystem).toContain('has not been adopted')
})

test('reply diagnostics preserve a configuration failure without a model trace, even if accounting also fails', async () => {
  const failures: ScriptAuxiliaryFailure[] = []
  const providerError = withScriptModelFailureUsage(new Error('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED'), usage)
  const ledgerError = new Error('private ledger failure')
  let modelCalls = 0, usageCalls = 0
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText() { modelCalls++; throw providerError },
  }
  await expect(generateScriptReply(gateway, input, async () => { usageCalls++; throw ledgerError }, failure => failures.push(failure)))
    .rejects.toBe(ledgerError)
  expect(failures.map(failure => [failure.errorCode, failure.failurePhase])).toEqual([
    ['SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED', 'prepare'], ['SCRIPT_AUXILIARY_FAILED', 'usage'],
  ])
  expect(failures.every(failure => failure.callId === input.trace.callId)).toBe(true)
  expect(JSON.stringify(failures)).not.toContain('private ledger')
  expect([modelCalls, usageCalls]).toEqual([1, 1])
})

test('empty replies are distinguishable and a broken diagnostic callback cannot change reply or usage', async () => {
  const failures: ScriptAuxiliaryFailure[] = []
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText() { return { value: '  ', usage } },
  }
  let recorded = 0
  expect(await generateScriptReply(gateway, input, async () => { recorded++ }, failure => failures.push(failure))).toBeUndefined()
  expect(failures[0]?.errorCode).toBe('AI_OUTPUT_EMPTY')
  expect(await generateScriptReply(gateway, input, async () => { recorded++ }, () => { throw new Error('diagnostic sink failed') })).toBeUndefined()
  expect(recorded).toBe(2)
})

test('model output failures keep their safe cause while preserving trusted usage', async () => {
  const failures: ScriptAuxiliaryFailure[] = [], receipts: ScriptModelUsage[] = []
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText() { throw withScriptModelFailureUsage(new ModelCallError('AI_MODEL_INVALID', { httpStatus: 503, providerCode: 'model_not_found' }), usage) },
  }
  expect(await generateScriptReply(gateway, input, async value => { receipts.push(value) }, failure => failures.push(failure))).toBeUndefined()
  expect(failures[0]).toMatchObject({ errorCode: 'AI_MODEL_INVALID', failurePhase: 'generation', httpStatus: 503, providerCode: 'model_not_found' })
  expect(receipts).toEqual([usage])
})

test('a step the author merely continued carries no request to re-answer', () => {
  const context = scriptReplyContext({ locale: 'zh-Hans', stepTitle: '分集安排', userNotes: '  ', drafts: [] })
  expect(readScriptUserMessage(context.user)).not.toHaveProperty('authorRequest')
  expect(context.stableSystem).toContain('Do not restate, quote or re-anchor on the original premise')
})

for (const outcome of ['reply', 'empty', 'failure'] as const) test(`optional reply preserves usage for ${outcome}`, async () => {
  const receipts: ScriptModelUsage[] = []
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Reply must not use structured generation') },
    async generateCreativeText() {
      if (outcome === 'failure') throw withScriptModelFailureUsage(new Error('provider failure'), usage)
      return { value: outcome === 'empty' ? ' \n' : '  这次保留结尾，让她的选择更清楚。  ', usage }
    },
  }
  expect(await generateScriptReply(gateway, input, async value => { receipts.push(value) }))
    .toBe(outcome === 'reply' ? '这次保留结尾，让她的选择更清楚。' : undefined)
  expect(receipts).toEqual([usage])
  await expect(generateScriptReply(gateway, input, async () => { throw new Error('ledger failed') })).rejects.toThrow('ledger failed')
})

import { expect, test } from 'bun:test'
import type { ChatThread } from '@mina/contracts/modules/chat'
import { KnowledgeTaskFactsSchema } from '@mina/contracts/modules/knowledge'
import { FakeAgentLlmCallsRepository, FakeBillingRepository, FakePricingRepository } from '../../../../test/doubles'
import { BillingService } from '../../../billing/billing.service'
import { PricingService } from '../../../pricing/pricing.service'
import { LlmTraceService } from '../../services/llm-trace.service'
import { OpenAiCompatibleChatModelFactory } from '../../../chat/ai-chat-provider'
import type { GenerateAssistantMessageInput, AssistantRunStepInput } from '../../../chat/assistant-responder'
import { KnowledgeRetrievalAccountingError, type KnowledgeRuntimePort, type KnowledgeRunRetrievalModel } from '../../../knowledge/knowledge-runtime.port'
import { knowledgeRuntimeForRun } from './knowledge-model'
import { InsufficientCreditsError } from '../../../billing/billing.repository'

const fixed = { id: 'binding', decision: 'enabled' as const, releaseId: 'release', buildId: 'build', policyVersionId: 'policy' }
const unknown = { value: null, source: 'persisted_source' }
const facts = KnowledgeTaskFactsSchema.parse({ stage: 'video_prompt', chainKey: 'production.single_shot', targetKey: 'one', sourceText: 'Source.', instruction: 'Gaze.', modelId: unknown, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })

function fixture(source: 'system' | 'user', options: { dedicated?: boolean; usage?: boolean; priced?: boolean; query?: boolean; balance?: number; failQuery?: boolean; signal?: AbortSignal; afterQuery?: () => void } = {}) {
  const traces = new FakeAgentLlmCallsRepository(), ledger = new FakeBillingRepository({ account: options.balance ?? 100 }), prices = new FakePricingRepository([])
  if (options.priced !== false) for (const provider of ['mina-ai', 'knowledge-platform']) prices.writeRule({ id: provider, taskKind: 'ai_chat', provider, model: 'configured-model', billingMetric: 'token', unitPrice: provider === 'mina-ai' ? 0.002 : 0.01, currency: 'credit', priority: 10, activeFrom: '2026-01-01T00:00:00Z' })
  const billing = new BillingService(ledger, { async getStorageOverview() { return { planName: 'Test', quotaBytes: 1, usedBytes: 0 } } })
  const llmTrace = new LlmTraceService(traces, new PricingService(prices), billing)
  const requests: { key: string; body: Record<string, unknown> }[] = [], steps: AssistantRunStepInput[] = [], resolved: string[] = []
  const factory = (providerName: string, apiKey: string) => new OpenAiCompatibleChatModelFactory({ providerName, apiKey, model: 'configured-model', baseUrl: 'https://fixture.example/v1',
    fetch: (async (_url, init) => {
      requests.push({ key: new Headers(init?.headers).get('authorization')!, body: JSON.parse(String(init?.body)) })
      const chunks = [{ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'provider-alias', choices: [{ index: 0, delta: { role: 'assistant', content: '{"private":"catalogue"}' }, finish_reason: null }] },
        { id: 'response', object: 'chat.completion.chunk', created: 1, model: 'provider-alias', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ...(options.usage === false ? [] : [{ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'provider-alias', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }])]
      return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const input: GenerateAssistantMessageInput = { accountId: 'account', userId: 'user', history: [], thread: { id: 'thread' } as ChatThread, locale: 'en', run: { id: 'run', assistantMessageId: 'message', attempt: 1, promptSource: 'user', chainKey: 'production.single_shot', credentialSource: source }, publishStep: step => steps.push(step) }
  let purpose: 'planning' | 'reranking' = 'planning'
  const runtime: KnowledgeRuntimePort = { async bindRun() { return fixed }, async prepareBatch() { return [] }, async resolveTarget(value) {
    const request: Parameters<KnowledgeRunRetrievalModel['generate']>[0] = { purpose, requestKey: `retrieve:${purpose}`, retrievalId: 'retrieval', system: 'Return JSON.', prompt: 'Private knowledge.', signal: value.signal ?? new AbortController().signal, ...(options.dedicated ? { profileVersionId: 'pinned-profile' } : {}) }
    if (options.query) await value.runModel!.embedding({ profileVersionId: 'published-embedding-profile', requestKey: 'query-key', retrievalId: 'retrieval', value: 'Query facts.', signal: request.signal })
    else await value.runModel!.generate(request)
    return { id: 'snapshot', text: '', hash: '', tokenCount: 0, visibility: 'platform_restricted', degradedReason: null, constraints: [] }
  } }
  const scoped = knowledgeRuntimeForRun(runtime, { llmTrace, modelFactory: factory('mina-ai', source === 'user' ? 'user-key' : 'general-platform-key'), timeoutMs: 5000, credentialBinding: { source, ...(source === 'user' ? { versionId: 'pinned-user-version' } : {}) } }, input,
    async (id, mode) => { resolved.push(`${id}:${mode}`); return { modelFactory: factory('knowledge-platform', 'dedicated-key'), temperature: 0 } },
    async id => { resolved.push(id); return { modelId: 'configured-model', dimensions: 3, timeoutMs: 1000, maxInputTokens: 8000, async generate(value, _signal, onDispatch) {
      onDispatch(); requests.push({ key: 'published-embedding-key', body: { value } })
      if (options.failQuery) throw new Error('Embedding failed')
      options.afterQuery?.()
      return { vector: [1, 0, 0], inputTokens: options.usage === false ? null : 7 }
    } } })
  const run = (next: typeof purpose = 'planning') => { purpose = next; return scoped.resolveTarget({ binding: fixed, facts, plan: { targetKey: 'one', stage: 'video_prompt', needs: [], baseKeys: [], avoid: [], unknownFacts: [], summary: '' }, availableTokens: 2200, attempt: 0, ...(options.signal ? { signal: options.signal } : {}) }) }
  return { run, traces, ledger, billing, llmTrace, requests, steps, resolved }
}

test('following user credentials uses the pinned user key without charging platform credits or exposing retrieval JSON', async () => {
  const f = fixture('user', { priced: false })
  await f.run('planning'); await f.run('reranking')
  expect(f.requests.map(request => request.key)).toEqual(['Bearer user-key', 'Bearer user-key'])
  expect(f.traces.calls.map(call => call.purpose)).toEqual(['knowledge_planning', 'knowledge_reranking'])
  expect(f.traces.calls.every(call => call.credentialSource === 'user' && call.credentialVersionId === 'pinned-user-version' && call.visibility === 'platform_restricted')).toBe(true)
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(100)
  expect(f.steps.every(step => step.preview === undefined)).toBe(true)
  expect(await f.llmTrace.listMessageTrace({ accountId: 'account', threadId: 'thread', messageId: 'message' })).toEqual([])
  expect(f.resolved).toEqual([])
})
test('following the general platform model charges its configured model price, not a returned provider alias', async () => {
  const f = fixture('system'); await f.run()
  expect(f.requests[0]?.key).toBe('Bearer general-platform-key')
  expect(f.traces.calls[0]).toMatchObject({ providerName: 'mina-ai', modelId: 'configured-model', totalTokens: 15, credentialSource: 'system' })
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(99.97)
  // Retrying settlement for the exact durable receipt is idempotent.
  const { id, ...record } = f.traces.calls[0]!
  await f.llmTrace.record({ ...record, callId: id })
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(99.97)
})
test('dedicated retrieval models use separate platform credentials and pricing even when the user has BYOK', async () => {
  const f = fixture('user', { dedicated: true }); await f.run()
  expect(f.requests[0]?.key).toBe('Bearer dedicated-key'); expect(f.requests[0]?.body.temperature).toBe(0)
  expect(f.resolved).toEqual(['pinned-profile:planning'])
  expect(f.traces.calls[0]).toMatchObject({ providerName: 'knowledge-platform', modelId: 'configured-model', credentialSource: 'system', totalTokens: 15 })
  expect(f.traces.calls[0]?.credentialVersionId).toBeUndefined()
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(99.85)
})
test('an unpriced platform retrieval model is rejected before provider dispatch', async () => {
  const f = fixture('system', { dedicated: true, priced: false })
  await expect(f.run()).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
  expect(f.requests).toEqual([]); expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(100)
})
test('unpriced query embeddings retain the actionable pricing reason even with user text credentials', async () => {
  const f = fixture('user', { query: true, priced: false })
  await expect(f.run()).rejects.toMatchObject({ cause: { classification: {
    code: 'AI_BILLING_FAILED', messageKey: 'chat_error_knowledge_pricing_missing',
    params: { provider: 'knowledge-platform', model: 'configured-model', reason: 'pricing_rule_not_found' },
  } } })
  expect(f.requests).toEqual([])
  expect(f.traces.calls[0]).toMatchObject({ errorCode: 'KNOWLEDGE_QUERY_NOT_DISPATCHED' })
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(100)
})

test('missing usage fails paid retrieval accounting instead of silently treating the call as free', async () => {
  const f = fixture('system', { usage: false })
  await expect(f.run()).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
  expect(f.requests).toHaveLength(1); expect(f.traces.calls[0]?.finishReason).toBe('stop')
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(100)
})

test('query embeddings charge the owning user even with BYOK and produce an exact AI usage bill once', async () => {
  const f = fixture('user', { query: true }); await f.run()
  expect(f.resolved).toEqual(['published-embedding-profile']); expect(f.requests[0]?.key).toBe('published-embedding-key')
  expect(f.traces.calls[0]).toMatchObject({ purpose: 'knowledge_embedding', modelId: 'configured-model', credentialSource: 'system', inputTokens: 7, outputTokens: 0, totalTokens: 7 })
  const { id, ...record } = f.traces.calls[0]!
  await f.llmTrace.record({ ...record, callId: id })
  expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(99.93)
  const bills = await f.billing.listTransactions({ accountId: 'account', limit: 20, type: 'ai_usage' })
  expect(bills.items).toHaveLength(1); expect(bills.items[0]).toMatchObject({ amount: -0.07, provider: 'knowledge-platform', model: 'configured-model', billingMetric: 'token' })
})

test('zero balance or funds below the reservation bound stop paid calls before dispatch', async () => {
  for (const query of [false, true]) for (const balance of [0, 0.001]) {
    const f = fixture('system', { query, balance, dedicated: true })
    await expect(f.run()).rejects.toBeInstanceOf(InsufficientCreditsError)
    expect(f.requests).toHaveLength(0)
    expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(balance)
  }
})

test('query failure and missing usage release reserved funds without charging or silently returning a vector', async () => {
  for (const failQuery of [false, true]) {
    const f = fixture('system', { query: true, failQuery, usage: false })
    await expect(f.run()).rejects.toThrow()
    expect(f.requests).toHaveLength(1)
    expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBe(100)
    expect((await f.billing.listTransactions({ accountId: 'account', limit: 20, type: 'ai_usage' })).items).toHaveLength(0)
  }
})

test('query cancellation releases unused reservations but settles a completed supplier receipt', async () => {
  for (const stage of ['before', 'during', 'received']) {
    const controller = new AbortController(), canceled = new Error('User canceled')
    if (stage === 'before') controller.abort(canceled)
    const f = fixture('user', { query: true, signal: controller.signal, afterQuery() {
      controller.abort(canceled)
      if (stage === 'during') throw canceled
    } })
    await expect(f.run()).rejects.toThrow('User canceled')
    expect(f.requests).toHaveLength(stage === 'before' ? 0 : 1)
    expect((await f.ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(stage === 'received' ? 99.93 : 100)
    expect((await f.billing.listTransactions({ accountId: 'account', limit: 20, type: 'ai_usage' })).items).toHaveLength(stage === 'received' ? 1 : 0)
  }
})

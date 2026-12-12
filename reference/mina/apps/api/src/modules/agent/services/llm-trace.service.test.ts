import { describe, expect, spyOn, test } from 'bun:test'

import type { ModelCallBudgetPort } from '../../../lib/ai/model-call-budget'
import { FakeAgentLlmCallsRepository, FakeBillingRepository, FakePricingRepository } from '../../../test/doubles'
import { BillingService } from '../../billing/billing.service'
import { PricingService } from '../../pricing/pricing.service'
import type { InsertLlmCallInput } from '../repositories/llm-calls.repository'
import { LlmTraceService } from './llm-trace.service'

class ThrowingLlmCallsRepository extends FakeAgentLlmCallsRepository {
  override async insert(_input: InsertLlmCallInput): Promise<void> {
    throw new Error('trace storage unavailable')
  }
}

describe('LlmTraceService billing', () => {
  const traceRecord = () => ({
    accountId: 'account',
    attempt: 1,
    chainKey: 'writing.storyboard' as const,
    durationMs: 1000,
    finishedAt: new Date('2026-01-01T00:00:01.000Z'),
    inputTokens: 700,
    messageId: 'message_1',
    modelId: 'unknown-model',
    outputTokens: 300,
    providerName: 'mina-ai',
    purpose: 'generate' as const,
    requestMessages: [],
    requestSystem: '',
    responseText: 'ok',
    runId: 'run_1',
    startedAt: new Date('2026-01-01T00:00:00.000Z'),
    stepId: 'step_1',
    threadId: 'thread_1',
    totalTokens: 1000,
  })

  test('personal prompts containing platform knowledge remain private from reservation through repair', async () => {
    const repository = new FakeAgentLlmCallsRepository()
    const service = new LlmTraceService(repository)
    const base = { ...traceRecord(), callId: 'mixed-call', promptSource: 'user' as const, knowledgeContextSnapshotId: 'private-snapshot', requestSystem: 'private knowledge text' }
    await service.begin(base)
    const query = { accountId: base.accountId, threadId: base.threadId, messageId: base.messageId }
    expect(await service.listMessageTrace(query)).toEqual([])
    // Settling a pending reservation without the label cannot downgrade it.
    const { knowledgeContextSnapshotId: _snapshot, ...settled } = base
    await service.record({ ...settled, finishReason: 'stop' })
    await service.record({ ...base, callId: 'repair', purpose: 'repair', errorCode: 'MODEL_ERROR', errorMessage: 'private provider diagnostics' })
    expect(await service.listMessageTrace(query)).toEqual([])
    expect(await service.listMessageTrace(query, true)).toHaveLength(2)
    await service.record({ ...settled, callId: 'personal-call', requestSystem: 'personal prompt' })
    expect((await service.listMessageTrace(query)).map(call => call.id)).toEqual(['personal-call'])
  })

  test('charges successful assistant calls by model token usage', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Free',
        quotaBytes: 1024,
        usedBytes: 0,
      }),
    })
    const pricingService = new PricingService(new FakePricingRepository())
    const service = new LlmTraceService(llmCalls, pricingService, billingService)

    await service.record(traceRecord())

    const transactions = await billingService.listTransactions({
      accountId: 'account',
      billingMetric: 'token',
      limit: 10,
      provider: 'mina-ai',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    expect(transactions.items).toHaveLength(1)
    expect(transactions.items[0]).toMatchObject({
      amount: -10,
      billingMetric: 'token',
      model: 'unknown-model',
      provider: 'mina-ai',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(0)
  })

  test('knowledge reservations survive trace retries at zero available balance and pin their original price', async () => {
    const ledger = new FakeBillingRepository({ account: 10 })
    const billing = new BillingService(ledger, { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
    const prices = new FakePricingRepository(), pricing = new PricingService(prices)
    const traces = new FakeAgentLlmCallsRepository(), service = new LlmTraceService(traces, pricing, billing)
    const record = { ...traceRecord(), purpose: 'knowledge_embedding' as const, callId: 'query-call', diagnostics: { estimatedInputTokens: 1000, maxOutputTokens: 0 } }
    const insert = spyOn(traces, 'insert').mockRejectedValueOnce(new Error('temporary trace write failure'))
    const errorLog = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(service.begin(record)).rejects.toThrow('temporary trace write failure')
      expect((await ledger.getAccountSnapshot('account'))?.creditBalance).toBe(0)
      const rule = (await prices.listRules()).find(rule => rule.provider === record.providerName && rule.taskKind === 'ai_chat')!
      prices.writeRule({ ...rule, unitPrice: 0.5 })
      await service.begin(record)
      await service.record({ ...record, inputTokens: 100, outputTokens: 0, totalTokens: 100, finishReason: 'stop' })
      expect((await ledger.getAccountSnapshot('account'))?.creditBalance).toBe(9)
      const bill = await billing.listTransactions({ accountId: 'account', limit: 10, type: 'ai_usage' })
      expect(bill.items).toHaveLength(1)
      expect(bill.items[0]?.amount).toBe(-1)
    } finally { insert.mockRestore(); errorLog.mockRestore() }
  })

  test('seeded embedding pricing reserves and settles only the actual input usage', async () => {
    const ledger = new FakeBillingRepository({ account: 10 })
    const billing = new BillingService(ledger, { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
    const service = new LlmTraceService(new FakeAgentLlmCallsRepository(), new PricingService(new FakePricingRepository()), billing)
    const record = { ...traceRecord(), callId: 'embedding-call', purpose: 'knowledge_embedding' as const,
      providerName: 'knowledge-platform', modelId: 'text-embedding-3-small', credentialSource: 'system' as const,
      diagnostics: { estimatedInputTokens: 1_000, maxOutputTokens: 0 } }
    await service.begin(record)
    expect((await ledger.getAccountSnapshot('account'))?.creditBalance).toBe(0)
    await service.record({ ...record, inputTokens: 7, outputTokens: 0, totalTokens: 7, finishReason: 'stop' })
    expect((await ledger.getAccountSnapshot('account'))?.creditBalance).toBeCloseTo(9.93)
    const bill = await billing.listTransactions({ accountId: 'account', limit: 10, type: 'ai_usage' })
    expect(bill.items).toHaveLength(1)
    expect(bill.items[0]).toMatchObject({ amount: -0.07, provider: 'knowledge-platform', model: 'text-embedding-3-small' })
  })

  test('distinguishes missing retrieval pricing from other reservation failures', async () => {
    const ledger = new FakeBillingRepository({ account: 10 })
    const billing = new BillingService(ledger, { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
    const record = { ...traceRecord(), purpose: 'knowledge_embedding' as const, credentialSource: 'system' as const,
      providerName: 'knowledge-platform', modelId: 'text-embedding-3-small', diagnostics: { estimatedInputTokens: 1_000, maxOutputTokens: 0 } }
    const unpriced = new LlmTraceService(new FakeAgentLlmCallsRepository(), new PricingService(new FakePricingRepository([])), billing)
    await expect(unpriced.begin(record)).rejects.toMatchObject({ classification: {
      code: 'AI_BILLING_FAILED', messageKey: 'chat_error_knowledge_pricing_missing', retryable: false,
      params: { reason: 'pricing_rule_not_found', provider: 'knowledge-platform', model: 'text-embedding-3-small' },
    } })
    const priced = new LlmTraceService(new FakeAgentLlmCallsRepository(), new PricingService(new FakePricingRepository()), billing)
    const reserve = spyOn(billing, 'reserveCredits').mockRejectedValue(new Error('private ledger failure'))
    try {
      await expect(priced.begin(record)).rejects.toMatchObject({ classification: {
        code: 'AI_BILLING_FAILED', messageKey: 'chat_error_ai_billing_failed', params: { reason: 'reservation_failed' },
      } })
      expect((await ledger.getAccountSnapshot('account'))?.creditBalance).toBe(10)
    } finally { reserve.mockRestore() }
  })

  test('a pending trace exists before the response, updates in place, and bills only on completion', async () => {
    const repository = new FakeAgentLlmCallsRepository(), billingRepository = new FakeBillingRepository({ account: 10 })
    const billing = new BillingService(billingRepository, { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
    const service = new LlmTraceService(repository, new PricingService(new FakePricingRepository()), billing)
    const record = { ...traceRecord(), callId: 'pending_call' }
    await service.begin(record)
    expect(repository.calls).toHaveLength(1)
    expect(repository.calls[0]?.finishReason).toBe('pending')
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(10)
    await service.record({ ...record, finishReason: 'stop' })
    expect(repository.calls).toHaveLength(1)
    expect(repository.calls[0]?.finishReason).toBe('stop')
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(0)
  })

  test('uses a stable billing idempotency key for the same trace record', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Free',
        quotaBytes: 1024,
        usedBytes: 0,
      }),
    })
    const pricingService = new PricingService(new FakePricingRepository())
    const service = new LlmTraceService(llmCalls, pricingService, billingService)
    const record = traceRecord()

    await service.record(record)
    await service.record(record)

    const transactions = await billingService.listTransactions({
      accountId: 'account',
      limit: 10,
      sourceType: 'ai_call',
      type: 'ai_usage',
    })
    expect(transactions.items).toHaveLength(1)
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(0)
  })

  test('charges assistant calls with the configured provider name', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Free',
        quotaBytes: 1024,
        usedBytes: 0,
      }),
    })
    const pricingService = new PricingService(new FakePricingRepository([
      {
        activeFrom: '2026-01-01T00:00:00.000Z',
        billingMetric: 'token',
        currency: 'credit',
        id: 'price_gateway_model_token',
        model: 'gateway-model',
        priority: 10,
        provider: 'gateway-ai',
        taskKind: 'ai_chat',
        unitPrice: 0.002,
      },
      {
        activeFrom: '2026-01-01T00:00:00.000Z',
        billingMetric: 'token',
        currency: 'credit',
        id: 'price_mina_default_token',
        model: 'default',
        priority: 1,
        provider: 'mina-ai',
        taskKind: 'ai_chat',
        unitPrice: 0.001,
      },
    ]))
    const service = new LlmTraceService(llmCalls, pricingService, billingService)

    await service.record({
      ...traceRecord(),
      modelId: 'gateway-model',
      providerName: 'gateway-ai',
    })

    expect(llmCalls.calls[0]).toMatchObject({
      modelId: 'gateway-model',
      providerName: 'gateway-ai',
    })
    const transactions = await billingService.listTransactions({
      accountId: 'account',
      billingMetric: 'token',
      limit: 10,
      model: 'gateway-model',
      provider: 'gateway-ai',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    expect(transactions.items).toHaveLength(1)
    expect(transactions.items[0]).toMatchObject({
      amount: -2,
      model: 'gateway-model',
      provider: 'gateway-ai',
    })
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(8)
  })

  test('refuses unrecorded generation or billing when durable trace storage is unavailable', async () => {
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billing = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }),
    })
    const service = new LlmTraceService(new ThrowingLlmCallsRepository(), new PricingService(new FakePricingRepository()), billing)
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(service.begin(traceRecord())).rejects.toThrow('trace storage unavailable')
      await expect(service.record(traceRecord())).rejects.toThrow('trace storage unavailable')
      expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(10)
      // Failed-call diagnostics cannot replace the original generation error.
      await service.record({ ...traceRecord(), errorCode: 'AI_PROVIDER_TIMEOUT' })
    } finally { consoleError.mockRestore() }
  })

  test('does not fail or write a usage transaction for zero-cost token pricing', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Free',
        quotaBytes: 1024,
        usedBytes: 0,
      }),
    })
    const pricingService = new PricingService(new FakePricingRepository([
      {
        activeFrom: '2026-01-01T00:00:00.000Z',
        billingMetric: 'token',
        currency: 'credit',
        id: 'price_ai_chat_free_token',
        model: 'default',
        priority: 1,
        provider: 'mina-ai',
        taskKind: 'ai_chat',
        unitPrice: 0,
      },
    ]))
    const service = new LlmTraceService(llmCalls, pricingService, billingService)

    const { modelId: _modelId, ...recordWithoutModel } = traceRecord()
    await service.record(recordWithoutModel)

    const transactions = await billingService.listTransactions({
      accountId: 'account',
      limit: 10,
      sourceType: 'ai_call',
      type: 'ai_usage',
    })
    expect(transactions.items).toHaveLength(0)
    expect(llmCalls.calls).toHaveLength(1)
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(10)
  })

  test('persists BYOK traces with the pinned version but never debits credits', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 0 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }),
    })
    const service = new LlmTraceService(
      llmCalls,
      new PricingService(new FakePricingRepository()),
      billingService,
    )

    await service.record({
      ...traceRecord(),
      credentialSource: 'user',
      credentialVersionId: 'credential_version_1',
    })

    expect(llmCalls.calls[0]).toMatchObject({
      credentialSource: 'user', credentialVersionId: 'credential_version_1',
    })
    expect((await billingRepository.listTransactions({ accountId: 'account', limit: 10 })).items).toEqual([])
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(0)
  })

  test('BYOK skips platform pricing and credit reservations while recording task usage', async () => {
    const repository = new FakeAgentLlmCallsRepository()
    const pricing = new PricingService(new FakePricingRepository())
    const estimate = spyOn(pricing, 'estimate')
    const admissions: Array<Parameters<ModelCallBudgetPort['reserve']>[0]> = []
    const settlements: Array<Parameters<ModelCallBudgetPort['settle']>[0]> = []
    const budget: ModelCallBudgetPort = {
      reserve: async input => { admissions.push(input); return input.platformBilled === false ? 'reserved' : 'exceeded' },
      settle: async input => { settlements.push(input) },
    }
    const service = new LlmTraceService(repository, pricing, undefined, undefined, budget)
    const record = { ...traceRecord(), callId: 'byok-budget', credentialSource: 'user' as const,
      diagnostics: { estimatedInputTokens: 700, maxOutputTokens: 300 } }
    try {
      await service.begin(record)
      await service.record({ ...record, finishReason: 'stop' })
      expect(estimate).not.toHaveBeenCalled()
      expect(admissions).toHaveLength(1)
      expect(admissions[0]).toMatchObject({ platformBilled: false, estimatedInputTokens: 700, estimatedOutputTokens: 300 })
      expect(admissions[0]).not.toHaveProperty('estimatedCredits')
      expect(settlements).toEqual([{ callId: record.callId, status: 'settled', inputTokens: 700, outputTokens: 300 }])
      await expect(service.begin({ ...record, callId: 'platform-budget', credentialSource: 'system' })).rejects.toMatchObject({
        classification: { code: 'AGENT_BUDGET_EXCEEDED', params: { reason: 'credit_budget' } },
      })
      expect(admissions[1]).toMatchObject({ platformBilled: true, estimatedCredits: 10 })
      expect(estimate).toHaveBeenCalled()
    } finally { estimate.mockRestore() }
  })

  test('sanitizes failed BYOK traces at the persistence boundary', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const service = new LlmTraceService(llmCalls)

    await service.record({
      ...traceRecord(),
      credentialSource: 'user',
      credentialVersionId: 'credential_version_1',
      errorCode: 'AI_PROVIDER_UNAVAILABLE',
      errorMessage: 'sensitive upstream response body',
      responseText: 'partial sensitive response',
    })

    expect(JSON.stringify(llmCalls.calls[0])).not.toContain('sensitive')
    expect(llmCalls.calls[0]).toMatchObject({ responseText: '' })
  })

  test('a BYOK call refused by Mina itself keeps Mina\'s own words, not a provider-failure label', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    await new LlmTraceService(llmCalls).record({
      ...traceRecord(),
      credentialSource: 'user',
      errorCode: 'CHAT_OPERATION_FAILED',
      errorMessage: 'The token allowance for this period is used up.',
      errorOrigin: 'application',
    })
    expect(llmCalls.calls[0]?.errorMessage).toBe('The token allowance for this period is used up.')
  })

  test('a failed platform trace keeps its message with credential-shaped text masked', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    await new LlmTraceService(llmCalls).record({
      ...traceRecord(),
      credentialSource: 'system',
      errorCode: 'AI_PROVIDER_AUTH_FAILED',
      errorMessage: 'Incorrect API key provided: sk-proj-Zx9aQ2lmP0vR7tYk. Request id: 021789545911120770d3492782dd10cc',
    })
    const message = llmCalls.calls[0]?.errorMessage
    expect(message).toContain('Incorrect API key provided: ***')
    expect(message).not.toContain('Zx9aQ2lmP0vR7tYk')
    expect(message).toContain('Request id: 021789545911120770d3492782dd10cc')
  })

  test('fails the assistant call when token usage cannot be billed', async () => {
    const llmCalls = new FakeAgentLlmCallsRepository()
    const billingRepository = new FakeBillingRepository({ account: 0 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Free',
        quotaBytes: 1024,
        usedBytes: 0,
      }),
    })
    const pricingService = new PricingService(new FakePricingRepository())
    const service = new LlmTraceService(llmCalls, pricingService, billingService)
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})

    try {
      await expect(service.record(traceRecord())).rejects.toMatchObject({
        classification: {
          code: 'AI_BILLING_FAILED',
          messageKey: 'chat_error_ai_billing_failed',
          retryable: false,
        },
      })
      expect(llmCalls.calls).toHaveLength(1)
      expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(0)
    } finally {
      consoleError.mockRestore()
    }
  })
})

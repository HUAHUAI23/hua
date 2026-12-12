import { expect, test } from 'bun:test'
import { createEvalProvider } from '../../test/fixtures/agent-eval-provider'
import { runRuntimeEval, runtimeEvalCases } from '../../test/fixtures/agent-runtime-eval'
import { OpenAiCompatibleChatModelFactory } from '../chat/ai-chat-provider'

for (const scenario of runtimeEvalCases) test(`full runtime evaluation: ${scenario.id}`, async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const provider = createEvalProvider(scenario)
  try {
    const result = await runRuntimeEval({ scenario, databaseUrl: process.env.MINA_POSTGRES_TEST_DATABASE_URL!, mode: 'fixture',
      modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local', baseUrl: provider.baseUrl, model: 'fixture', providerName: 'fixture', supportsToolCalling: true }),
    })
    expect(result.passed).toBe(true)
    expect(result.modelRequests).toBeLessThanOrEqual(scenario.requestLimit)
    if (scenario.id === 'catalog-long') {
      expect(result.saved).toBe(24)
      expect(result.wrong).toBe(0)
      expect(result.metrics.turnCount).toBeGreaterThan(3)
      expect(provider.counts().summaries).toBeGreaterThan(0)
      expect(result.handoffThroughSeq).toBeGreaterThan(0)
    }
    if (scenario.kind === 'stall') expect(result.metrics.noProgressCorrectionCount).toBe(1)
    if (scenario.kind === 'unknown') expect(result.providerSubmissions).toBe(1)
  } finally { await provider.server.stop(true) }
}, 30_000)

test('the evaluator rejects premature delivery and stops the model at its shared request budget', async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  for (const behavior of ['premature', 'complete'] as const) {
    const scenario = runtimeEvalCases[0], provider = createEvalProvider(scenario, behavior)
    try {
      const result = await runRuntimeEval({ scenario, databaseUrl: process.env.MINA_POSTGRES_TEST_DATABASE_URL!, mode: 'fixture', maxModelRequests: 2,
        modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local', baseUrl: provider.baseUrl, model: 'fixture', providerName: 'fixture', supportsToolCalling: true }),
      })
      expect(result.passed).toBe(false)
      expect(result.modelRequests).toBeLessThanOrEqual(2)
      expect(result.status).toBe('blocked')
      expect(result.stopReason).toBe('model_budget_exceeded')
      expect(provider.counts().requests).toBe(2)
    } finally { await provider.server.stop(true) }
  }
}, 20_000)

import { expect, test } from 'bun:test'
import { defaultModelExecutionLimits } from '../../../lib/ai/call-policy'
import { ModelProviderQueue, type ModelProviderAdmission } from '../../../lib/ai/provider-queue'
import { AiSdkScriptModelGateway, OpenAiCompatibleScriptModelFactory, type ScriptLlmTraceSink } from './ai-sdk-model-gateway'
import type { ScriptStreamingModelInput } from './model-gateway'

const input: ScriptStreamingModelInput = {
  outputLocale: 'en', stableSystem: 'Write a line.', user: 'Hello', tier: 'main',
  trace: { accountId: 'account', scriptId: 'script', stepRunId: 'step', attempt: 0, purpose: 'creative' },
}
const textResponse = () => {
  const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({
    id: 'mock', created: 1, object: 'chat.completion.chunk', model: 'writer', choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`
  return new Response(chunk({ content: 'A complete line.' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}
const subject = () => {
  const queue = new ModelProviderQueue(1)
  let requests = 0
  const waits: Array<number | undefined> = [], traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
  // Compress the old one-minute default to 20 ms; explicit batch budgets still use the real queue.
  const admission: ModelProviderAdmission = {
    capacity: slots => queue.capacity(slots),
    acquire: (key, request) => {
      waits.push(request?.maximumWaitMs)
      return queue.acquire(key, { ...request, maximumWaitMs: request?.maximumWaitMs ?? 20 })
    },
  }
  const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'mock-key', baseUrl: 'https://mock.invalid/v1', mainModel: 'writer',
    providerName: 'mock', timeoutMs: 1000, admission,
    executionLimits: { ...defaultModelExecutionLimits(), firstChunkTimeoutMs: 20, streamTimeoutMs: 1000 },
    fetch: (async () => { requests++; return textResponse() }) as unknown as typeof fetch })
  const gateway = new AiSdkScriptModelGateway(factory, { record: async trace => { traces.push(trace) } })
  return { gateway, waits, traces, requests: () => requests, hold: () => queue.acquire(factory.concurrencyKey()) }
}

test('batch admission survives the old queue wait and starts first-chunk timing only after admission', async () => {
  const s = subject(), held = await s.hold()
  const result = s.gateway.generateCreativeText({ ...input, batch: true })
  setTimeout(() => held.release(), 65)
  try {
    expect((await result).value).toBe('A complete line.')
    expect(s.waits).toEqual([1000])
    expect(s.requests()).toBe(1)
    expect(s.traces[0]?.diagnostics?.queueWaitMs).toBeGreaterThanOrEqual(40)
    expect(s.traces[0]?.errorCode).toBeUndefined()
  } finally { held.release() }
})

test('an ordinary creative call retains its short queue policy and records a local unsent timeout', async () => {
  const s = subject(), held = await s.hold()
  try {
    await expect(s.gateway.generateCreativeText(input)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT',
      details: { phase: 'queue', failureSource: 'local_timeout', requestOutcome: 'not_sent' } })
    expect(s.waits).toEqual([undefined])
    expect(s.requests()).toBe(0)
    expect(s.traces).toHaveLength(1)
    expect(s.traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_TIMEOUT', usage: { promptTokens: 0, completionTokens: 0 },
      diagnostics: { failurePhase: 'queue', failureSource: 'local_timeout', requestOutcome: 'not_sent', providerRequestStarted: false, usageKnown: true } })
  } finally { held.release() }
})

test('the earlier round deadline bounds a longer batch queue budget', async () => {
  const s = subject(), held = await s.hold()
  try {
    await expect(s.gateway.generateCreativeText({ ...input, batch: true, deadlineAt: Date.now() + 15 }))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'queue', requestOutcome: 'not_sent' } })
    expect(s.requests()).toBe(0)
    expect(s.traces[0]?.diagnostics?.failurePhase).toBe('queue')
  } finally { held.release() }
})

test('cancelling a queued batch never makes a late provider request and releases the waiter', async () => {
  const s = subject(), held = await s.hold(), controller = new AbortController()
  const result = s.gateway.generateCreativeText({ ...input, batch: true, abortSignal: controller.signal }).catch(error => error)
  const reason = new Error('SCRIPT_STEP_CANCELLED')
  setTimeout(() => controller.abort(reason), 10)
  try {
    expect(await result).toBe(reason)
    expect(s.requests()).toBe(0)
    expect(s.traces[0]).toMatchObject({ errorCode: 'SCRIPT_STEP_CANCELLED',
      diagnostics: { failurePhase: 'queue', requestOutcome: 'not_sent', providerRequestStarted: false } })
  } finally { held.release() }
  expect((await s.gateway.generateCreativeText({ ...input, batch: true })).value).toBe('A complete line.')
  expect(s.requests()).toBe(1)
})

test('batch capacity follows live configured concurrency and the bound pool slots', async () => {
  const limits = { concurrency: 4, maximumWaiting: 64 }
  let slots = 2
  class PoolFactory extends OpenAiCompatibleScriptModelFactory { concurrencySlots() { return slots } }
  const gateway = new AiSdkScriptModelGateway(new PoolFactory({ providerName: 'mock', timeoutMs: 1000,
    apiKey: 'mock-key', baseUrl: 'https://mock.invalid/v1', mainModel: 'writer', admission: new ModelProviderQueue(() => limits) }))
  const capacity = await gateway.batchConcurrency('account', { source: 'system' }, 'main')
  expect(capacity()).toBe(8)
  limits.concurrency = 5
  expect(capacity()).toBe(10)
  slots = 3
  expect(capacity()).toBe(15)
})

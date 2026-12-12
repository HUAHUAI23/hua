import { describe,expect,test } from 'bun:test'
import type { ModelPreferencesService } from '../../language-models/model-preferences.service'
import type { PlatformChannelDirectory } from '../../ai-routing/platform-channel-directory'
import { standaloneRoutingRuntime } from '../../ai-routing/routing-runtime'
import { z } from 'zod'

import type { AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import { accountPoolResolver, llmConnection } from '../../../test/doubles/ai-credentials/account-pool-resolver'
import { AiSdkScriptModelGateway,OpenAiCompatibleScriptModelFactory,ScriptModelBindingResolver,type ScriptLlmTraceSink } from './ai-sdk-model-gateway'
import { scriptModelFailureUsage } from './model-failure-usage'
import { mandatoryOutputLanguageProtocol } from '../../../lib/ai/output-language'
import { DEFAULT_USER_MODEL_CONCURRENCY, type ModelCallProgress } from '@mina/contracts/schemas/model-call'
import { classifyChatAssistantError } from '../../chat/chat-error-classifier'
import { scriptFailureCode } from '../failure-code'
import { modelFailureDetails } from '../../../lib/ai/model-errors'

describe('OpenAiCompatibleScriptModelFactory', () => {
  test('account preferences set independent canonical tiers; a script override only changes writing and unavailable review does not fallback', async () => {
    const connection = llmConnection('models', { mainModel: 'legacy-default' })
    connection.providerConfig.allowedModels = ['writer', 'fast', 'review', 'script-override']
    const { resolver: credentials } = accountPoolResolver([connection])
    const effective = { script: { model: 'writer' }, fast: { model: 'fast' }, review: { model: 'review' } }
    const preferences = { view: async () => ({ effective, items: ['writer', 'fast', 'review', 'script-override'].map(id => ({ id })) }) } as unknown as ModelPreferencesService
    const resolver = new ScriptModelBindingResolver(credentials,
      new OpenAiCompatibleScriptModelFactory({ providerName: 'system', timeoutMs: 100 }),
      { async request() { throw new Error('no call expected') } }, undefined, 100, undefined, undefined, undefined, {
        directory: {} as PlatformChannelDirectory, runtime: standaloneRoutingRuntime(), preferences,
      })
    const normal = await resolver.resolve('account_1', { source: 'user' })
    expect(['main', 'fast', 'judge'].map(tier => normal.factory.modelId(tier as 'main' | 'fast' | 'judge'))).toEqual(['writer', 'fast', 'review'])
    const override = await resolver.resolve('account_1', { source: 'user', model: 'script-override' })
    expect(override.factory.modelId('main')).toBe('script-override')
    expect(override.factory.modelId('fast')).toBe('fast')
    expect(override.factory.modelId('judge')).toBe('review')
    effective.review.model = 'missing-review'
    const unavailable = await resolver.resolve('account_1', { source: 'user' })
    expect(unavailable.factory.modelId('main')).toBe('writer')
    expect(() => unavailable.factory.create('judge')).toThrow('missing-review')
    await expect(resolver.resolve('account_1', { source: 'user', model: 'unknown-override' })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
  })

  test('falls back fast and judge tiers to the configured main model', () => {
    const factory = new OpenAiCompatibleScriptModelFactory({
      apiKey: 'key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 100,
    })
    expect(factory.modelId('fast')).toBe('main')
    expect(factory.modelId('main')).toBe('main')
    expect(factory.modelId('judge')).toBe('main')
  })

  test('allows independent fast and judge models', () => {
    const factory = new OpenAiCompatibleScriptModelFactory({
      fastModel: 'fast', judgeModel: 'judge', mainModel: 'main', providerName: 'test', timeoutMs: 100,
    })
    expect(factory.modelId('fast')).toBe('fast')
    expect(factory.modelId('judge')).toBe('judge')
    expect(factory.create('main')).toBeUndefined()
  })

  test('builds every script tier from the account’s current connections', async () => {
    const { resolver: credentials, calls } = accountPoolResolver([llmConnection('models', { mainModel: 'main-v1', fastModel: 'fast-v1' })])
    const systemFactory = new OpenAiCompatibleScriptModelFactory({
      providerName: 'system', timeoutMs: 100,
    })
    const resolver = new ScriptModelBindingResolver(credentials, systemFactory, {
      async request() { throw new Error('not called while binding') },
    })

    const binding = await resolver.resolve('account_1', { source: 'user' })

    expect(calls).toEqual([{ accountId: 'account_1', capability: 'llm', provider: 'openai_compatible' }])
    expect(binding).toMatchObject({ credentialSource: 'user' })
    expect(binding.factory.modelId('main')).toBe('main-v1')
    expect(binding.factory.modelId('fast')).toBe('fast-v1')
    // No judge model of its own: the connection answers with its main model.
    expect(binding.factory.modelId('judge')).toBe('main-v1')
  })

  test('a script’s chosen model takes the writing tier on the account’s connections; the other tiers keep theirs', async () => {
    const { resolver: credentials } = accountPoolResolver([llmConnection('models', { mainModel: 'main-v1', fastModel: 'fast-v1' })])
    const resolver = new ScriptModelBindingResolver(credentials, new OpenAiCompatibleScriptModelFactory({ providerName: 'system', timeoutMs: 100 }), {
      async request() { throw new Error('not called while binding') },
    })

    const binding = await resolver.resolve('account_1', { source: 'user', model: 'claude-sonnet-5-5' })

    expect(binding.factory.modelId('main')).toBe('claude-sonnet-5-5')
    expect(binding.factory.modelId('fast')).toBe('fast-v1')
  })
})

describe('AiSdkScriptModelGateway paid call boundary', () => {
  const input = {
    outputLocale: 'en' as const,
    schema: z.object({ text: z.string() }), stableSystem: 'Return JSON.', user: 'Write a line.', tier: 'main' as const,
    trace: { accountId: 'account_1', scriptId: 'script_1', stepRunId: 'step_1', attempt: 0, purpose: 'step' as const },
  }
  const response = (content: string) => Response.json({
    id: 'completion_1', created: 1, model: 'main', object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, completion_tokens_details: { reasoning_tokens: 4 } },
  })
  const setup = (fetcher: (request: string | URL | Request, init?: RequestInit) => Promise<Response>, sink?: ScriptLlmTraceSink) => {
    const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
    const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({
      apiKey: 'test-key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 1_000,
      fetch: fetcher as typeof fetch,
    }), sink ?? { async record(value) { traces.push(value) } })
    return { gateway, traces }
  }

  test('concurrent calls keep transport observations and effective progress scoped to their own call', async () => {
    const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
    const progress = new Map<string, ModelCallProgress[]>()
    const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({
      apiKey: 'key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 1000,
      fetch: (async (_request, init) => {
        const request = JSON.parse(String(init?.body))
        const second = JSON.stringify(request.messages).includes('second request')
        const contents = second ? ['aa', 'bbb', 'cccc'] : ['x']
        const encode = (delta: unknown, finish_reason: string | null) => new TextEncoder().encode(`data: ${JSON.stringify({
          id: 'chunk', created: 1, model: 'main', object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`)
        return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
          for (const content of contents) {
            await new Promise(resolve => setTimeout(resolve, second ? 9 : 4))
            controller.enqueue(encode({ content }, null))
          }
          controller.enqueue(encode({}, 'stop'))
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
          controller.close()
        } }), { headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch,
    }), { async record(trace) { traces.push(trace) } }, undefined, async (_trace, snapshot) => {
      const snapshots = progress.get(snapshot.modelCallId!) ?? []
      snapshots.push(snapshot); progress.set(snapshot.modelCallId!, snapshots)
    })
    const results = await Promise.all(['first', 'second'].map(callId => gateway.generateCreativeText({ ...input,
      user: `${callId} request`, trace: { ...input.trace, callId } })))
    expect(results.map(result => result.value)).toEqual(['x', 'aabbbcccc'])
    for (const [index, callId] of ['first', 'second'].entries()) {
      const snapshots = progress.get(callId)!
      expect(snapshots[0]?.modelState).toBe('queued')
      expect(snapshots.some(snapshot => snapshot.modelState === 'waiting')).toBe(true)
      expect(snapshots.at(-1)).toMatchObject({ modelCallFinished: true, modelState: 'text',
        modelTextCharacters: index === 0 ? 1 : 9, modelProgressEvents: index === 0 ? 1 : 3 })
      const diagnostics = traces.find(trace => trace.trace.callId === callId)?.diagnostics
      expect(diagnostics).toMatchObject({ progressEvents: index === 0 ? 1 : 3, textEvents: index === 0 ? 1 : 3 })
      expect(diagnostics?.responseHeadersMs).toBeDefined()
      expect(diagnostics?.transportEvents).toBe(index === 0 ? 3 : 5)
      expect(diagnostics?.firstTextMs).toBeDefined()
    }
    expect(JSON.stringify([...progress.values()])).not.toContain('Return JSON')
  })

  for (const mode of ['extractStructuredData', 'generateCreativeText'] as const) test(`${mode}: progress persistence failure is local and cannot masquerade as an upstream failure`, async () => {
    let calls = 0
    const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
    const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({
      apiKey: 'key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 1000,
      fetch: (async () => { calls++; return response('{"text":"ok"}') }) as unknown as typeof fetch,
    }), { async record(trace) { traces.push(trace) } }, undefined, async (_trace, snapshot) => {
      if (snapshot.modelState !== 'queued') throw new Error('database unavailable')
    })
    await expect(gateway[mode](input)).rejects.toMatchObject({ code: 'AI_RESPONSE_PERSIST_FAILED' })
    expect(calls).toBeLessThanOrEqual(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ errorCode: 'AI_RESPONSE_PERSIST_FAILED', diagnostics: { failurePhase: 'persist' } })
  })

  test('a stalled progress store cannot hold a completed response past the call deadline', async () => {
    let calls = 0
    const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({
      apiKey: 'key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 1000,
      fetch: (async () => { calls++; return response('{"text":"ok"}') }) as unknown as typeof fetch,
    }), undefined, undefined, async (_trace, snapshot) => {
      if (snapshot.modelState !== 'queued' && !snapshot.modelCallFinished) await new Promise<void>(() => {})
    })
    const startedAt = Date.now()
    await expect(gateway.extractStructuredData({ ...input, deadlineAt: Date.now() + 60 })).rejects.toMatchObject({
      code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'total', failureSource: 'local_timeout', requestOutcome: 'unknown' },
    })
    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(calls).toBe(1)
  })

  for (const mode of ['extractStructuredData', 'generateCreativeText'] as const) test(`${mode}: a retryable provider failure makes exactly one HTTP request`, async () => {
    let calls = 0
    const { gateway, traces } = setup(async () => { calls += 1; return Response.json({ error: { message: 'unavailable' } }, { status: 503 }) })
    await expect(gateway[mode](input)).rejects.toThrow()
    expect(calls).toBe(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]?.errorCode).toBeDefined()
  })

  for (const mode of ['extractStructuredData', 'generateCreativeText'] as const) {
    for (const source of ['system', 'user'] as const) test(`${mode}: ${source} classified provider failure keeps the upstream request ID`, async () => {
      const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
      const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
        mainModel: 'main', providerName: 'test', timeoutMs: 1000,
        fetch: (async () => Response.json({ error: { message: 'unavailable' } }, { status: 503, headers: { 'x-request-id': 'req_upstream-42' } })) as unknown as typeof fetch })
      const resolver = { async resolve() { return { credentialSource: source, factory } } } as unknown as ScriptModelBindingResolver
      const gateway = new AiSdkScriptModelGateway(factory, { async record(row) { traces.push(row) } }, resolver)
      await expect(gateway[mode]({ ...input, credentialBinding: { source } })).rejects.toThrow()
      expect(traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_UNAVAILABLE',
        diagnostics: { providerRequestId: 'req_upstream-42', classificationStatus: 'classified', httpStatus: 503 } })
    })
    for (const source of ['system', 'user'] as const) test(`${mode}: ${source} unknown upstream failure is consistent across call, task, step and chat`, async () => {
      let calls = 0
      const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
      const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
        mainModel: 'main', providerName: 'test', timeoutMs: 1000,
        fetch: (async () => { calls++; throw Object.assign(new Error('PRIVATE_PROVIDER_PAYLOAD'), { code: 'unfamiliar_transport_error' }) }) as unknown as typeof fetch })
      const resolver = { async resolve() { return { credentialSource: source, factory } } } as unknown as ScriptModelBindingResolver
      const gateway = new AiSdkScriptModelGateway(factory, { async record(row) { traces.push(row) } }, resolver)
      const error = await gateway[mode]({ ...input, credentialBinding: { source } }).catch((error: unknown) => error)
      expect(scriptFailureCode(error)).toBe('AI_PROVIDER_REQUEST_FAILED')
      expect(classifyChatAssistantError(error).code).toBe('AI_PROVIDER_REQUEST_FAILED')
      expect(traces).toHaveLength(1)
      expect(traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_REQUEST_FAILED',
        diagnostics: { classificationVersion: 2, classificationStatus: 'unclassified', failureSource: 'upstream', requestOutcome: 'unknown' } })
      expect(classifyChatAssistantError(error).params?.errorId).toBe(traces[0]?.diagnostics?.errorId)
      expect(classifyChatAssistantError(error).params?.failureGroup).toBe(traces[0]?.diagnostics?.failureGroup)
      expect(JSON.stringify(traces)).not.toContain('PRIVATE_PROVIDER_PAYLOAD')
      expect(calls).toBe(1)
    })
    for (const source of ['system', 'user'] as const) test(`${mode}: ${source} exhausted balance says whose account ran out`, async () => {
      const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
        mainModel: 'main', providerName: 'test', timeoutMs: 1000,
        fetch: (async () => Response.json({ error: { type: 'insufficient_balance', message: 'balance not enough' } }, { status: 402 })) as unknown as typeof fetch })
      const resolver = { async resolve() { return { credentialSource: source, factory } } } as unknown as ScriptModelBindingResolver
      const gateway = new AiSdkScriptModelGateway(factory, { async record() {} }, resolver)
      const error = await gateway[mode]({ ...input, credentialBinding: { source } }).catch((error: unknown) => error)
      expect(scriptFailureCode(error)).toBe('AI_PROVIDER_QUOTA_EXHAUSTED')
      // The script recovery card reads this to say "your own account" or "the platform's", not just "a quota".
      expect(modelFailureDetails(error)).toMatchObject({ credentialSource: source, httpStatus: 402 })
    })
    test(`${mode}: a BYOK preflight failure keeps its local cause and never calls the provider`, async () => {
      let calls = 0
      const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
      const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
        mainModel: 'main', providerName: 'test', timeoutMs: 1000,
        fetch: (async () => { calls++; throw new Error('Unexpected HTTP') }) as unknown as typeof fetch })
      const resolver = { async resolve() { return { credentialSource: 'user', factory } } } as unknown as ScriptModelBindingResolver
      const gateway = new AiSdkScriptModelGateway(factory, { async record(row) { traces.push(row) } }, resolver)
      await expect(gateway[mode]({ ...input, credentialBinding: { source: 'user' },
        beforeCall: async () => { throw new Error('SCRIPT_GENERATION_ROUND_STALE') } })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
      expect(calls).toBe(0)
      expect(traces).toHaveLength(1)
      expect(traces[0]).toMatchObject({ errorCode: 'SCRIPT_GENERATION_ROUND_STALE', diagnostics: { failurePhase: 'preflight' } })
    })
    for (const source of ['user', 'system'] as const) test(`${mode}: ${source} context overflow is classified without retry or private response leakage`, async () => {
      let calls = 0
      const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
      const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
        mainModel: 'main', providerName: 'test', timeoutMs: 1000,
        fetch: (async () => { calls++; return Response.json({ error: { code: 'context_length_exceeded',
          message: 'Invalid response_format request: maximum context length exceeded: PRIVATE_PROMPT_AND_ENDPOINT' } }, { status: 400 }) }) as unknown as typeof fetch })
      const resolver = { async resolve() { return { credentialSource: source, factory } } } as unknown as ScriptModelBindingResolver
      const gateway = new AiSdkScriptModelGateway(factory, { async record(row) { traces.push(row) } }, resolver)
      const error = await gateway[mode]({ ...input, credentialBinding: { source } }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).name).toBe('AI_CONTEXT_TOO_LARGE')
      expect((error as Error).message).not.toContain('PRIVATE_PROMPT_AND_ENDPOINT')
      expect(calls).toBe(1)
      expect(traces).toHaveLength(1)
      expect(traces[0]?.errorCode).toBe('AI_CONTEXT_TOO_LARGE')
      expect(JSON.stringify(traces)).not.toContain('PRIVATE_PROMPT_AND_ENDPOINT')
    })
  }

  test('queued reviews reject a changed model configuration before HTTP and enforce the output cap', async () => {
    let calls = 0, body: Record<string, unknown> = {}
    const { gateway, traces } = setup(async (_request, init) => { calls++; body = JSON.parse(String(init?.body)); return response('{"text":"ok"}') })
    const identity = await gateway.describe('account_1', { source: 'system' }, 'judge')
    await expect(gateway.extractStructuredData({ ...input, tier: 'judge', expectedConfigurationHash: 'old-configuration' })).rejects.toThrow('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED')
    expect(calls).toBe(0)
    await expect(gateway.extractStructuredData({ ...input, beforeCall: async () => { throw new Error('OWNER_LOST') } })).rejects.toThrow('OWNER_LOST')
    expect(calls).toBe(0)
    await gateway.extractStructuredData({ ...input, tier: 'judge', expectedConfigurationHash: identity.configurationHash, maxOutputTokens: 321 })
    expect(calls).toBe(1); expect(body.max_tokens).toBe(321)
    expect(traces.at(-1)?.diagnostics?.reasoningTokens).toBe(4)
  })

  test('an account with no usable connection left cannot fall back to the platform model', async () => {
    let calls = 0, resolves = 0
    const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'platform-key', baseUrl: 'https://example.test/v1', mainModel: 'main', providerName: 'test', timeoutMs: 100,
      fetch: (async () => { calls++; return response('{"text":"ok"}') }) as unknown as typeof fetch })
    const resolver = new ScriptModelBindingResolver({ resolveActive: async () => { resolves++; throw new Error('CREDENTIAL_REVOKED') } } as unknown as AiCredentialResolver, factory,
      { request: async () => { calls++; throw new Error('Must not contact provider') } })
    const gateway = new AiSdkScriptModelGateway(factory, undefined, resolver)
    await expect(gateway.extractStructuredData({ ...input, credentialBinding: { source: 'user' } })).rejects.toThrow('CREDENTIAL_REVOKED')
    expect(resolves).toBe(1); expect(calls).toBe(0)
  })

  test('a stalled ownership check is cancellable and releases shared provider capacity before any paid call', async () => {
    let calls = 0
    const { gateway } = setup(async () => { calls++; return response('{"text":"ok"}') })
    const stalled = Array.from({ length: DEFAULT_USER_MODEL_CONCURRENCY }, () => gateway.extractStructuredData({ ...input,
      abortSignal: AbortSignal.timeout(20), beforeCall: () => new Promise<void>(() => {}) }).catch(error => error))
    expect((await Promise.all(stalled)).every(error => error instanceof Error)).toBe(true)
    expect(calls).toBe(0)
    expect((await gateway.extractStructuredData(input)).value).toEqual({ text: 'ok' })
    expect(calls).toBe(1)
  })

  test('invalid structured output retains its actual usage and records only a failure', async () => {
    let calls = 0
    const { gateway, traces } = setup(async () => { calls += 1; return response('{"text":42}') })
    const error = await gateway.extractStructuredData(input).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(Error)
    expect(scriptModelFailureUsage(error)).toEqual({ promptTokens: 11, completionTokens: 7, cachedTokens: 0 })
    expect(calls).toBe(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ errorCode: 'SCRIPT_MODEL_OUTPUT_INVALID', responseText: '{"text":42}', diagnostics: { failurePhase: 'validation' },
      usage: { promptTokens: 11, completionTokens: 7, cachedTokens: 0 } })
  })

  test('a trace persistence failure never repeats a completed provider call', async () => {
    let calls = 0
    let writes = 0
    const failure = new Error('trace store unavailable')
    const { gateway } = setup(async () => { calls += 1; return response('{"text":"line"}') },
      { async record() { writes += 1; throw failure } })
    await expect(gateway.extractStructuredData(input)).rejects.toBe(failure)
    expect(scriptModelFailureUsage(failure)).toEqual({ promptTokens: 11, completionTokens: 7, cachedTokens: 0 })
    expect(calls).toBe(1)
    expect(writes).toBe(1)
  })

  test('a stream trace failure retains completed provider usage without a second request', async () => {
    let calls = 0, writes = 0
    const failure = new Error('trace store unavailable')
    const chunk = (choices: unknown[], usage?: unknown) => ({ id: 'completion_1', created: 1, model: 'main', object: 'chat.completion.chunk', choices, ...(usage ? { usage } : {}) })
    const events = [
      chunk([{ index: 0, delta: { role: 'assistant', content: 'line' }, finish_reason: null }]),
      chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]),
      chunk([], { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }),
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
    const { gateway } = setup(async () => { calls++; return new Response(events, { headers: { 'content-type': 'text/event-stream' } }) },
      { async record() { writes++; throw failure } })
    let savedDraft: string | undefined
    await expect(gateway.generateCreativeText({ ...input, onComplete: async result => { savedDraft = result.value } })).rejects.toBe(failure)
    expect(savedDraft).toBe('line')
    expect(scriptModelFailureUsage(failure)).toEqual({ promptTokens: 11, completionTokens: 7, cachedTokens: 0 })
    expect(calls).toBe(1)
    expect(writes).toBe(1)
  })

  test('creative generation sends image bytes with text, while traces never contain image binary', async () => {
    let body: { messages: Array<{ role: string; content: unknown }> } | undefined
    const events = [
      { id: 'completion_1', created: 1, model: 'main', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'A visual draft' }, finish_reason: null }] },
      { id: 'completion_1', created: 1, model: 'main', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
    const { gateway, traces } = setup(async (_request, init) => {
      body = JSON.parse(String(init?.body)); return new Response(events, { headers: { 'content-type': 'text/event-stream' } })
    })
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1EAAAAASUVORK5CYII=', 'base64')
    const result = await gateway.generateCreativeText({ ...input, images: [{ name: 'scene.png', data: image, mediaType: 'image/png' }] })
    expect(result.value).toBe('A visual draft')
    expect(body?.messages.find(message => message.role === 'user')?.content).toEqual([
      { type: 'text', text: input.user }, { type: 'text', text: 'Attached image: scene.png' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${image.toString('base64')}` } },
    ])
    expect(JSON.stringify(traces)).not.toContain(image.toString('base64'))
  })

  test('a direct connection gets the request exactly as before: no cache key, and the reported cache read is kept', async () => {
    let body: Record<string, unknown> | undefined
    const events = [
      { id: 'completion_1', created: 1, model: 'main', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'A draft' }, finish_reason: null }] },
      { id: 'completion_1', created: 1, model: 'main', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23, prompt_cache_hit_tokens: 16, prompt_cache_miss_tokens: 4 } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
    const { gateway, traces } = setup(async (_request, init) => {
      body = JSON.parse(String(init?.body)); return new Response(events, { headers: { 'content-type': 'text/event-stream' } })
    })
    const result = await gateway.generateCreativeText({ ...input, promptCacheKey: 'mina-script-abc' })
    expect(body).not.toHaveProperty('prompt_cache_key')
    expect(result.usage.cachedTokens).toBe(16)
    expect(traces.at(-1)?.diagnostics).toMatchObject({ cacheReadTokens: 16, cacheReportedBy: 'prompt_cache_hit_tokens' })
  })

  test('the caller can cancel an in-flight provider request without triggering a retry', async () => {
    let calls = 0
    const controller = new AbortController()
    const { gateway } = setup(async (_request, init) => {
      calls += 1
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
        controller.abort(new Error('generation deadline exceeded'))
      })
    })
    await expect(gateway.extractStructuredData({ ...input, abortSignal: controller.signal })).rejects.toThrow('generation deadline exceeded')
    expect(calls).toBe(1)
  })

  test('process shutdown aborts an in-flight script call and prevents subsequent model calls', async () => {
    let calls = 0
    const { gateway } = setup(async (_request, init) => {
      calls++
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
        gateway.abort()
      })
    })
    await expect(gateway.extractStructuredData(input)).rejects.toThrow('shutdown')
    await expect(gateway.extractStructuredData(input)).rejects.toThrow('shutdown')
    await expect(gateway.generateCreativeText(input)).rejects.toThrow('shutdown')
    expect(calls).toBe(1)
  })
})

for (const locale of ['zh-Hans', 'en'] as const) {
for (const finish of ['stop', 'length', 'content_filter']) test(`creative HTTP transport preserves literal prose in ${locale} and handles finish=${finish}`, async () => {
  const content = '  ```json\n{"$schema":"戏中信件","第99集":"求不得 🐈"}\n```  '
  let body: any, deltas = '', calls = 0
  const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
  const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1', mainModel: 'model', providerName: 'test', timeoutMs: 2000,
    structuredOutputMode: 'schema',
    fetch: (async (_request, init) => {
      calls++; body = JSON.parse(String(init?.body))
      const chunk = (choices: unknown[], usage?: unknown) => 'data: ' + JSON.stringify({ id: 'stream', created: 1, model: 'model', object: 'chat.completion.chunk', choices, ...(usage ? { usage } : {}) }) + '\n\n'
      return new Response(chunk([{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }])
        + chunk([{ index: 0, delta: {}, finish_reason: finish }])
        + chunk([], { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch }), { async record(trace) { traces.push(trace) } })
  const result = await gateway.generateCreativeText({ outputLocale: locale, stableSystem: '自由创作', user: '写这一集', tier: 'main', onDelta: text => { deltas += text },
    trace: { accountId: 'account', scriptId: 'script', stepRunId: 'step', callId: 'target', attempt: 0, purpose: 'step' } }).catch(error => error as Error)
  expect(calls).toBe(1)
  expect(body.response_format).toBeUndefined()
  expect(body.tools).toBeUndefined()
  expect(body.stream).toBe(true)
  expect(body.messages[0].content.endsWith(mandatoryOutputLanguageProtocol(locale))).toBe(true)
  expect(traces[0]?.requestSystem).toBe(body.messages[0].content)
  expect(deltas).toBe(content)
  if (finish === 'stop') expect(result).toMatchObject({ value: content, usage: { promptTokens: 11, completionTokens: 7 } })
  else { expect(result).toBeInstanceOf(Error); expect(scriptModelFailureUsage(result)).toMatchObject({ promptTokens: 11, completionTokens: 7 }) }
})
}

describe('a connection whose address serves a web page', () => {
  const input = {
    outputLocale: 'en' as const, stableSystem: 'Write prose.', user: 'Write a line.', tier: 'main' as const,
    credentialBinding: { source: 'user' as const },
    trace: { accountId: 'account_1', scriptId: 'script_1', stepRunId: 'step_1', attempt: 0, purpose: 'creative' as const },
  }
  const encode = (text: string) => new TextEncoder().encode(text)
  // What a new-api style relay answers for any path it does not know: its site, with 200.
  const sitePage = { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: encode('<!doctype html><html><head></head><body></body></html>') }
  const stream = (text: string) => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: encode([
    { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'main-v1', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
    { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'main-v1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n') })
  const setup = (connections: Parameters<typeof accountPoolResolver>[0]) => {
    const requests: string[] = []
    const observed: string[] = []
    const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
    const systemFactory = new OpenAiCompatibleScriptModelFactory({ providerName: 'system', timeoutMs: 1_000 })
    const resolver = new ScriptModelBindingResolver(accountPoolResolver(connections).resolver, systemFactory, {
      async request(request) {
        requests.push(request.url)
        return request.url.startsWith('https://relay.example.com/V1/') ? sitePage : stream('A line of prose.')
      },
    }, {
      async reportAuthFailure(version, code) { observed.push(`auth:${version}:${code}`) },
      async reportFailure(version, code) { observed.push(`failure:${version}:${code}`) },
      async reportSuccess(version) { observed.push(`success:${version}`) },
    })
    const gateway = new AiSdkScriptModelGateway(systemFactory, { async record(row) { traces.push(row) } }, resolver)
    return { gateway, requests, observed, traces }
  }
  const wrongCase = llmConnection('wrong', { baseUrl: 'https://relay.example.com/V1', mainModel: 'main-v1' })

  test('fails as a connection problem, is never marked verified, and is not called an output-limit failure', async () => {
    const { gateway, requests, observed, traces } = setup([wrongCase])
    const error = await gateway.generateCreativeText(input).catch((value: unknown) => value)
    expect(error).toMatchObject({ code: 'AI_PROVIDER_ENDPOINT_INVALID' })
    expect(requests).toEqual(['https://relay.example.com/V1/chat/completions'])
    expect(observed).toEqual(['failure:version_wrong:AI_PROVIDER_ENDPOINT_INVALID'])
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_ENDPOINT_INVALID', diagnostics: { receivedCharacters: 0 } })
  })

  test('hands the call to the next connection, which nothing was generated on the first', async () => {
    const working = llmConnection('working', { baseUrl: 'https://relay.example.com/v1', mainModel: 'main-v1' })
    // The wrong address takes all traffic; the working connection is standby.
    const { gateway, requests, observed } = setup([{ credential: wrongCase, weight: 100 }, { credential: working, weight: 0 }])
    await expect(gateway.generateCreativeText(input)).resolves.toMatchObject({ value: 'A line of prose.' })
    expect(requests).toEqual(['https://relay.example.com/V1/chat/completions', 'https://relay.example.com/v1/chat/completions'])
    expect(observed).toEqual(['failure:version_wrong:AI_PROVIDER_ENDPOINT_INVALID', 'success:version_working'])
  })
})

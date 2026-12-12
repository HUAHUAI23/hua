import { describe, expect, test } from 'bun:test'
import { generateText, type LanguageModel } from 'ai'

import { lastRouteOf } from '../../lib/ai/routed-language-model'
import { taggedUpstreamDetailOnChain } from '../../lib/ai/upstream-failure'
import { accountPoolResolver, llmConnection } from '../../test/doubles/ai-credentials/account-pool-resolver'
import { AiChatModelBindingResolver, OpenAiCompatibleChatModelFactory } from './ai-chat-provider'
import { standaloneRoutingRuntime } from '../ai-routing/routing-runtime'
import type { ModelPreferencesService } from '../language-models/model-preferences.service'
import type { PlatformChannelDirectory } from '../ai-routing/platform-channel-directory'

describe('AiChatModelBindingResolver', () => {
  test('account/workspace defaults and independent review models override legacy connection defaults, with aliases applied only on dispatch', async () => {
    const credential = llmConnection('relay', { mainModel: 'legacy-model' })
    if (credential.providerConfig.provider !== 'openai_compatible') throw new Error('Expected language credential')
    credential.providerConfig.upstream = 'mogu'
    credential.providerConfig.allowedModels = ['official-assistant', 'official-review']
    const { resolver: credentials } = accountPoolResolver([credential])
    const requested: string[] = []
    const transport = { async request(input: { body?: Uint8Array | string }) {
      requested.push(JSON.parse(String(input.body)).model)
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({
        id: 'reply', object: 'chat.completion', created: 1, model: 'upstream-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })) }
    } }
    const scopes: unknown[] = []
    const preferences = { defaults: async (_account: string, query: unknown) => { scopes.push(query); return {
      effective: { assistant: { model: 'official-assistant', source: 'workflow' }, review: { model: 'official-review', source: 'account' } },
    } }, assertSelectable: async () => {} } as unknown as ModelPreferencesService
    const runtime = standaloneRoutingRuntime()
    const resolver = new AiChatModelBindingResolver(credentials,
      new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system' }),
      transport, undefined, 120000, undefined, undefined, undefined, {
        runtime, directory: {} as PlatformChannelDirectory, preferences,
        languageModels: { catalog: async () => [
          { id: 'official-assistant', relayNames: { mogu: 'relay-assistant' } },
          { id: 'official-review', relayNames: { mogu: 'relay-review' } },
        ] },
      })
    const assistant = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user', workflowId: 'canvas' })
    const review = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user', role: 'review' })
    await generateText({ model: assistant.modelFactory.createModel()!, prompt: 'hello', maxRetries: 0 })
    await generateText({ model: review.modelFactory.createModel()!, prompt: 'review', maxRetries: 0 })
    expect(requested).toEqual(['relay-assistant', 'relay-review'])
    expect(scopes[0]).toEqual({ workflowId: 'canvas' })
    await expect(resolver.resolve({ accountId: 'account_1', credentialSource: 'user', model: 'unsupported' }))
      .rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE', params: { model: 'unsupported', scope: 'thread' } })
    expect(requested).toHaveLength(2)
    runtime.capabilities!.learn('u:credential_relay', 'relay-assistant', { contextWindowTokens: 128_000 })
    runtime.capabilities!.learn('u:another-account', 'relay-assistant', { contextWindowTokens: 4_096 })
    expect(await resolver.contextWindowTokens('account_1')).toBe(128_000)
    expect(await resolver.contextWindowTokens('account_1', 'official-review')).toBeUndefined()
    await runtime.capabilities!.forget('u:credential_relay')
    expect(await resolver.contextWindowTokens('account_1')).toBeUndefined()
    expect(requested).toHaveLength(2)
  })
  test('builds a run from the account’s current connections, not from a pinned key', async () => {
    const { resolver: credentials, calls } = accountPoolResolver([llmConnection('old', { mainModel: 'writer-old' })])
    const resolver = new AiChatModelBindingResolver(
      credentials,
      new OpenAiCompatibleChatModelFactory({
        apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system',
      }),
      { async request() { throw new Error('not called while binding') } },
    )

    const result = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user' })

    expect(calls).toEqual([{ accountId: 'account_1', capability: 'llm', provider: 'openai_compatible' }])
    expect(result).toMatchObject({ credentialSource: 'user' })
    expect(result.modelFactory.toolCallingSupported?.()).toBe(false)
    expect(result.modelFactory.isConfigured()).toBe(true)
    const model = result.modelFactory.createModel()
    expect(model).not.toBeUndefined()
    expect(typeof model === 'string' ? model : model?.modelId).toBe('writer-old')
  })

  test('the canvas and studio assistant uses the connection’s own model for them, else the script’s', async () => {
    const modelOf = async (config: Parameters<typeof llmConnection>[1]) => {
      const { resolver: credentials } = accountPoolResolver([llmConnection('relay', config)])
      const resolver = new AiChatModelBindingResolver(credentials,
        new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system' }),
        { async request() { throw new Error('not called while binding') } })
      const model = (await resolver.resolve({ accountId: 'account_1', credentialSource: 'user' })).modelFactory.createModel()
      return typeof model === 'string' ? model : model?.modelId
    }
    // The script workbench only writes; the canvas reads images, so it may use another model.
    expect(await modelOf({ mainModel: 'glm-5.2', chatModel: 'gemini-3.7-flash' })).toBe('gemini-3.7-flash')
    expect(await modelOf({ mainModel: 'glm-5.2' })).toBe('glm-5.2')
  })

  test('fails a call over to the next connection when one rejects it, and records which one answered', async () => {
    const hosts: string[] = []
    const transport = {
      async request(input: { url: string }) {
        const host = new URL(input.url).host
        hosts.push(host)
        if (host === 'down.example.com') return { status: 429, headers: {}, body: new TextEncoder().encode('{"error":{"message":"rate limited"}}') }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify({
            id: 'chatcmpl_1', object: 'chat.completion', created: 1, model: 'writer',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })),
        }
      },
    }
    const { resolver: credentials } = accountPoolResolver([
      { credential: llmConnection('down'), weight: 900 },
      { credential: llmConnection('up'), weight: 100 },
    ])
    const resolver = new AiChatModelBindingResolver(credentials,
      new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system' }), transport)
    const binding = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user' })
    expect(binding.modelFactory.concurrencySlots?.()).toEqual([undefined, undefined])
    const model = binding.modelFactory.createModel()
    const result = await generateText({ model: model as LanguageModel, prompt: 'hi', maxRetries: 0 })
    expect(result.text).toBe('ok')
    expect(hosts).toEqual(['down.example.com', 'up.example.com'])
    expect(lastRouteOf(model)).toMatchObject({ channel: 'u:credential_up', credentialVersionId: 'version_up', failovers: 1,
      skipped: [{ channel: 'u:credential_down' }] })
    // The failing connection is now cooling down: the next call starts on the healthy one.
    hosts.length = 0
    await generateText({ model: model as LanguageModel, prompt: 'again', maxRetries: 0 })
    expect(hosts).toEqual(['up.example.com'])
  })
})

describe('BYOK connection failures', () => {
  test('a rejection keeps what the upstream said, redacted, while the raw body stays behind', async () => {
    const transport = { async request() {
      return { status: 502, headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ error: { message: 'Upstream request failed for key secret-relay', type: 'upstream_error', code: 'upstream_error' }, request_id: 'req_7f3a9c21b4' })) }
    } }
    const { resolver: credentials } = accountPoolResolver([llmConnection('relay')])
    const resolver = new AiChatModelBindingResolver(credentials,
      new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system' }), transport)
    const binding = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user' })
    const error = await generateText({ model: binding.modelFactory.createModel() as LanguageModel, prompt: 'hi', maxRetries: 0 })
      .then(() => undefined, (failure: unknown) => failure)
    const detail = taggedUpstreamDetailOnChain(error)
    expect(detail).toMatchObject({ httpStatus: 502, code: 'upstream_error', requestId: 'req_7f3a9c21b4' })
    expect(detail?.message).toContain('Upstream request failed')
    expect(detail?.message).not.toContain('secret-relay')
  })
})

describe('BYOK multimodal requests', () => {
  const { resolver: credentials } = accountPoolResolver([llmConnection('relay', { mainModel: 'gemini-3-pro' })])

  test('carries an inlined image to a user-named endpoint instead of rejecting it as oversized', async () => {
    const seen: Array<{ bodyBytes: number; maxRequestBytes: number | undefined }> = []
    const transport = {
      async request(input: { body?: Uint8Array | string; maxRequestBytes?: number }) {
        const bodyBytes = typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body?.byteLength ?? 0
        seen.push({ bodyBytes, maxRequestBytes: input.maxRequestBytes })
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify({
            id: 'chatcmpl_1', object: 'chat.completion', created: 1, model: 'gemini-3-pro',
            choices: [{ index: 0, message: { role: 'assistant', content: 'a cat' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          })),
        }
      },
    }
    const resolver = new AiChatModelBindingResolver(
      credentials,
      new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'system' }),
      transport,
    )

    const binding = await resolver.resolve({ accountId: 'account_1', credentialSource: 'user' })
    const model = binding.modelFactory.createModel()
    // A plain phone photo: base64 inflates it past the transport's small-JSON default.
    const image = new Uint8Array(1_500_000).fill(7)
    const result = await generateText({
      model: model as LanguageModel,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this image?' },
          { type: 'file', data: image, mediaType: 'image/png' },
        ],
      }],
    })

    expect(result.text).toBe('a cat')
    const call = seen[0]
    expect(call).toBeDefined()
    expect(call!.bodyBytes).toBeGreaterThan(1024 * 1024)
    expect(call!.maxRequestBytes).toBeGreaterThanOrEqual(call!.bodyBytes)
  })
})

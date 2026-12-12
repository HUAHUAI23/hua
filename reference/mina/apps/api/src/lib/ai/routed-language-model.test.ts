import { describe, expect, test } from 'bun:test'
import { generateText } from 'ai'

import { ModelCapabilityRegistry, type CapabilityRow } from '../../modules/ai-routing/model-capabilities'
import { LlmPoolModels, type LlmPool, type LlmPoolMember } from '../../modules/ai-routing/llm-pool'
import { standaloneRoutingRuntime } from '../../modules/ai-routing/routing-runtime'
import { lastRouteOf } from './routed-language-model'

const completion = (text: string) => new Response(JSON.stringify({
  id: 'chatcmpl', object: 'chat.completion', created: 1, model: 'model',
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
}), { status: 200, headers: { 'content-type': 'application/json' } })
const rejection = (message: string, code?: string) => new Response(JSON.stringify({ error: { message, type: 'invalid_request_error', ...(code ? { code } : {}) } }),
  { status: 400, headers: { 'content-type': 'application/json' } })

/** One account connection whose upstream answers from a script and records every body it was sent. */
const pool = (answers: Array<(body: Record<string, unknown>) => Response>, limits?: LlmPoolMember['limits']) => {
  const bodies: Record<string, unknown>[] = []
  const member: LlmPoolMember = {
    routeId: 'u:connection', weight: 100, baseUrl: 'https://relay.example/v1', apiKey: 'sk-test-key',
    upstreamModel: () => 'relay-model',
    ...(limits ? { limits } : {}),
    fetch: (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      bodies.push(body)
      return (answers.shift() ?? (() => completion('ok')))(body)
    }) as typeof fetch,
  }
  const llmPool: LlmPool = { providerName: 'openai_compatible', members: [member], key: 'k', logical: () => 'main', logicalFor: model => model,
    displayModel: () => 'relay-model', rotationKey: () => 'r', weight: () => 100 }
  const runtime = { ...standaloneRoutingRuntime(), capabilities: new ModelCapabilityRegistry() }
  return { bodies, runtime, models: new LlmPoolModels(llmPool, runtime, { structuredOutputs: false }) }
}

describe('a channel adapts to its model instead of failing the call', () => {
  test('an output limit the model refuses is lowered to the value it names, then remembered', async () => {
    const { bodies, runtime, models } = pool([() => rejection('max_tokens is too large: 65536. This model supports at most 16384 completion tokens.', 'invalid_value')])
    const model = models.create('main')!
    const result = await generateText({ model, prompt: '写一集', maxOutputTokens: 65_536, maxRetries: 0 })
    expect(result.text).toBe('ok')
    expect(bodies.map(body => body.max_tokens)).toEqual([65_536, 16_384])
    expect(lastRouteOf(model)?.adaptedMaxOutputTokens).toBe(16_384)
    expect(runtime.capabilities.get('u:connection', 'relay-model')).toMatchObject({ maxOutputTokens: 16_384 })
    // The next call starts inside the proven bound: one request, no rejection.
    await generateText({ model: models.create('main')!, prompt: '下一集', maxOutputTokens: 65_536, maxRetries: 0 })
    expect(bodies.map(body => body.max_tokens)).toEqual([65_536, 16_384, 16_384])
  })

  test('a window that cannot hold prompt plus output leaves the rest of the window to the answer', async () => {
    const { bodies, runtime, models } = pool([() => rejection("This model's maximum context length is 32768 tokens. However, you requested 70000 tokens (4464 in the messages, 65536 in the completion).")])
    await generateText({ model: models.create('main')!, prompt: '写一集', maxOutputTokens: 65_536, maxRetries: 0 })
    expect(bodies[1]?.max_tokens).toBe(32_768 - 4464 - 256)
    expect(runtime.capabilities.get('u:connection', 'relay-model')).toMatchObject({ contextWindowTokens: 32_768 })
  })

  test('a model that wants max_completion_tokens gets it, under the same value', async () => {
    const { bodies, models } = pool([() => rejection("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", 'unsupported_parameter')])
    await generateText({ model: models.create('main')!, prompt: '写一集', maxOutputTokens: 8_000, maxRetries: 0 })
    expect(bodies[1]).toMatchObject({ max_completion_tokens: 8_000 })
    expect(bodies[1]).not.toHaveProperty('max_tokens')
  })

  test('an optional hint the upstream refuses is left out from then on, and the call goes through', async () => {
    const { bodies, models } = pool([() => rejection("Unrecognized request argument supplied: prompt_cache_key", 'invalid_request_error')])
    const hints = { openaiCompatible: { reasoningEffort: 'low' }, openai_compatible: { prompt_cache_key: 'mina-agent-thread' } }
    const result = await generateText({ model: models.create('main')!, prompt: '下一步', maxOutputTokens: 1_000, maxRetries: 0, providerOptions: hints })
    expect(result.text).toBe('ok')
    expect(bodies[0]).toMatchObject({ prompt_cache_key: 'mina-agent-thread', reasoning_effort: 'low' })
    expect(bodies[1]).not.toHaveProperty('prompt_cache_key')
    expect(bodies[1]).toMatchObject({ reasoning_effort: 'low' })
    // Remembered for the route: the next call does not ask again.
    await generateText({ model: models.create('main')!, prompt: '再下一步', maxOutputTokens: 1_000, maxRetries: 0, providerOptions: hints })
    expect(bodies).toHaveLength(3)
    expect(bodies[2]).not.toHaveProperty('prompt_cache_key')
  })

  test('a rejection that names no number walks down the common limits', async () => {
    const { bodies, models } = pool([() => rejection('max_tokens value is invalid'), () => rejection('max_tokens value is invalid')])
    await generateText({ model: models.create('main')!, prompt: '写一集', maxOutputTokens: 65_536, maxRetries: 0 })
    expect(bodies.map(body => body.max_tokens)).toEqual([65_536, 32_768, 16_384])
  })

  test('other rejections, and a prompt that does not fit, are not retried', async () => {
    const plain = pool([() => rejection('temperature must be between 0 and 2')])
    await expect(generateText({ model: plain.models.create('main')!, prompt: 'x', maxOutputTokens: 1_000, maxRetries: 0 })).rejects.toThrow()
    expect(plain.bodies).toHaveLength(1)
    const tooLarge = pool([() => rejection("This model's maximum context length is 32768 tokens. However, your messages resulted in 40000 tokens.", 'context_length_exceeded')])
    await expect(generateText({ model: tooLarge.models.create('main')!, prompt: 'x', maxOutputTokens: 1_000, maxRetries: 0 })).rejects.toThrow()
    expect(tooLarge.bodies).toHaveLength(1)
  })

  test('adapting stops after three rejections', async () => {
    const { bodies, models } = pool(Array.from({ length: 6 }, () => () => rejection('max_tokens value is invalid')))
    await expect(generateText({ model: models.create('main')!, prompt: 'x', maxOutputTokens: 65_536, maxRetries: 0 })).rejects.toThrow()
    expect(bodies).toHaveLength(4)
  })

  test('a configured context window shrinks the request before it is sent', async () => {
    const { bodies, models } = pool([], { contextWindowTokens: 32_000 })
    await generateText({ model: models.create('main')!, prompt: '剧'.repeat(10_000), maxOutputTokens: 65_536, maxRetries: 0 })
    expect(Number(bodies[0]?.max_tokens)).toBeLessThan(32_000 - 10_000)
    expect(Number(bodies[0]?.max_tokens)).toBeGreaterThan(20_000)
  })

  test('an oversized input rejection teaches the route its window without repeating the request', async () => {
    const { bodies, runtime, models } = pool([() => rejection("This model's maximum context length is 32768 tokens. However, you requested 76536 tokens (70000 in the messages, 6536 in the completion).")])
    await expect(generateText({ model: models.create('main')!, prompt: 'hello', maxOutputTokens: 6536, maxRetries: 0 })).rejects.toThrow()
    expect(bodies).toHaveLength(1)
    expect(runtime.capabilities.get('u:connection', 'relay-model')?.contextWindowTokens).toBe(32_768)
    expect(models.contextWindowTokens('main')).toBe(32_768)
  })

  test('a known small route is skipped before provider I/O when another route can accept the input', async () => {
    const { models, runtime, bodies } = pool([], { contextWindowTokens: 4096 })
    let largeCalls = 0
    const large: LlmPoolMember = { ...models.pool.members[0]!, routeId: 'u:large', limits: { contextWindowTokens: 128_000 },
      fetch: (async () => { largeCalls++; return completion('large answer') }) as unknown as typeof fetch }
    const mixed = new LlmPoolModels({ ...models.pool, members: [...models.pool.members, large] }, runtime, { structuredOutputs: false })
    expect(mixed.contextWindowTokens('main')).toBe(128_000)
    const model = mixed.create('main')!
    expect((await generateText({ model, prompt: '剧'.repeat(8000), maxOutputTokens: 4096, maxRetries: 0 })).text).toBe('large answer')
    expect(bodies).toHaveLength(0)
    expect(largeCalls).toBe(1)
    expect(lastRouteOf(model)?.skipped).toEqual([{ channel: 'u:connection', code: 'AI_CONTEXT_TOO_LARGE' }])
    const unknown = new LlmPoolModels({ ...mixed.pool, members: [...mixed.pool.members, { ...large, routeId: 'u:unknown', limits: {} }] }, runtime, { structuredOutputs: false })
    expect(unknown.contextWindowTokens('main')).toBeUndefined()
  })
})

describe('ModelCapabilityRegistry', () => {
  test('native tool calling is on once some serving route has a positive probe, and off when none has', () => {
    const { runtime, models } = pool([])
    const second = { ...models.pool.members[0]!, routeId: 'u:second' }
    const pooled = new LlmPoolModels({ ...models.pool, members: [...models.pool.members, second] }, runtime, { structuredOutputs: false })
    expect(pooled.toolCallingSupported('main')).toBe(false)
    runtime.capabilities.learn('u:connection', 'relay-model', { toolCalling: true })
    expect(pooled.toolCallingSupported('main')).toBe(true)
    // A route that refused them does not hold the proven one back.
    runtime.capabilities.learn('u:second', 'relay-model', { toolCalling: false })
    expect(pooled.toolCallingSupported('main')).toBe(true)
    runtime.capabilities.learn('u:connection', 'relay-model', { toolCalling: false })
    expect(pooled.toolCallingSupported('main')).toBe(false)
  })

  test('bounds only tighten, and a reset forgets them', async () => {
    const saved: unknown[] = []
    const registry = new ModelCapabilityRegistry({ load: async () => [], save: async row => { saved.push(row) }, forget: async () => undefined })
    registry.learn('u:a', 'm', { maxOutputTokens: 16_384 })
    registry.learn('u:a', 'm', { maxOutputTokens: 32_768, tokenParameter: 'max_completion_tokens' })
    expect(registry.get('u:a', 'm')).toMatchObject({ maxOutputTokens: 16_384, tokenParameter: 'max_completion_tokens' })
    expect(registry.list('u:a')).toEqual([expect.objectContaining({ model: 'm', maxOutputTokens: 16_384 })])
    expect(saved).toHaveLength(2)
    await registry.forget('u:a')
    expect(registry.get('u:a', 'm')).toBeUndefined()
  })

  test('preload brings in what other replicas learned, and a store failure never fails the call', async () => {
    const at = new Date('2026-10-08T00:00:00Z')
    const registry = new ModelCapabilityRegistry({ load: async ids => ids.map(routeId => ({ routeId, model: 'm', maxOutputTokens: 8_192, updatedAt: at })),
      save: async () => undefined, forget: async () => undefined })
    await registry.preload(['p:x'])
    expect(registry.get('p:x', 'm')?.maxOutputTokens).toBe(8_192)
    const failing = new ModelCapabilityRegistry({ load: async () => { throw new Error('db down') }, save: async () => undefined, forget: async () => undefined })
    await expect(failing.preload(['p:x'])).resolves.toBeUndefined()
  })

  test('persisting a protocol result keeps previously learned route limits', async () => {
    const saved: CapabilityRow[] = []
    const registry = new ModelCapabilityRegistry({
      load: async () => saved.map(row => ({ ...row, updatedAt: new Date('2026-10-08T00:00:00Z') })),
      save: async row => { saved.push(row) }, forget: async () => undefined,
    })
    registry.learn('p:env:llm', 'm', { maxOutputTokens: 8192, contextWindowTokens: 64_000 })
    await Bun.sleep(0)
    registry.learn('p:env:llm', 'm', { toolCalling: true })
    expect(registry.get('p:env:llm', 'm')).toMatchObject({ maxOutputTokens: 8192, contextWindowTokens: 64_000, toolCalling: true })
  })
})

describe('a call that failed over keeps what each channel answered', () => {
  for (const status of [408, 500, 502, 503, 504]) test(`HTTP ${status} does not send an uncertain generation to the standby channel`, async () => {
    const calls: string[] = []
    const member = (routeId: string, weight: number, answer: () => Response): LlmPoolMember => ({
      routeId, weight, baseUrl: 'https://relay.example/v1', apiKey: 'sk-test-key', upstreamModel: () => 'model',
      fetch: (async () => { calls.push(routeId); return answer() }) as unknown as typeof fetch,
    })
    const members = [member('u:primary', 100, () => Response.json({ error: { message: 'upstream unavailable' } }, { status })),
      member('u:standby', 0, () => completion('another paid generation'))]
    const llmPool: LlmPool = { providerName: 'openai_compatible', members, key: 'k', logical: () => 'main', logicalFor: model => model,
      displayModel: () => 'main', rotationKey: () => 'r', weight: item => item.weight }
    const model = new LlmPoolModels(llmPool, standaloneRoutingRuntime(), { structuredOutputs: false }).create('main')!
    await expect(generateText({ model, prompt: 'write', maxRetries: 0 })).rejects.toThrow()
    expect(calls).toEqual(['u:primary'])
  })

  test('an upstream that answered it is overloaded took nothing: the standby channel serves the call', async () => {
    const calls: string[] = []
    const member = (routeId: string, weight: number, answer: () => Response): LlmPoolMember => ({
      routeId, weight, baseUrl: 'https://relay.example/v1', apiKey: 'sk-test-key', upstreamModel: () => 'model',
      fetch: (async () => { calls.push(routeId); return answer() }) as unknown as typeof fetch,
    })
    const members = [member('u:primary', 100, () => Response.json({ error: { message: 'Our servers are currently overloaded. Please try again later.' } }, { status: 503 })),
      member('u:standby', 0, () => completion('served'))]
    const llmPool: LlmPool = { providerName: 'openai_compatible', members, key: 'k', logical: () => 'main', logicalFor: model => model,
      displayModel: () => 'main', rotationKey: () => 'r', weight: item => item.weight }
    const model = new LlmPoolModels(llmPool, standaloneRoutingRuntime(), { structuredOutputs: false }).create('main')!
    const result = await generateText({ model, prompt: 'write', maxRetries: 0 })
    expect(result.text).toBe('served')
    expect(calls).toEqual(['u:primary', 'u:standby'])
  })

  test('the skipped channel and its refusal stay in the route, and the trace names the served model', async () => {
    const member = (routeId: string, weight: number, model: string, answer: () => Response): LlmPoolMember => ({
      routeId, weight, baseUrl: 'https://relay.example/v1', apiKey: 'sk-test-key', upstreamModel: () => model,
      fetch: (async () => answer()) as unknown as typeof fetch,
    })
    const exhausted = () => new Response(JSON.stringify({ error: { code: 'insufficient_user_quota', message: '用户额度不足' } }),
      { status: 403, headers: { 'content-type': 'application/json' } })
    const members = [member('u:gemini', 80, 'gemini-flash', exhausted), member('u:doubao', 20, 'doubao-lite', () => completion('ok'))]
    const llmPool: LlmPool = { providerName: 'openai_compatible', members, key: 'k', logical: () => 'main', logicalFor: model => model,
      displayModel: () => 'main', rotationKey: () => 'r', weight: item => item.weight }
    const model = new LlmPoolModels(llmPool, standaloneRoutingRuntime(), { structuredOutputs: false }).create('main')!
    expect((await generateText({ model, prompt: '写一集', maxRetries: 0 })).text).toBe('ok')
    expect(lastRouteOf(model)).toMatchObject({ channel: 'u:doubao', modelId: 'doubao-lite', failovers: 1,
      skipped: [{ channel: 'u:gemini', httpStatus: 403, code: 'AI_PROVIDER_QUOTA_EXHAUSTED', providerCode: 'insufficient_user_quota' }] })
  })
})

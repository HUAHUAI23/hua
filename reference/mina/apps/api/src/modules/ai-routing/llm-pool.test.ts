/**
 * One platform model, several connections: each is sent the model by the name its upstream knows
 * (docs/design/language-models), while the platform keeps one name for pricing and traces.
 */
import { describe, expect, test } from 'bun:test'
import { generateText, jsonSchema, tool } from 'ai'
import { upstreamModelName } from '@mina/contracts/modules/language-models'
import type { SystemProviderConfig } from '@mina/contracts/modules/admin'

import { FakePlatformChannelsRepository } from '../../test/doubles/ai-routing/fake-platform-channels.repository'
import { testSecretBox } from '../../test/doubles/ai-routing/platform-channels-fixture'
import { llmConnection } from '../../test/doubles/ai-credentials/account-pool-resolver'
import { accountLlmPool, languageModelNames, LlmPoolModels, platformLlmPool, TOOL_CALLING_RETRY_MS, type LanguageModelNames } from './llm-pool'
import { standaloneRoutingRuntime } from './routing-runtime'
import { learnedAt, ModelCapabilityRegistry } from './model-capabilities'
import { probeToolCalling, type ToolCallingProbeResult } from '../../lib/ai/tool-calling'
import { videoPart } from '../../lib/ai/video-parts'
import { PlatformChannelDirectory, type PlatformChannel } from './platform-channel-directory'
import { languageModelSeeds } from '../language-models/language-model-seeds'

const catalog = [
  { id: 'deepseek-flash', relayNames: { mogu: 'deepseek-v4.1-flash' } },
  { id: 'gpt-6-sol', relayNames: { mogu: null } },
]
const names: LanguageModelNames = (upstream, model) => upstreamModelName(catalog, upstream, model)

const channel = (id: string, overrides: Partial<PlatformChannel> = {}): PlatformChannel => ({
  id, provider: 'llm', name: id, baseUrl: `https://${id}.example/v1`, siteUrls: {}, apiKey: `key-${id}`, models: [], modelAliases: {}, endpoints: {},
  weight: 100, enabled: true, position: 0, origin: 'env', ...overrides,
})
const config = { mainModel: 'deepseek-flash', chatModel: '', fastModel: 'gpt-6-sol', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120_000, imageModels: [], videoModels: [] } as unknown as SystemProviderConfig

describe('language model names per connection', () => {
  test('chosen new GPT models skip 蘑菇云 before sending and use the other account connection', () => {
    const mogu = llmConnection('mogu', {})
    mogu.providerConfig = { ...mogu.providerConfig, upstream: 'mogu' } as typeof mogu.providerConfig
    const pool = accountLlmPool('account', [mogu, llmConnection('own', {})].map(credential => ({ credential, weight: 100, fetch })),
      (upstream, model) => upstreamModelName(languageModelSeeds.map(entry => ({ id: entry.id, relayNames: entry.relayNames ?? {} })), upstream, model))
    for (const id of ['gpt-6.1-sol', 'gpt-6.1-luna', 'gpt-5.6-sol', 'gpt-5.6-luna']) {
      const logical = pool.logicalFor(id)
      expect(pool.members.map(member => member.upstreamModel(logical))).toEqual([undefined, id])
    }
  })
  test('known upstreams use the catalogue even when old connection overrides exist; custom deployments keep their names', async () => {
    const directory = new PlatformChannelDirectory(new FakePlatformChannelsRepository(), testSecretBox(), () => [
      channel('official'),
      channel('mogu', { upstream: 'mogu' }),
      channel('mapped', { upstream: 'mogu', modelAliases: { 'deepseek-flash': 'ds-house-name', 'gpt-6-sol': 'unsupported-override' } }),
      channel('custom', { modelAliases: { 'deepseek-flash': 'private-deployment' } }),
    ])
    const pool = await platformLlmPool(directory, config, names)
    const sent = (logical: string) => Object.fromEntries(pool.members.map(member => [member.channelId, member.upstreamModel(logical)]))
    expect(sent('deepseek-flash')).toEqual({ official: 'deepseek-flash', mogu: 'deepseek-v4.1-flash', mapped: 'deepseek-v4.1-flash', custom: 'private-deployment' })
    // A model the relay does not offer leaves its channels out of that model's split.
    expect(sent('gpt-6-sol')).toEqual({ official: 'gpt-6-sol', mogu: undefined, mapped: undefined, custom: 'gpt-6-sol' })
    expect(pool.displayModel('deepseek-flash')).toBe('deepseek-flash')
    const updated = await platformLlmPool(directory, config, (upstream, model) => upstream === 'mogu' && model === 'deepseek-flash' ? 'updated-catalogue-name' : names(upstream, model))
    expect(updated.members.find(member => member.channelId === 'mapped')!.upstreamModel('deepseek-flash')).toBe('updated-catalogue-name')
  })

  test('an account connection stores the official id and sends its relay’s name; traces keep the official id', () => {
    const mogu = llmConnection('mogu', { mainModel: 'deepseek-flash', chatModel: 'gpt-6-sol' })
    mogu.providerConfig = { ...mogu.providerConfig, upstream: 'mogu' } as typeof mogu.providerConfig
    const pool = accountLlmPool('account_1', [{ credential: mogu, weight: 100, fetch }], names)
    expect(pool.members[0]!.upstreamModel(pool.logical('main')!)).toBe('deepseek-v4.1-flash')
    expect(pool.members[0]!.upstreamModel(pool.logical('chat')!)).toBeUndefined()
    expect(pool.displayModel('main')).toBe('deepseek-flash')
    const own = accountLlmPool('account_1', [{ credential: llmConnection('own', { mainModel: 'deepseek-flash' }), weight: 100, fetch }], names)
    expect(own.members[0]!.upstreamModel('main')).toBe('deepseek-flash')
  })

  test('a catalogue that cannot be read never stops a call: models go out by their own names', async () => {
    const unreadable = await languageModelNames({ catalog: () => Promise.reject(new Error('relation "language_models" does not exist')) })
    expect(unreadable('mogu', 'deepseek-flash')).toBe('deepseek-flash')
    const readable = await languageModelNames({ catalog: async () => catalog })
    expect(readable('mogu', 'deepseek-flash')).toBe('deepseek-v4.1-flash')
  })
})

describe('native tool calling per route', () => {
  const setup = (ids: [string, string] = ['a', 'b']) => {
    const runtime = standaloneRoutingRuntime()
    const pool = accountLlmPool('account', ids.map(id => llmConnection(id, {})).map(credential => ({ credential, weight: 100, fetch })))
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    return { runtime, pool, models, logical: pool.logical('main')! }
  }

  test('routes learn it once from a background probe; inconclusive probes learn nothing', async () => {
    const { runtime, pool, models, logical } = setup()
    expect(models.toolCallingSupported(logical)).toBe(false)
    const results: ToolCallingProbeResult[] = ['supported', 'unknown']
    const probes = models.learnToolCalling(logical, async () => results.shift()!)
    expect(probes).toHaveLength(2)
    await Promise.all(probes)
    const [first, second] = pool.members.map(member => runtime.capabilities!.get(member.routeId, member.upstreamModel(logical)!)?.toolCalling)
    expect([first, second]).toEqual([true, undefined])
    // One proven route is enough: calls with tools go to it (see the planner test below); a probe
    // already run is not repeated at once.
    expect(models.toolCallingSupported(logical)).toBe(true)
    expect(models.learnToolCalling(logical, async () => 'supported')).toHaveLength(0)
  })

  test('a rejection sends back the route that answered, or every serving route when it is not known', () => {
    const { runtime, pool, models, logical } = setup(['reject-a', 'reject-b'])
    for (const member of pool.members) runtime.capabilities!.learn(member.routeId, member.upstreamModel(logical)!, { toolCalling: true })
    const routes = () => pool.members.map(member => runtime.capabilities!.get(member.routeId, member.upstreamModel(logical)!)?.toolCalling)
    models.rejectToolCalling(logical, pool.members[0]!.routeId)
    expect(routes()).toEqual([false, true])
    expect(models.toolCallingSupported(logical)).toBe(true)
    models.rejectToolCalling(logical)
    expect(routes()).toEqual([false, false])
    expect(models.toolCallingSupported(logical)).toBe(false)
    // A recent negative result is not probed again; after a day it is.
    expect(models.learnToolCalling(logical, async () => 'supported')).toHaveLength(0)
    expect(TOOL_CALLING_RETRY_MS).toBe(24 * 60 * 60_000)
  })

  test('a call with tools goes only to routes proven to take them; other calls use every route', async () => {
    const hits: string[] = []
    const answer = JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
    const fetchFor = (id: string) => (async () => { hits.push(id); return new Response(answer, { headers: { 'content-type': 'application/json' } }) }) as unknown as typeof fetch
    const runtime = standaloneRoutingRuntime()
    const pool = accountLlmPool('account', ['tools-a', 'tools-b'].map(id => ({ credential: llmConnection(id, {}), weight: 100, fetch: fetchFor(id) })))
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    const logical = pool.logical('main')!
    runtime.capabilities!.learn(pool.members[1]!.routeId, pool.members[1]!.upstreamModel(logical)!, { toolCalling: true })
    runtime.capabilities!.learn(pool.members[0]!.routeId, pool.members[0]!.upstreamModel(logical)!, { toolCalling: false })
    for (let index = 0; index < 4; index += 1) {
      await generateText({ model: models.create(logical)!, maxRetries: 0, messages: [{ role: 'user', content: 'go' }],
        tools: { read_demo: tool({ description: 'Reads.', inputSchema: jsonSchema({ type: 'object', properties: {} }) }) } })
    }
    expect(new Set(hits)).toEqual(new Set(['tools-b']))
    hits.length = 0
    for (let index = 0; index < 6; index += 1) await generateText({ model: models.create(logical)!, maxRetries: 0, messages: [{ role: 'user', content: 'go' }] })
    expect(new Set(hits)).toEqual(new Set(['tools-a', 'tools-b']))
  })

  const proven = (ids: [string, string]) => {
    const h = setup(ids)
    for (const member of h.pool.members) h.runtime.capabilities!.learn(member.routeId, member.upstreamModel(h.logical)!, { toolCalling: true })
    return h
  }

  test('one suspicion is not a rejection: a probe that answers keeps native tools, and the next suspicion starts over', async () => {
    const h = proven(['suspect-a1', 'suspect-b1'])
    await Promise.all(h.models.suspectToolCalling(h.logical, async () => 'supported'))
    expect(h.models.toolCallingSupported(h.logical)).toBe(true)
    // The cleared suspicion does not count towards a repeat.
    await Promise.all(h.models.suspectToolCalling(h.logical, async () => 'supported'))
    expect(h.models.toolCallingSupported(h.logical)).toBe(true)
  })

  test('a probe that refuses the tools sends the routes back', async () => {
    const h = proven(['suspect-a2', 'suspect-b2'])
    await Promise.all(h.models.suspectToolCalling(h.logical, async () => 'unsupported'))
    expect(h.models.toolCallingSupported(h.logical)).toBe(false)
  })

  test('suspicions never decide by themselves: an inconclusive probe learns nothing, and repeats soon after are not probed again', async () => {
    const h = proven(['suspect-a3', 'suspect-b3'])
    await Promise.all(h.models.suspectToolCalling(h.logical, async () => 'unknown'))
    expect(h.models.suspectToolCalling(h.logical, async () => 'unsupported')).toHaveLength(0)
    expect(h.pool.members.map(member => h.runtime.capabilities!.get(member.routeId, member.upstreamModel(h.logical)!)?.toolCalling)).toEqual([true, true])
  })

  test('a suspicion probes only the route the failed call went to', async () => {
    const h = proven(['suspect-a5', 'suspect-b5'])
    await Promise.all(h.models.suspectToolCalling(h.logical, async () => 'unsupported', h.pool.members[1]!.routeId))
    expect(h.pool.members.map(member => h.runtime.capabilities!.get(member.routeId, member.upstreamModel(h.logical)!)?.toolCalling)).toEqual([true, false])
    expect(h.models.toolCallingSupported(h.logical)).toBe(true)
  })

  test('routes not on native tools are left to the ordinary probe', () => {
    const h = setup(['suspect-a4', 'suspect-b4'])
    expect(h.models.suspectToolCalling(h.logical, async () => 'unsupported')).toHaveLength(0)
    expect(h.pool.members.map(member => h.runtime.capabilities!.get(member.routeId, member.upstreamModel(h.logical)!)?.toolCalling)).toEqual([undefined, undefined])
  })
})

describe('what a connection\'s owner and its traffic say about tools', () => {
  test('a route its owner keeps on text is never offered tools nor probed, even when a probe proved it takes them', () => {
    const runtime = standaloneRoutingRuntime()
    const pool = accountLlmPool('account', [{ credential: llmConnection('text-only', {}), weight: 100, fetch, limits: { toolProtocol: 'text' as const } }])
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    const logical = pool.logical('main')!
    const member = pool.members[0]!
    runtime.capabilities!.learn(member.routeId, member.upstreamModel(logical)!, { toolCalling: true })
    expect(models.toolCallingSupported(logical)).toBe(false)
    expect(models.learnToolCalling(logical, async () => 'supported')).toHaveLength(0)
    expect(models.suspectToolCalling(logical, async () => 'unsupported')).toHaveLength(0)
  })

  test('each answer keeps its own clock: a daily tool probe does not keep a video refusal fresh', () => {
    let now = Date.parse('2026-11-01T00:00:00Z')
    const registry = new ModelCapabilityRegistry(undefined, { now: () => now })
    registry.learn('u:c', 'm', { videoInput: false })
    now += 6 * 24 * 60 * 60_000
    registry.learn('u:c', 'm', { toolCalling: false })
    const learned = registry.get('u:c', 'm')!
    expect(learnedAt(learned, 'videoInput').toISOString()).toBe('2026-11-01T00:00:00.000Z')
    expect(learnedAt(learned, 'toolCalling').toISOString()).toBe('2026-11-07T00:00:00.000Z')
    // A row learned before the clocks were kept apart falls back to its one timestamp.
    expect(learnedAt({ toolCalling: false, updatedAt: new Date(0) }, 'toolCalling').getTime()).toBe(0)
  })

  test('agent steps are counted against the route and model that served them', () => {
    const runtime = standaloneRoutingRuntime()
    const pool = accountLlmPool('account', [{ credential: llmConnection('counted', {}), weight: 100, fetch }])
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    const logical = pool.logical('main')!
    const route = pool.members[0]!.routeId
    models.countProtocol(logical, route, { protocol: 'envelope' })
    models.countProtocol(logical, route, { protocol: 'envelope', completion: 'completed', repaired: true })
    models.countProtocol(logical, route, { protocol: 'envelope', askedUnanswered: true })
    models.countProtocol(logical, route, { protocol: 'native', completion: 'declined' })
    models.countProtocol(logical, 'u:gone', { protocol: 'native' })
    const [listed] = runtime.capabilities!.list(route)
    expect(listed?.model).toBe(pool.members[0]!.upstreamModel(logical))
    expect(listed?.protocol).toEqual({
      envelope: { steps: 3, asked: 2, completed: 1, declined: 0, repaired: 1, problems: 0 },
      native: { steps: 1, asked: 1, completed: 0, declined: 1, repaired: 0, problems: 0 },
    })
    expect(runtime.capabilities!.list('u:gone')).toEqual([])
  })
})

describe('video input per route', () => {
  const completion = JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
  const refusal = JSON.stringify({ error: { message: 'video_url is not supported for this model' } })
  const setup = (refusing: Set<string>) => {
    const hits: string[] = []
    const fetchFor = (id: string) => (async (_input: unknown, init?: RequestInit) => {
      const video = String(init?.body ?? '').includes('video_url')
      hits.push(`${id}:${video ? 'video' : 'text'}`)
      return video && refusing.has(id)
        ? new Response(refusal, { status: 400, headers: { 'content-type': 'application/json' } })
        : new Response(completion, { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const runtime = standaloneRoutingRuntime()
    const pool = accountLlmPool('account', ['a', 'b'].map(id => ({ credential: llmConnection(id, {}), weight: 100, fetch: fetchFor(id) })))
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    const logical = pool.logical('main')!
    const watch = () => generateText({ model: models.create(logical)!, maxRetries: 0,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'describe' }, videoPart('https://storage.test/clip.mp4', 'clip')] }] })
    return { hits, models, logical, watch }
  }

  test('a refusing route learns it alone; the call moves on and later calls skip that route', async () => {
    const test = setup(new Set(['a']))
    for (let index = 0; index < 4; index += 1) expect((await test.watch()).text).toBe('ok')
    // At most one video call reached the refusing route; afterwards video calls go to the other.
    expect(test.hits.filter(hit => hit === 'a:video').length).toBeLessThanOrEqual(1)
    expect(test.models.videoInputRefused(test.logical)).toBe(false)
  })

  test('stills are read only when every route refused video', async () => {
    const test = setup(new Set(['a', 'b']))
    await expect(test.watch()).rejects.toBeDefined()
    expect(test.models.videoInputRefused(test.logical)).toBe(true)
  })
})

describe('the tool-calling probe sends the agent\'s own tools', () => {
  /** A relay that mangles function names holding "reference": 200, then an error inside the stream. */
  const relay = (seen: string[][]) => (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: Array<{ function: { name: string } }> }
    const names = (body.tools ?? []).map(entry => entry.function.name)
    seen.push(names)
    const sse = (events: unknown[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    if (names.some(name => name.includes('reference'))) return sse([{ error: { message: "Invalid 'tools[0].name': string does not match pattern.", type: 'upstream_error' } }])
    return sse([
      { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'probe_tool', arguments: '{"value":"probe"}' } }] } }] },
      { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ])
  }) as unknown as typeof fetch
  const setup = (id: string) => {
    const seen: string[][] = []
    const runtime = standaloneRoutingRuntime()
    // A connection of its own: probes are remembered per route for a while.
    const pool = accountLlmPool('account', [{ credential: llmConnection(id, {}), weight: 100, fetch: relay(seen) }])
    const models = new LlmPoolModels(pool, runtime, { structuredOutputs: false })
    return { seen, models, logical: pool.logical('main')! }
  }
  const tool = (name: string) => ({ name, description: 'Reads.', inputSchema: { type: 'object', properties: {} } })

  test('a relay that cannot take one of them is not trusted with native tools', async () => {
    const h = setup('probe-mangling')
    await Promise.all(h.models.learnToolCalling(h.logical, model => probeToolCalling(model, { tools: [tool('read_workspace'), tool('read_reference')] })))
    expect(h.seen[0]).toEqual(['read_workspace', 'read_reference', 'probe_tool'])
    expect(h.models.toolCallingSupported(h.logical)).toBe(false)
  })

  test('the same set without the word gets native tools', async () => {
    const h = setup('probe-clean')
    await Promise.all(h.models.learnToolCalling(h.logical, model => probeToolCalling(model, { tools: [tool('read_workspace'), tool('read_ref')] })))
    expect(h.models.toolCallingSupported(h.logical)).toBe(true)
  })
})

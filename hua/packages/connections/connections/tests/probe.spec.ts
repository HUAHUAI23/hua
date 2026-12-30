import * as ark from '@hua/generation-volcengine-ark'
import * as google from '@hua/generation-google-genai'
import * as images from '@hua/generation-openai-images'
import * as generation from '@hua/generation'
import { Context } from '@deepseek-ai/cordis'
import { newConnectionId } from '@hua/ids'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'

const secret = 'test-only-secret'

async function host(format = 'openai-compatible') {
  const ctx = new Context()
  const database = openTestDatabase()
  ctx.provide('huaDb', database.database)
  const network = vi.fn<typeof fetch>()
  const resolve = vi.fn(async () => ({ source: 'keychain', value: secret }))
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  vi.stubGlobal('fetch', network)
  onTestFinished(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    database.cleanup()
  })
  ctx.provide('credentials', { resolve })
  const plugin = ctx.plugin(connections, { testTimeoutMs: 500 })
  await plugin
  await ctx.plugin(generation)
  await ctx.plugin(ark)
  await ctx.plugin(google)
  await ctx.plugin(images)
  const record = {
    id: newConnectionId(), kind: 'llm', source: 'byok', upstream: 'Test', format,
    baseUrl: 'https://gateway.example.test/proxy/v1/', secretRef: 'TEST_REF', models: ['example'],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  } satisfies connections.ConnectionInput
  const remove = ctx.connections.selector.register(record)
  const remote: unknown = ctx.get('connectionsRemote')
  if (!(remote instanceof connections.ConnectionsRemoteController)) throw new Error('Missing controller')
  return { remote, service: ctx.connections, plugin, record, network, resolve, remove }
}

it.each([
  ['openai-compatible', '/v1/models', 'authorization', `Bearer ${secret}`],
  ['openai-responses', '/v1/models', 'authorization', `Bearer ${secret}`],
  ['anthropic', '/v1/models?limit=1', 'x-api-key', secret],
  ['google-genai', '/v1/models?pageSize=1', 'x-goog-api-key', secret],
] as const)('tests %s with one authenticated GET and no task service', async (format, path, auth, expected) => {
  const { service, record, network, resolve } = await host(format)
  network.mockResolvedValue(Response.json(format === 'google-genai' ? { models: [] } : { data: [] }))
  const result = await service.test(record.id)
  expect(result).toMatchObject({ ok: true, status: 200 })
  expect(result.latencyMs).toBeGreaterThanOrEqual(0)
  expect(resolve).toHaveBeenCalledWith('TEST_REF')
  expect(network).toHaveBeenCalledExactlyOnceWith(`https://gateway.example.test/proxy${path}`,
    expect.objectContaining({ method: 'GET', redirect: 'error' }))
  const headers = new Headers(network.mock.calls[0]?.[1]?.headers)
  expect(headers.get(auth)).toBe(expected)
  if (format === 'anthropic') expect(headers.get('anthropic-version')).toBe('2023-06-01')
  expect(JSON.stringify(result)).not.toContain(secret)
  expect(service.list()).toEqual([record])
})

it('returns safe diagnostics for denial, malformed listings, network and keychain failures', async () => {
  const { service, record, network, resolve } = await host()
  network.mockResolvedValueOnce(new Response(secret, { status: 401, statusText: secret }))
    .mockResolvedValueOnce(Response.json({ error: secret }))
    .mockRejectedValueOnce(new Error(secret))
  const denied = await service.test(record.id)
  expect(denied).toMatchObject({ ok: false, status: 401 })
  expect(denied.message).toContain('401')
  const invalid = await service.test(record.id)
  expect(invalid).toMatchObject({ ok: false, status: 200 })
  const offline = await service.test(record.id)
  resolve.mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce({ source: 'env', value: secret })
  const locked = await service.test(record.id)
  const ambient = await service.test(record.id)
  for (const result of [denied, invalid, offline, locked, ambient]) {
    expect(result.ok).toBe(false)
    expect(result.message).toBeTruthy()
    expect(JSON.stringify(result)).not.toContain(secret)
  }
  expect(network).toHaveBeenCalledTimes(3)
  expect(service.list()).toEqual([record])
})

it('tests a key saved in the encrypted store of the browser version', async () => {
  const { network, resolve, record, service } = await host()
  resolve.mockResolvedValueOnce({ source: 'hua-encrypted', value: secret })
  network.mockResolvedValueOnce(Response.json({ data: [{ id: 'example' }] }))
  expect(await service.test(record.id)).toMatchObject({ ok: true, outcome: 'ok' })
})

it('bounds the entire test and aborts a pending HTTP request on timeout', async () => {
  const { service, record, network } = await host()
  vi.useFakeTimers()
  network.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error(secret)) })
  }))
  const pending = service.test(record.id)
  await vi.advanceTimersByTimeAsync(500)
  const timedOut = await pending
  expect(timedOut).toMatchObject({ ok: false, latencyMs: 500 })
  expect(timedOut.message).toContain('超时')
  expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
})

it.each(['timeout', 'edit', 'remove', 'unload'] as const)('discards a late credential after %s', async action => {
  const { service, record, network, resolve, remove, plugin } = await host()
  const key = Promise.withResolvers<{ source: string, value: string }>()
  resolve.mockReturnValueOnce(key.promise)
  if (action === 'timeout') vi.useFakeTimers()
  const pending = service.test(record.id)
  if (action === 'timeout') await vi.advanceTimersByTimeAsync(500)
  if (action === 'edit') service.selector.replace({ ...record, enabled: false })
  if (action === 'remove') remove()
  if (action === 'unload') await plugin.dispose()
  expect((await pending).ok).toBe(false)
  key.resolve({ source: 'keychain', value: secret })
  await key.promise
  expect(network).not.toHaveBeenCalled()
})

it('keeps mock mode, missing records and cloud connections offline', async () => {
  const { service, record, network, resolve } = await host()
  expect((await service.test(newConnectionId())).ok).toBe(false)
  service.selector.replace({ ...record, source: 'cloud' })
  expect((await service.test(record.id)).ok).toBe(false)
  service.selector.replace(record)
  vi.stubEnv('HUA_MODEL_MODE', 'mock')
  expect((await service.test(record.id)).ok).toBe(false)
  expect(resolve).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})

it('probes the configured image gateway without enabling an LLM route', async () => {
  const { service, record, network } = await host()
  service.selector.replace({ ...record, kind: 'image', format: 'openai-images', baseUrl: 'https://images.example.test' })
  network.mockResolvedValue(Response.json({ data: [] }))
  expect((await service.test(record.id)).ok).toBe(true)
  expect(network).toHaveBeenCalledExactlyOnceWith('https://images.example.test/v1/models', expect.anything())
})

it('refuses unsafe addresses before reading the credential or contacting an endpoint', async () => {
  const { service, record, network, resolve } = await host()
  for (const baseUrl of ['http://remote.example.test', 'https://user:pass@remote.example.test', 'https://remote.example.test/?key=unsafe']) {
    expect(() => { service.selector.replace({ ...record, baseUrl }) }).toThrow()
    if (baseUrl.startsWith('https:')) {
      expect(() => { service.selector.replace({ ...record, baseUrl, enabled: false }) }).toThrow()
      continue
    }
    service.selector.replace({ ...record, baseUrl, enabled: false })
    expect((await service.test(record.id)).ok).toBe(false)
  }
  expect(resolve).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})

it.each([
  [402, '{}', 'quota'],
  [429, '{"error":{"code":"insufficient_quota"}}', 'quota'],
  [403, '{"error":{"message":"用户余额不足"}}', 'quota'],
  [401, '{}', 'auth'],
  [400, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}', 'auth'],
  [429, '{}', 'rate_limited'],
  [503, '{}', 'unavailable'],
  [404, '{}', 'endpoint'],
] as const)('classifies HTTP %d with %s as %s without repeating the provider text', async (status, body, outcome) => {
  const { service, record, network } = await host()
  network.mockResolvedValue(new Response(body, { status }))
  const result = await service.test(record.id)
  expect(result).toMatchObject({ ok: false, outcome, status })
  if (body !== '{}') expect(result.message).not.toContain(body)
})

it('reports an unanswered address, a locked keychain and simulated mode separately', async () => {
  const { service, record, network, resolve } = await host()
  network.mockRejectedValueOnce(new Error(secret))
  expect((await service.test(record.id)).outcome).toBe('unreachable')
  resolve.mockRejectedValueOnce(new Error(secret))
  expect((await service.test(record.id)).outcome).toBe('keychain')
  vi.stubEnv('HUA_MODEL_MODE', 'mock')
  expect((await service.test(record.id)).outcome).toBe('skipped')
})

it('says a media relay without a model list was reached but its key was not checked', async () => {
  const { service, record, network } = await host()
  service.selector.replace({ ...record, kind: 'video', format: 'volcengine-ark', baseUrl: 'https://relay.example.test/api/v3' })
  network.mockImplementation(async () => new Response('', { status: 404 }))
  expect(await service.test(record.id)).toMatchObject({ ok: true, outcome: 'unverified' })
  expect(network.mock.calls.map(([url]) => url)).toEqual([
    'https://relay.example.test/api/v3/models', 'https://relay.example.test/v1/models',
  ])
  expect(network.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it.each([
  ['openai-compatible', 'chat/completions', 'choices'],
  ['openai-responses', 'responses', 'output'],
  ['anthropic', 'messages', 'content'],
  ['google-genai', 'models/custom:generateContent', 'candidates'],
])('lists %s ids without persisting the draft, and bills only a manual test', async (format, path, field) => {
  const { remote, network, resolve, service, record } = await host(format)
  const input = { format, baseUrl: record.baseUrl, secret }
  network.mockResolvedValueOnce(Response.json(format === 'google-genai'
    ? { models: [{ name: 'models/custom' }] }
    : { data: [{ id: 'custom' }, { id: 'custom' }, { id: secret }, { id: '' }, { id: '../bad' }] }))
  expect(await remote.probeChat(input)).toEqual({ outcome: 'ok', models: ['custom'] })
  expect(network).toHaveBeenCalledOnce()
  expect(network.mock.calls[0]?.[1]?.body).toBeUndefined()
  expect(resolve).not.toHaveBeenCalled()
  network.mockResolvedValueOnce(Response.json({ [field]: [{}] }))
  expect(await remote.probeChat({ id: record.id, format, model: 'custom' })).toEqual({ outcome: 'ok' })
  expect(network).toHaveBeenCalledTimes(2)
  expect(network).toHaveBeenLastCalledWith(`https://gateway.example.test/proxy/v1/${path}`,
    expect.objectContaining({ method: 'POST', redirect: 'error' }))
  expect(service.list()).toEqual([record])
})

it('distinguishes denied, unsupported, offline and unknown model without forwarding provider text', async () => {
  const { remote, record, network } = await host()
  const input = { id: record.id, format: record.format }
  expect(await remote.probeChat({ ...input, baseUrl: 'https://other.example' })).toEqual({ outcome: 'auth' })
  expect(await remote.probeChat({ ...input, model: '../key' })).toEqual({ outcome: 'model' })
  expect(network).not.toHaveBeenCalled()
  network.mockResolvedValueOnce(new Response(secret, { status: 401 }))
    .mockResolvedValueOnce(new Response(secret, { status: 404 }))
    .mockRejectedValueOnce(new Error(secret))
    .mockResolvedValueOnce(new Response('model_not_found ' + secret, { status: 400 }))
  expect(await remote.probeChat(input)).toEqual({ outcome: 'auth' })
  expect(await remote.probeChat(input)).toEqual({ outcome: 'unsupported' })
  expect(await remote.probeChat(input)).toEqual({ outcome: 'unreachable' })
  expect(await remote.probeChat({ ...input, model: 'missing' })).toEqual({ outcome: 'model' })
  expect(network).toHaveBeenCalledTimes(4)
})

it.each([
  ['volcengine-ark', 'image'], ['volcengine-ark', 'video'],
  ['google-genai', 'image'], ['google-genai', 'video'], ['openai-images', 'image'],
] as const)('redacts encoded keys in default and custom %s %s diagnostics', async (format, kind) => {
  const { service, record, network, resolve } = await host()
  const key = 'demo/key+1'
  resolve.mockResolvedValue({ source: 'keychain', value: key })
  for (const custom of [false, true]) {
    const path = custom ? '/draw/demo%2Fkey+1' : '/prefix/demo%2fkey%2b1'
    service.selector.replace({
      ...record, kind, format, baseUrl: custom ? record.baseUrl : `https://gateway.example.test${path}`,
      ...(custom && { endpoints: kind === 'image' ? { imageGeneration: path } : { videoCreate: path, videoQuery: '/poll/{id}' } }),
    })
    network.mockResolvedValueOnce(new Response(null, { status: 403 }))
    const result = await service.test(record.id)
    expect(result).toMatchObject({ status: 403, outcome: 'auth', path: '/••••' })
    expect(decodeURIComponent(JSON.stringify(result))).not.toContain(key)
  }
})

it('keeps the redacted request path on a media timeout, without inventing an HTTP status', async () => {
  const { service, record, network } = await host()
  service.selector.replace({ ...record, kind: 'image', format: 'openai-images', endpoints: { imageEdit: `/edit/${secret}` } })
  network.mockImplementation((_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error(secret)) })
  }))
  vi.useFakeTimers()
  const pending = service.test(record.id)
  await vi.advanceTimersByTimeAsync(500)
  const result = await pending
  expect(result).toMatchObject({ ok: false, outcome: 'unreachable', path: '/edit/••••' })
  expect(result.status).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain(secret)
})

it('tests the first registered model alias when a relay serves the whole vendor', async () => {
  const { service, record, network } = await host()
  service.selector.replace({
    ...record, kind: 'image', vendor: 'openai', format: 'openai-images', models: [], modelAliases: { 'image/openai/gpt-image-1': 'draw-fast' },
    endpoints: { imageGeneration: '/submit/{model}' },
  })
  network.mockResolvedValueOnce(new Response(null, { status: 405 }))
  expect(await service.test(record.id)).toMatchObject({ ok: true, outcome: 'unverified' })
  expect(network.mock.calls[0]?.[0]).toMatchObject({ method: 'HEAD', url: 'https://gateway.example.test/submit/draw-fast' })
})

it('checks both custom Google operations without starting a task and reports only the failed path and status', async () => {
  const { service, record, network } = await host('google-genai')
  service.selector.replace({
    ...record, kind: 'video', modelAliases: { example: 'my/video' },
    endpoints: { videoCreate: '/submit/{model}', videoQuery: '/jobs/{id}' },
  })
  network.mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(new Response(null, { status: 403, statusText: secret }))
  const result = await service.test(record.id)
  expect(result).toMatchObject({ ok: false, status: 403, outcome: 'auth', path: '/jobs/probe' })
  expect(JSON.stringify(result)).not.toContain(secret)
  expect(network.mock.calls.map(([input]) => {
    expect.assert(input instanceof Request)
    expect(input.headers.get('x-goog-api-key')).toBe(secret)
    expect(input.method).toBe('HEAD')
    return input.url
  })).toEqual(['https://gateway.example.test/submit/my/video', 'https://gateway.example.test/jobs/probe'])
})

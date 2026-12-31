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

const relay = { baseUrl: 'https://relay.example.test', secret }
const image = ark.VOLCENGINE_SEEDREAM_SPECS[0]!.key
const video = ark.VOLCENGINE_SEEDANCE_SPECS[0]!.key

function expectReviewRequests(network: Awaited<ReturnType<typeof host>>['network'], expected: boolean) {
  const posts = network.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts.map(([url]) => new Request(url).url)).toEqual(expected ? [relay.baseUrl + '/?Action=ListAssetGroups&Version=2024-01-01'] : [])
}

it.each([
  { listing: 404, review: 200, outcome: 'compatible' },
  { listing: 200, review: 200, outcome: 'compatible' },
  { listing: 404, review: 404, outcome: 'mismatch' },
  { listing: 401, review: 200, outcome: 'auth' },
])('checks Bearer listings ($listing) and review ($review) independently of Google rejection', async ({ listing, review, outcome }) => {
  const { remote, network } = await host()
  network.mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers)
    if (headers.has('x-goog-api-key') || headers.get('authorization') !== 'Bearer ' + secret) return new Response(null, { status: 401 })
    if (init?.method === 'POST') return Response.json({ Result: { Items: [] } }, { status: review })
    return Response.json({ data: [] }, { status: new Request(url).url.endsWith('/v1/models') ? listing : 404 })
  })
  const result = await remote.probeRelay(relay)
  expectReviewRequests(network, listing !== 401)
  expect(result.outcome).toBe(outcome)
  if (outcome === 'compatible') expect(result).toMatchObject({ matches: [{ vendor: 'volcengine', review: 'available' }] })
})

it('reports a rejected review key when all model directories are missing', async () => {
  const { remote, network } = await host()
  network.mockImplementation(async (_url, init) => new Response(null, { status: init?.method === 'POST' ? 401 : 404 }))
  expect(await remote.probeRelay(relay)).toEqual({ outcome: 'auth' })
  expectReviewRequests(network, true)
})

it('keeps Google and a separate review key usable when Bearer listings reject the service key', async () => {
  const { remote, network } = await host()
  const reviewSecret = 'separate-test-only'
  network.mockImplementation(async (_url, init) => {
    const headers = new Headers(init?.headers)
    if (headers.get('x-goog-api-key') === secret) return Response.json({ models: [{ name: 'models/gemini-3-pro-image-preview' }] })
    if (init?.method === 'POST' && headers.get('authorization') === 'Bearer ' + reviewSecret) return Response.json({ Result: { Items: [] } })
    return new Response(null, { status: 401 })
  })
  const result = await remote.probeRelay({ ...relay, reviewSecret })
  expectReviewRequests(network, true)
  if (result.outcome !== 'compatible') throw new Error(result.outcome)
  expect(result.matches).toEqual(expect.arrayContaining([
    expect.objectContaining({ vendor: 'google', image: { status: 'available', models: ['image/google/gemini-3-pro-image-preview'] } }),
    expect.objectContaining({ vendor: 'volcengine', review: 'available' }),
  ]))
})

function stalledRequest(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error(secret)) }, { once: true })
  })
}

it.each(['review', 'google', 'fallback', 'slow'] as const)('retains confirmed relay capabilities with %s delays', async delay => {
  const { remote, network, service } = await host()
  service.registerGenerationVendor({
    apiVersion: 1, id: 'mirror', name: 'Mirror', protocol: 'volcengine', baseUrl: 'https://mirror.test',
  })
  vi.useFakeTimers()
  network.mockImplementation(async (url, init) => {
    const path = new URL(new Request(url).url).pathname
    if ((delay === 'review' && init?.method === 'POST') || (delay === 'google' && path === '/v1beta/models')
      || (delay === 'fallback' && path === '/api/v3/models')) return stalledRequest(init)
    await new Promise(resolve => setTimeout(resolve, 150))
    if (init?.method === 'POST') return Response.json({ Result: { Items: [] } })
    if (path === '/v1/models') return Response.json({ data: [{ id: image.split('/')[2] }] })
    return new Response(null, { status: 404 })
  })
  const pending = remote.probeRelay(relay)
  expect(network).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(650)
  expect(await pending).toMatchObject({ outcome: 'compatible', matches: [{
    vendor: 'volcengine', image: { status: 'available', models: [image] }, video: { status: 'first_generation' },
    review: delay === 'review' ? 'first_generation' : 'available',
  }] })
  expectReviewRequests(network, true)
  expect(network.mock.calls.filter(([, init]) => init?.signal?.aborted)).toHaveLength(delay === 'slow' ? 0 : 1)
})

it.each(['timeout', 'unload', 'missing'] as const)('distinguishes relay %s from complete network failure', async reason => {
  const { remote, network, plugin } = await host()
  vi.useFakeTimers()
  network.mockImplementation(async (_url, init) => {
    if (reason === 'missing' && init?.method === 'POST') return new Response(null, { status: 404 })
    return stalledRequest(init)
  })
  const pending = remote.probeRelay(relay)
  if (reason === 'unload') await plugin.dispose()
  await vi.advanceTimersByTimeAsync(1000)
  const outcomes = { timeout: 'unreachable', unload: 'cancelled', missing: 'mismatch' }
  expect(await pending).toEqual({ outcome: outcomes[reason] })
  expectReviewRequests(network, reason !== 'unload')
  if (reason === 'unload') expect(network.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true)
})

it.each(['http://127.0.0.1', 'https://ark.cn-beijing.volces.com/api/v3'])('skips relay review outside the adapter scope at %s', async baseUrl => {
  const { remote, network } = await host()
  network.mockImplementation(async (_url, init) => init?.method === 'POST'
    ? Response.json({ Result: { Items: [] } }) : Response.json({ data: [{ id: image.split('/')[2] }] }))
  expect(await remote.probeRelay({ ...relay, baseUrl })).toMatchObject({ outcome: 'compatible', matches: [
    { vendor: 'volcengine', image: { status: 'available' }, review: 'unsupported' },
  ] })
  expectReviewRequests(network, false)
})

it.each([
  { models: [image, video], status: 200, review: 'available' },
  { models: [image], status: 404, review: 'unsupported' },
  { models: [video], status: 401, review: 'auth' },
  { models: [], status: 200, review: 'available' },
  { models: [image], status: 503, review: 'first_generation' },
])('identifies Ark from $models and review $status without creating a task or group', async ({ models, status, review }) => {
  const { remote, network } = await host()
  network.mockImplementation(async (url, init) => {
    if (init?.method === 'POST') return Response.json({ Result: { Items: [] } }, { status })
    if (new Request(url).url.endsWith('/api/v3/models')) return Response.json({ data: models.map(key => ({ id: key.split('/')[2] })) })
    return new Response(null, { status: 404 })
  })
  const capability = (key: typeof image) => models.includes(key) ? { status: 'available', models: [key] } : { status: 'first_generation' }
  expect(await remote.probeRelay(relay)).toEqual({ outcome: 'compatible', matches: [{
    vendor: 'volcengine', format: 'volcengine-ark', image: capability(image), video: capability(video), review,
  }] })
  const requests = network.mock.calls.map(([input, init]) => new Request(input, init))
  expect(requests.map(request => [request.method, request.url]).sort()).toEqual([
    ['GET', relay.baseUrl + '/api/v3/models'], ['GET', relay.baseUrl + '/v1/models'],
    ['GET', relay.baseUrl + '/models'], ['POST', relay.baseUrl + '/?Action=ListAssetGroups&Version=2024-01-01'],
    ['GET', relay.baseUrl + '/v1beta/models?pageSize=1000'], ['GET', relay.baseUrl + '/models?pageSize=1000'],
  ].sort())
  expect(await requests.find(request => request.method === 'POST')?.json()).toEqual({ ProjectName: 'default', Filter: { GroupType: 'AIGC' }, PageNumber: 1, PageSize: 1 })
  for (const request of requests) {
    expect(request.redirect).toBe('error')
    expect(request.headers.get('authorization') ?? request.headers.get('x-goog-api-key')).toBe(
      request.url.includes('pageSize=') ? secret : 'Bearer ' + secret)
  }
})

it('keeps the separate key on the custom review path and ignores unrelated or echoed model names', async () => {
  const { remote, network } = await host()
  const reviewSecret = 'separate-test-only'
  network.mockImplementation(async (_url, init) => init?.method === 'POST'
    ? Response.json({ Result: { Items: [] } })
    : Response.json({ data: [{ id: 'gpt-image-1' }, { id: reviewSecret }, { id: secret }, null, { id: 'seedance' }] }))
  const result = await remote.probeRelay({ ...relay, baseUrl: relay.baseUrl + '/api/', reviewSecret, reviewPath: '/review' })
  if (result.outcome !== 'compatible') throw new Error(result.outcome)
  expect(result.matches).toEqual(expect.arrayContaining([
    expect.objectContaining({ vendor: 'volcengine', image: { status: 'first_generation' }, video: { status: 'first_generation' }, review: 'available' }),
    expect.objectContaining({ vendor: 'openai', image: { status: 'available', models: ['image/openai/gpt-image-1'] }, video: { status: 'unsupported' } }),
  ]))
  expect(JSON.stringify(result)).not.toContain(secret)
  expect(JSON.stringify(result)).not.toContain(reviewSecret)
  for (const [input, init] of network.mock.calls) {
    const request = new Request(input, init)
    if (request.method === 'POST') {
      expect(request.url).toBe(relay.baseUrl + '/api/review?Action=ListAssetGroups&Version=2024-01-01')
      expect(request.headers.get('authorization')).toBe('Bearer ' + reviewSecret)
    } else expect([...request.headers.values()]).not.toContain('Bearer ' + reviewSecret)
  }
})

it('reports a different format, key rejection and Google model names separately', async () => {
  const { remote, network } = await host()
  network.mockImplementation(async () => Response.json({ data: [{ id: 'unrelated' }] }))
  expect(await remote.probeRelay(relay)).toEqual({ outcome: 'mismatch' })
  network.mockImplementation(async () => Response.json({ message: secret }, { status: 401 }))
  expect(await remote.probeRelay(relay)).toEqual({ outcome: 'auth' })
  network.mockImplementation(async () => Response.json({ models: [{ name: 'models/gemini-3-pro-image-preview' }] }))
  expect(await remote.probeRelay(relay)).toMatchObject({ outcome: 'compatible', matches: [
    { vendor: 'google', image: { status: 'available' }, review: 'unsupported' },
  ] })
})

it('refuses unsafe or empty drafts and never sends a mock-mode request', async () => {
  const { remote, network } = await host()
  for (const patch of [{ secret: '' }, { reviewSecret: ' ' }, { baseUrl: 'http://external.test' },
    { baseUrl: relay.baseUrl + '/' + secret }, ...['//other.test', '/a/../b', '/%2e', '/images/generations', '/?Action=CreateAsset', ''].map(reviewPath => ({ reviewPath }))]) {
    expect(await remote.probeRelay({ ...relay, ...patch })).toEqual({ outcome: 'endpoint' })
  }
  vi.stubEnv('HUA_MODEL_MODE', 'mock')
  expect(await remote.probeRelay(relay)).toEqual({ outcome: 'skipped' })
  expect(network).not.toHaveBeenCalled()
})

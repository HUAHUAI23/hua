import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import * as routes from '@hua/generation-route'
import { newGenTaskId } from '@hua/ids'
import * as catalog from '@hua/model-catalog'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as google from '../src/index.ts'

const specs = google.GOOGLE_GENAI_MODEL_SPECS
const format = google.GOOGLE_GENAI_FORMAT
const baseUrl = 'https://genai.example.test/relay/v1beta'
const secret = 'google-fixture-only'
const imagen = ModelKeySchema.parse('image/google/imagen-4.0-generate-001')
const veo = ModelKeySchema.parse('video/google/veo-3.1-generate-preview')

async function boot(mode?: 'real' | 'mock') {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(() => { cleanup() })
  ctx.provide('huaDb', database)
  const http = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', http)
  vi.stubEnv('HUA_MODEL_MODE', mode)
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
  })
  await ctx.plugin(generation)
  await ctx.plugin(catalog)
  await ctx.plugin(connections)
  const resolve = vi.fn().mockResolvedValue({ source: 'keychain', value: secret })
  ctx.provide('credentials', { resolve })
  await ctx.plugin(routes)
  const plugin = await ctx.plugin(google)
  const service = ctx.generation
  const selector = ctx.connections.selector
  for (const kind of ['image', 'video'] as const) {
    selector.register({
      id: ConnectionIdSchema.parse(kind === 'image'
        ? '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101'
        : '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b102'),
      kind, source: 'byok', vendor: 'google', upstream: 'google', format, baseUrl,
      models: specs.filter(spec => spec.kind === kind).map(spec => spec.key),
      secretRef: 'GOOGLE_TEST_KEY', weight: 1, enabled: true, health: 'healthy', healthScore: 1,
    })
  }
  async function route({ kind, model }: generation.ValidatedGeneration) {
    const selected = selector.select({ kind, model, source: 'byok' })
    return ctx.generationRouteResolver.resolve(selected, newGenTaskId(), 'attempt-1', new AbortController().signal)
  }
  return { service, plugin, http, resolve, route, selector }
}

it('uses relay paths for Imagen and Veo including the operation name and confirmed cancellation', async () => {
  const { service, http, route, selector } = await boot('real')
  for (const { visionModels: _chat, ...record } of selector.list()) selector.replace({ ...record, models: [...record.models], endpoints: record.kind === 'video'
    ? { videoCreate: '/movie/{model}', videoQuery: '/query/{id}' } : { imageGeneration: '/draw/{model}' } })
  const name = 'models/veo-3.1-generate-preview/operations/job'
  http.mockResolvedValueOnce(Response.json({ predictions: [{ bytesBase64Encoded: 'YWJj', mimeType: 'image/png' }] }))
    .mockResolvedValueOnce(Response.json({ name })).mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ name, done: true, error: { code: 1, status: 'CANCELLED' } }))
  const params = { prompt: '湖面' }
  const image = service.validate({ model: imagen, params })
  await service.submit(image, await route(image))
  const video = service.validate({ model: veo, params })
  const context = await route(video)
  await service.submit(video, context)
  await service.callers.resolve(format, veo).cancelRelay!({ ...video, config: video.parsedConfig }, { ...context, providerTaskId: name })
  expect(http.mock.calls.map(([request]) => {
    expect.assert(request instanceof Request)
    return [request.method, new URL(request.url).pathname]
  })).toEqual([['POST', '/draw/imagen-4.0-generate-001'], ['POST', '/movie/veo-3.1-generate-preview'],
    ['POST', '/query/' + name + ':cancel'], ['GET', '/query/' + name]])
})

it.each([false, true])('encodes slashes in Google aliases according to the selected path (custom: %s)', async custom => {
  const { service, http, route, selector } = await boot('real')
  for (const { visionModels: _chat, ...record } of selector.list()) {
    const endpoints = record.kind === 'video'
      ? { videoCreate: '/movie/{model}', videoQuery: '/query/{id}' } : { imageGeneration: '/draw/{model}' }
    const model = record.kind === 'video' ? veo : imagen
    selector.replace({ ...record, models: [...record.models], modelAliases: { [model]: 'team/model' }, ...(custom && { endpoints }) })
  }
  http.mockResolvedValueOnce(Response.json({ predictions: [{ bytesBase64Encoded: 'YWJj', mimeType: 'image/png' }] }))
    .mockResolvedValueOnce(Response.json({ name: 'operations/video-1' }))
  for (const model of [imagen, veo]) {
    const task = service.validate({ model, params: { prompt: '海浪' } })
    await service.submit(task, await route(task))
  }
  expect(http.mock.calls.map(([request]) => {
    expect.assert(request instanceof Request)
    return new URL(request.url).pathname
  })).toEqual(custom ? ['/draw/team/model', '/movie/team/model'] : [
    '/relay/v1beta/models/team%2Fmodel:predict', '/relay/v1beta/models/team%2Fmodel:predictLongRunning',
  ])
})

it('unregisters every Google caller on unload and removes its models', async () => {
  const { service, plugin } = await boot()
  for (const { key } of specs) expect(service.callers.resolve(format, key).key).toBe(key)
  await plugin.dispose()
  for (const { key } of specs) {
    expect(service.models.has(key)).toBe(false)
    expect(() => service.callers.resolve(format, key)).toThrow(expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }))
  }
})

it('estimates Imagen and Veo and sends each request through its authenticated BYOK route', async () => {
  const { service, http, resolve, route } = await boot('real')
  const params = { prompt: '湖面' }
  const image = service.validate({ model: imagen, params })
  const video = service.validate({ model: veo, params })
  expect(service.estimate(image)).toMatchObject({ currency: 'USD', amount: 0.04 })
  expect(service.estimate(video)).toMatchObject({ currency: 'USD', amount: 3.2 })
  http.mockResolvedValueOnce(Response.json({ predictions: [{ bytesBase64Encoded: 'YWJj', mimeType: 'image/png' }] }))
    .mockResolvedValueOnce(Response.json({ name: 'operations/video-1' }))
  const imageRoute = await route(image)
  const videoRoute = await route(video)
  expect(imageRoute.connectionId).not.toBe(videoRoute.connectionId)
  expect(await service.submit(image, imageRoute)).toMatchObject({ outputs: [{ url: 'data:image/png;base64,YWJj' }] })
  expect(await service.submit(video, videoRoute)).toEqual({ status: 'running', providerTaskId: 'operations/video-1' })
  expect(resolve).toHaveBeenCalledTimes(2)
  expect(http.mock.calls.map(([request]) => {
    expect.assert(request instanceof Request)
    expect(request.headers.get('x-goog-api-key')).toBe(secret)
    expect(request.headers.has('authorization')).toBe(false)
    return request.url
  })).toEqual([
    `${baseUrl}/models/imagen-4.0-generate-001:predict`,
    `${baseUrl}/models/veo-3.1-generate-preview:predictLongRunning`,
  ])
})

it.each([undefined, 'mock'] as const)('replays images and Veo offline with mode %s and rejects cloud routes', async mode => {
  const { service, http, route } = await boot(mode)
  for (const { key } of specs) {
    const task = service.validate({ model: key, params: { prompt: '海浪' } })
    const context = await route(task)
    const cloud = { ...context, source: 'cloud' as const }
    await expect(service.submit(task, cloud)).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    const start = await service.submit(task, context)
    if (task.kind === 'image') {
      expect.assert(start.status === 'succeeded')
      expect(start.outputs).toHaveLength(1)
      expect(start.outputs?.[0]?.url).toMatch(/^data:image\/png;base64,/)
      continue
    }
    expect.assert(start.status === 'running')
    const caller = service.callers.resolve(format, key)
    const parsed = { ...task, config: task.parsedConfig }
    const providerTaskId = start.providerTaskId
    expect.assert(providerTaskId !== undefined)
    await expect(caller.poll!(parsed, { ...cloud, providerTaskId })).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    expect(await caller.poll!(parsed, { ...context, providerTaskId })).toMatchObject({
      status: 'succeeded', providerTaskId, outputs: [{ mimeType: 'video/mp4' }],
    })
  }
  expect(http).not.toHaveBeenCalled()
})

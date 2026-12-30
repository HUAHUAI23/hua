import { Context } from '@deepseek-ai/cordis'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import * as connections from '@hua/connections'
import { ConnectionIdSchema, type ModelKey } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import * as routes from '@hua/generation-route'
import { newGenTaskId, newMediaObjectId } from '@hua/ids'
import * as modelCatalog from '@hua/model-catalog'
import {
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_SEEDREAM_5_5_KEY,
  VOLCENGINE_SEEDREAM_5_PRO_KEY,
  type ProviderCallContext,
  type ProviderTask,
} from '@hua/provider-callers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as volcengineArk from '../src/index.ts'

const IMAGE_CONNECTION_ID = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101')
const VIDEO_CONNECTION_ID = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b102')
const ARK_BASE_URL = 'https://ark.example.test/api/v3'
const ARK_SECRET_REF = 'ARK_TEST_KEY'
const ARK_SECRET_VALUE = 'ark-fixture-secret-only'

const SEEDREAM_PRO_KEY = VOLCENGINE_SEEDREAM_5_PRO_KEY
const SEEDREAM_55_KEY = VOLCENGINE_SEEDREAM_5_5_KEY
const SEEDANCE_20_KEY = volcengineArk.volcengineSeedance20Spec.key

const ALL_ARK_MODEL_KEYS: readonly ModelKey[] = [
  SEEDREAM_PRO_KEY,
  SEEDREAM_55_KEY,
  ...volcengineArk.VOLCENGINE_SEEDANCE_SPECS.map(spec => spec.key),
]

const imageConnection = {
  vendor: 'volcengine',
  id: IMAGE_CONNECTION_ID,
  source: 'byok',
  kind: 'image',
  upstream: 'volcengine-ark',
  format: VOLCENGINE_ARK_FORMAT,
  baseUrl: ARK_BASE_URL,
  models: [SEEDREAM_PRO_KEY, SEEDREAM_55_KEY],
  secretRef: ARK_SECRET_REF,
  weight: 1,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
} satisfies connections.ConnectionInput

const videoConnection = {
  vendor: 'volcengine',
  id: VIDEO_CONNECTION_ID,
  source: 'byok',
  kind: 'video',
  upstream: 'volcengine-ark',
  format: VOLCENGINE_ARK_FORMAT,
  baseUrl: ARK_BASE_URL,
  models: volcengineArk.VOLCENGINE_SEEDANCE_SPECS.map(spec => spec.key),
  secretRef: ARK_SECRET_REF,
  weight: 1,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
} satisfies connections.ConnectionInput

function toProviderTask(validated: generation.ValidatedGeneration): ProviderTask {
  return {
    model: validated.model,
    config: validated.parsedConfig,
    media: validated.media,
    mode: validated.mode,
    pricingInput: validated.pricingInput,
  }
}

function toPollContext(route: generation.ConnectionRoute, providerTaskId: string): ProviderCallContext {
  return {
    connectionId: route.connectionId,
    source: route.source,
    transport: route.transport,
    providerTaskId,
    ...(route.baseUrl === undefined ? {} : { baseUrl: route.baseUrl }),
    ...(route.taskId === undefined ? {} : { taskId: route.taskId }),
    ...(route.submissionToken === undefined ? {} : { submissionToken: route.submissionToken }),
    ...(route.signal === undefined ? {} : { signal: route.signal }),
  }
}

async function bootHost(mode: 'mock' | 'real' | 'unset' = 'real') {
  vi.stubEnv('HUA_MODEL_MODE', mode === 'unset' ? undefined : mode)
  const fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)

  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(() => { cleanup() })
  ctx.provide('huaDb', database)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  })

  await ctx.plugin(generation)
  await ctx.plugin(modelCatalog)
  await ctx.plugin(connections)
  ctx.connections.selector.register(imageConnection)
  ctx.connections.selector.register(videoConnection)

  const resolveCredential = vi.fn<CredentialProvider['resolve']>().mockResolvedValue({
    source: 'keychain',
    value: ARK_SECRET_VALUE,
  })
  ctx.provide('credentials', { resolve: resolveCredential })
  await ctx.plugin(routes)
  const arkPlugin = await ctx.plugin(volcengineArk)

  return {
    ctx,
    service: ctx.generation,
    selector: ctx.connections.selector,
    routeResolver: ctx.generationRouteResolver,
    resolveCredential,
    fetchMock,
    arkPlugin,
  }
}

describe('@hua/generation-volcengine-ark registration and disposal', () => {
  it('registers all Seedream and Seedance callers and disposes them cleanly on unload', async () => {
    const { service, arkPlugin } = await bootHost('mock')

    for (const key of ALL_ARK_MODEL_KEYS) {
      const caller = service.callers.resolve(VOLCENGINE_ARK_FORMAT, key)
      expect(caller.format).toBe(VOLCENGINE_ARK_FORMAT)
      expect(caller.key).toBe(key)
    }

    await arkPlugin.dispose()

    for (const key of ALL_ARK_MODEL_KEYS) {
      expect(() => service.callers.resolve(VOLCENGINE_ARK_FORMAT, key))
        .toThrow(expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }))
      expect(service.models.has(key)).toBe(false)
    }
  })

  it('rolls back already-registered callers if a duplicate caller collides during load', async () => {
    vi.stubEnv('HUA_MODEL_MODE', 'mock')
    const ctx = new Context()
    onTestFinished(async () => {
      vi.unstubAllEnvs()
      await ctx.fiber.dispose()
    })

    await ctx.plugin(generation)
    await ctx.plugin(modelCatalog)

    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    ctx.provide('huaDb', database)
    await ctx.plugin(connections)

    // Pre-register the last Seedance caller so earlier Seedream/Seedance registrations must roll back.
    const existingCaller: generation.ModelCaller = {
      format: VOLCENGINE_ARK_FORMAT,
      key: SEEDANCE_20_KEY,
      start: async () => ({ status: 'running', providerTaskId: 'pre-existing' }),
    }
    ctx.generation.registerCaller(VOLCENGINE_ARK_FORMAT, SEEDANCE_20_KEY, existingCaller)

    await expect(ctx.plugin(volcengineArk)).rejects.toMatchObject({ code: 'HUA_GEN_DUPLICATE_CALLER' })

    expect(() => ctx.generation.callers.resolve(VOLCENGINE_ARK_FORMAT, SEEDREAM_PRO_KEY))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }))
    expect(ctx.generation.callers.resolve(VOLCENGINE_ARK_FORMAT, SEEDANCE_20_KEY)).toBe(existingCaller)
  })
})

describe('@hua/generation-volcengine-ark offline mock replay', () => {
  it('recovers each video by its original ID after reloading the plugin', async () => {
    const { ctx, arkPlugin, service, fetchMock } = await bootHost('mock')
    const route: generation.ConnectionRoute = {
      connectionId: VIDEO_CONNECTION_ID, source: 'byok', format: VOLCENGINE_ARK_FORMAT,
      transport: { request: fetchMock },
    }
    const video = (durationSeconds: number, returnLastFrame: boolean) => service.validate({
      model: SEEDANCE_20_KEY, params: { prompt: 'sunrise', durationSeconds, returnLastFrame },
    })
    const original = video(5, true)
    const first = await service.submit(original, route)
    await arkPlugin.dispose()
    await ctx.plugin(volcengineArk)
    const other = video(8, false)
    const second = await service.submit(other, route)
    expect(second.providerTaskId).not.toBe(first.providerTaskId)
    const caller = service.callers.resolve(VOLCENGINE_ARK_FORMAT, SEEDANCE_20_KEY)
    const collect = async (task: typeof original, id: string) => {
      const poll = () => caller.poll!(toProviderTask(task), toPollContext(route, id))
      let result = await poll()
      for (let i = 0; i < 2 && result.status !== 'succeeded'; i++) result = await poll()
      expect(result).toMatchObject({ status: 'succeeded', providerTaskId: id })
      expect(result.outputs?.[0]?.url).toBe(`https://ark.mock.invalid/outputs/${id}.mp4`)
      return result
    }
    const [a, b] = await Promise.all([collect(original, first.providerTaskId!), collect(other, second.providerTaskId!)])
    expect(a.outputs).toHaveLength(2)
    expect(a.usage?.durationSeconds).toBe(5)
    expect(b.outputs).toHaveLength(1)
    expect(b.usage?.durationSeconds).toBe(8)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['mock', 'unset'] as const)(
    'replays Seedream image and Seedance video start/poll/cancel offline when HUA_MODEL_MODE=%s',
    async mode => {
      const { service, fetchMock, resolveCredential } = await bootHost(mode)
      const failTransport = {
        request: vi.fn(async () => {
          throw new Error('Mock mode must never invoke the outer transport')
        }),
      }
      const mockImageRoute: generation.ConnectionRoute = {
        connectionId: IMAGE_CONNECTION_ID,
        source: 'byok',
        format: VOLCENGINE_ARK_FORMAT,
        transport: failTransport,
      }
      const mockVideoRoute: generation.ConnectionRoute = {
        connectionId: VIDEO_CONNECTION_ID,
        source: 'byok',
        format: VOLCENGINE_ARK_FORMAT,
        transport: failTransport,
      }

      // Seedream 5.0 Pro text-to-image
      const imageTask = service.validate({
        model: SEEDREAM_PRO_KEY,
        params: { prompt: '雨后青石板巷口的橘猫' },
      })
      const imageEstimate = service.estimate(imageTask)
      expect(imageEstimate.amount).toBeGreaterThan(0)
      const imageResult = await service.submit(imageTask, mockImageRoute)
      expect(imageResult.status).toBe('succeeded')
      expect(imageResult.outputs).toHaveLength(1)
      expect(imageResult.outputs?.[0]?.mimeType).toBe('image/png')
      expect(imageResult.outputs?.[0]?.url).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)

      // Seedream 5.5 JPEG output
      const image55Task = service.validate({
        model: SEEDREAM_55_KEY,
        params: { prompt: '霓虹雨夜屋顶', outputFormat: 'jpeg' },
      })
      const image55Result = await service.submit(image55Task, mockImageRoute)
      expect(image55Result.status).toBe('succeeded')
      expect(image55Result.outputs?.[0]?.mimeType).toBe('image/jpeg')

      // Seedance 2.0 async video submit + poll progression (queued -> running -> succeeded)
      const videoTask = service.validate({
        model: SEEDANCE_20_KEY,
        params: { prompt: '海上日出延时摄影', durationSeconds: 5, returnLastFrame: true },
      })
      const videoEstimate = service.estimate(videoTask)
      expect(videoEstimate.amount).toBeGreaterThan(0)

      const start = await service.submit(videoTask, mockVideoRoute)
      expect(start.status).toBe('running')
      expect(start.providerTaskId).toMatch(/^cgt-mock-/)

      const caller = service.callers.resolve(VOLCENGINE_ARK_FORMAT, SEEDANCE_20_KEY)
      const providerTask = toProviderTask(videoTask)
      const pollContext = toPollContext(mockVideoRoute, start.providerTaskId!)

      expect(await caller.poll!(providerTask, pollContext)).toEqual({
        providerTaskId: start.providerTaskId,
        status: 'queued',
      })
      expect(await caller.poll!(providerTask, pollContext)).toEqual({
        providerTaskId: start.providerTaskId,
        status: 'running',
      })
      const finished = await caller.poll!(providerTask, pollContext)
      expect(finished.status).toBe('succeeded')
      expect(finished.outputs).toHaveLength(2)
      expect(finished.outputs?.[0]?.url).toBe(`https://ark.mock.invalid/outputs/${start.providerTaskId}.mp4`)
      expect(finished.outputs?.[1]?.url).toContain(`${start.providerTaskId}-last-frame.jpg`)
      expect(finished.outputs?.[1]?.expiresAt).toBe(1_800_086_300_000)
      expect(finished.usage).toEqual({ completion_tokens: 90, total_tokens: 100, durationSeconds: 5 })

      // Seedance cancel flow in mock mode
      const cancelStart = await service.submit(videoTask, mockVideoRoute)
      expect(cancelStart.providerTaskId).not.toBe(start.providerTaskId)
      await expect(
        caller.cancel!(providerTask, toPollContext(mockVideoRoute, cancelStart.providerTaskId!)),
      ).resolves.toBeUndefined()

      expect(failTransport.request).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(resolveCredential).not.toHaveBeenCalled()
    },
  )

  it('rejects non-BYOK routes even in mock mode', async () => {
    const { service } = await bootHost('mock')
    const task = service.validate({
      model: SEEDREAM_PRO_KEY,
      params: { prompt: '测试云端路由拦截' },
    })
    await expect(service.submit(task, {
      connectionId: IMAGE_CONNECTION_ID,
      source: 'cloud',
      format: VOLCENGINE_ARK_FORMAT,
      transport: { request: async () => new Response() },
    })).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
  })
})

describe('@hua/generation-volcengine-ark Host BYOK integration (HUA_MODEL_MODE=real)', () => {
  it('sends a relayed reference video to Seedance and rechecks availability before submission', async () => {
    const { ctx, service, selector, routeResolver, fetchMock } = await bootHost('real')
    const stop = ctx.on('hua/generation/can-relay-video', model => model === SEEDANCE_20_KEY ? true : undefined)
    const media = [{ kind: 'video', role: 'reference', mediaObjectId: newMediaObjectId() }] as const
    const validated = service.validate({ model: SEEDANCE_20_KEY, params: { prompt: '海浪' }, media })
    const selected = selector.select({ kind: 'video', model: validated.model, source: 'byok' })
    const route = await routeResolver.resolve(selected, newGenTaskId(), 'reference', new AbortController().signal)
    const url = 'https://private.invalid/video?signature=temporary'
    const options = { ...route, resolveMedia: () => url }
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'cgt-video' }))
    await expect(service.submit(validated, options)).resolves.toMatchObject({ providerTaskId: 'cgt-video' })
    const request = new Request(...fetchMock.mock.calls[0]!)
    expect(await request.json()).toMatchObject({
      content: [{ type: 'text' }, { type: 'video_url', role: 'reference_video', video_url: { url } }],
    })
    stop()
    expect(() => service.submit(validated, options)).toThrow(/公网 HTTPS/)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('validates, estimates, routes BYOK, and submits a Seedream image generation over HTTPS', async () => {
    const { service, selector, routeResolver, resolveCredential, fetchMock } = await bootHost('real')

    const validated = service.validate({
      model: SEEDREAM_PRO_KEY,
      params: { prompt: '青石板巷口的橘猫', size: '2K' },
    })
    const estimate = service.estimate(validated)
    expect(estimate.amount).toBeGreaterThan(0)
    expect(estimate.currency).toBe('CNY')

    const selected = selector.select({ kind: validated.kind, model: validated.model, source: 'byok' })
    expect(selected.id).toBe(IMAGE_CONNECTION_ID)

    const route = await routeResolver.resolve(
      selected,
      newGenTaskId(),
      'ark-image-attempt-1',
      new AbortController().signal,
    )

    fetchMock.mockResolvedValueOnce(Response.json({
      data: [{
        url: 'https://media.example.test/outputs/seedream-001.png',
        output_format: 'png',
        size: '2048x2048',
      }],
      usage: { generated_images: 1, output_tokens: 1024, total_tokens: 1024 },
    }, { headers: { 'x-request-id': 'req-seedream-001' } }))

    const result = await service.submit(validated, route)

    expect(resolveCredential).toHaveBeenCalledWith(ARK_SECRET_REF)
    expect(resolveCredential).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()

    const sent = fetchMock.mock.calls[0]?.[0]
    expect.assert(sent instanceof Request)
    expect(sent.url).toBe(`${ARK_BASE_URL}/images/generations`)
    expect(sent.method).toBe('POST')
    expect(sent.redirect).toBe('error')
    expect(sent.headers.get('authorization')).toBe(`Bearer ${ARK_SECRET_VALUE}`)
    expect(JSON.parse(await sent.text())).toMatchObject({
      model: volcengineArk.VOLCENGINE_SEEDREAM_5_PRO_MODEL,
      prompt: '青石板巷口的橘猫',
      size: '2K',
    })

    expect(result.status).toBe('succeeded')
    expect(result.outputs).toEqual([
      { url: 'https://media.example.test/outputs/seedream-001.png', mimeType: 'image/png' },
    ])
    expect(result.usage).toMatchObject({ generated_images: 1, output_tokens: 1024, total_tokens: 1024 })
    expect(JSON.stringify({ validated, estimate, result })).not.toContain(ARK_SECRET_VALUE)
  })

  it('rejects local Seedance video before approval or transport, including previously validated submissions', async () => {
    const { service, resolveCredential, fetchMock } = await bootHost('real')
    const input = { model: SEEDANCE_20_KEY, params: { prompt: '海浪' } }
    const media = [{ kind: 'video', role: 'reference', mediaObjectId: newMediaObjectId() }] as const
    expect(() => service.validate({ ...input, media })).toThrow(/公网 HTTPS/)
    expect(() => service.submit({ ...service.validate(input), media }, {
      connectionId: VIDEO_CONNECTION_ID, format: VOLCENGINE_ARK_FORMAT, source: 'byok', transport: { request: fetchMock },
    })).toThrow(/公网 HTTPS/)
    expect(resolveCredential).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('validates, estimates, routes BYOK, and runs Seedance async video submit and poll', async () => {
    const { service, selector, routeResolver, resolveCredential, fetchMock } = await bootHost('real')

    const validated = service.validate({
      model: SEEDANCE_20_KEY,
      params: { prompt: '海浪拍打礁石', durationSeconds: 5, returnLastFrame: true },
    })
    const estimate = service.estimate(validated)
    expect(estimate.amount).toBeGreaterThan(0)
    expect(estimate.currency).toBe('CNY')

    const selected = selector.select({ kind: validated.kind, model: validated.model, source: 'byok' })
    expect(selected.id).toBe(VIDEO_CONNECTION_ID)

    const route = await routeResolver.resolve(
      selected,
      newGenTaskId(),
      'ark-video-attempt-1',
      new AbortController().signal,
    )

    const providerTaskId = 'cgt-host-001'
    fetchMock
      .mockResolvedValueOnce(Response.json({ id: providerTaskId }))
      .mockResolvedValueOnce(Response.json({ id: providerTaskId, status: 'queued' }))
      .mockResolvedValueOnce(Response.json({ id: providerTaskId, status: 'running' }))
      .mockResolvedValueOnce(Response.json({
        id: providerTaskId,
        status: 'succeeded',
        updated_at: 1_800_000_000,
        execution_expires_after: 172_800,
        content: {
          video_url: 'https://media.example.test/outputs/seedance-001.mp4',
          last_frame_url: 'https://media.example.test/outputs/seedance-001-last.jpg?x-expires=1800086300',
        },
        duration: 5,
        usage: { completion_tokens: 120, total_tokens: 140 },
      }))

    const start = await service.submit(validated, route)
    expect(start).toEqual({ status: 'running', providerTaskId })

    const caller = service.callers.resolve(VOLCENGINE_ARK_FORMAT, SEEDANCE_20_KEY)
    const providerTask = toProviderTask(validated)
    const pollContext = toPollContext(route, providerTaskId)

    expect(await caller.poll!(providerTask, pollContext)).toEqual({ providerTaskId, status: 'queued' })
    expect(await caller.poll!(providerTask, pollContext)).toEqual({ providerTaskId, status: 'running' })
    const done = await caller.poll!(providerTask, pollContext)

    expect(done).toEqual({
      providerTaskId,
      status: 'succeeded',
      outputs: [
        { url: 'https://media.example.test/outputs/seedance-001.mp4', expiresAt: 1_800_086_400_000 },
        { url: 'https://media.example.test/outputs/seedance-001-last.jpg?x-expires=1800086300', expiresAt: 1_800_086_300_000 },
      ],
      usage: { completion_tokens: 120, total_tokens: 140, durationSeconds: 5 },
    })

    expect(resolveCredential).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledTimes(4)

    const startReq = fetchMock.mock.calls[0]?.[0]
    expect.assert(startReq instanceof Request)
    expect(startReq.url).toBe(`${ARK_BASE_URL}/contents/generations/tasks`)
    expect(startReq.method).toBe('POST')
    expect(startReq.headers.get('authorization')).toBe(`Bearer ${ARK_SECRET_VALUE}`)

    const pollReq = fetchMock.mock.calls[3]?.[0]
    expect.assert(pollReq instanceof Request)
    expect(pollReq.url).toBe(`${ARK_BASE_URL}/contents/generations/tasks/${providerTaskId}`)
    expect(pollReq.method).toBe('GET')
    expect(pollReq.headers.get('authorization')).toBe(`Bearer ${ARK_SECRET_VALUE}`)
    expect(JSON.stringify({ validated, estimate, start, done })).not.toContain(ARK_SECRET_VALUE)
  })

  it('maps HTTP errors through GenerationError without leaking credentials or prompt text', async () => {
    const { service, selector, routeResolver, fetchMock } = await bootHost('real')
    const validated = service.validate({
      model: SEEDREAM_PRO_KEY,
      params: { prompt: '秘密提示词内容' },
    })
    const selected = selector.select({ kind: validated.kind, model: validated.model, source: 'byok' })
    const route = await routeResolver.resolve(selected, newGenTaskId(), 'ark-err-1', new AbortController().signal)

    fetchMock.mockResolvedValueOnce(Response.json(
      { error: { code: 'RateLimitExceeded', message: `秘密提示词内容 ${ARK_SECRET_VALUE}` } },
      { status: 429 },
    ))
    const retryableErr = service.submit(validated, route)
    await expect(retryableErr).rejects.toBeInstanceOf(generation.GenerationError)
    await expect(retryableErr).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(retryableErr).rejects.not.toThrow(/秘密提示词内容|ark-fixture-secret-only/)

    fetchMock.mockResolvedValueOnce(Response.json(
      { error: { code: 'AuthenticationError', message: ARK_SECRET_VALUE } },
      { status: 401 },
    ))
    const fatalErr = service.submit(validated, route)
    await expect(fatalErr).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_FAILED' })
    await expect(fatalErr).rejects.not.toThrow(/ark-fixture-secret-only/)
  })
})

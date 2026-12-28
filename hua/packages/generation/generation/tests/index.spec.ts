import { describe, expect, it, vi } from 'vitest'
import { MediaObjectIdSchema, ModelKeySchema } from '@hua/contracts'
import type { CanvasNode, MediaSlotSource } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import { HuaGenerationService, GenerationError, RetryableSubmissionRejection, type ModelCaller, type ModelSpec } from '../src/index.ts'
import { ProviderCallerError } from '@hua/provider-callers'
import { z } from 'zod'

const modelKey = ModelKeySchema.parse('image/test/demo')
const mediaId = MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b001')

function spec(overrides: Partial<ModelSpec> = {}): ModelSpec {
  const base: ModelSpec = {
    key: modelKey,
    kind: 'image',
    displayName: 'Demo image',
    apiFormats: ['test-images'],
    paramsSchema: z.record(z.string(), z.unknown()).transform(params => ({
      ...params,
      count: typeof params.count === 'number' ? params.count : 1,
    })),
    capabilities: { outputKind: 'image', maxInputImages: 1, supportsReferenceImages: true },
    pricingProfile: { currency: 'USD', estimate: input => ({ currency: 'USD', amount: Number(input.count ?? 1), metrics: { count: Number(input.count ?? 1) } }) },
    prepareConfig: input => ({ ...input.params, mediaCount: input.media.length }),
    parseConfig: config => config,
    getTaskMode: () => 'sync',
    getPricingInput: config => ({ count: Number(config.count ?? 1) }),
    collectInputResources: () => [],
  }
  return { ...base, ...overrides }
}

function route() {
  return {
    connectionId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002' as never,
    source: 'byok' as const,
    format: 'test-images',
    transport: { request: vi.fn(async () => new Response('{}')) },
  }
}

describe('HuaGenerationService', () => {
  it('rejects unknown models before provider work', () => {
    const service = new HuaGenerationService()
    expect(() => service.validate({ model: ModelKeySchema.parse('image/test/missing') })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_MODEL_NOT_FOUND' }),
    )
  })

  it('rejects duplicate model registrations', () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    expect(() => service.models.register(spec())).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_MODEL' }),
    )
  })

  it('resolves parameter defaults before preparing and validating media', () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const task = service.validate({ model: modelKey, media: [{ mediaObjectId: mediaId, kind: 'image' }] })
    expect(task.params).toEqual({ count: 1 })
    expect(task.config).toMatchObject({ count: 1, mediaCount: 1 })
  })

  it('rejects media over the declared limit and unsupported frame roles', () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const second = { mediaObjectId: MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003'), kind: 'image' as const }
    expect(() => service.validate({ model: modelKey, media: [{ mediaObjectId: mediaId, kind: 'image' }, second] })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }),
    )
    expect(() => service.validate({ model: modelKey, media: [{ mediaObjectId: mediaId, kind: 'image', role: 'first_frame' }] })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }),
    )
  })

  it('submits through a matching caller and keeps the public view executable-free', async () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const start = vi.fn(async () => ({ status: 'succeeded' as const, outputs: [{ url: 'https://example.test/image.png' }] }))
    service.registerCaller('test-images', modelKey, { format: 'test-images', key: modelKey, start })
    const task = service.validate({ model: modelKey })
    const submission = {
      ...route(), taskId: newGenTaskId(), submissionToken: 'attempt-1',
      signal: new AbortController().signal, baseUrl: 'https://provider.test/v1',
    }
    const beforeStart = vi.fn()
    await expect(service.submit(task, { ...submission, beforeStart })).resolves.toMatchObject({ status: 'succeeded' })
    expect(beforeStart).toHaveBeenCalledBefore(start)
    expect(start).toHaveBeenCalledOnce()
    const { format: _format, ...context } = submission
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ model: modelKey }), context)
    const view = service.spec(modelKey)
    expect(view).not.toHaveProperty('paramsSchema')
    expect(view).not.toHaveProperty('prepareConfig')
  })

  it.each(['byok', 'cloud'] as const)('passes the selected %s source and connection to its caller unchanged', async source => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const start = vi.fn<NonNullable<ModelCaller['start']>>().mockResolvedValue({ status: 'succeeded' })
    service.registerCaller('test-images', modelKey, { format: 'test-images', key: modelKey, start })
    const selected = route()
    await service.submit(service.validate({ model: modelKey }), { ...selected, source })
    expect(start.mock.calls[0]?.[1]).toMatchObject({ connectionId: selected.connectionId, source })
  })

  it.each([
    { statusCode: 408, rejected: false },
    { statusCode: 429, rejected: false },
    { statusCode: 429, rejected: true },
    { statusCode: 500, rejected: false },
  ])('checks HTTP $statusCode and explicit rejection = $rejected before switching routes', async ({ statusCode, rejected }) => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    service.registerCaller('test-images', modelKey, {
      format: 'test-images', key: modelKey,
      start: async () => {
        throw new ProviderCallerError('Transient upstream failure', 'HUA_GEN_PROVIDER_RETRYABLE', {
          statusCode, ...(rejected && { submissionRejected: true }),
        })
      },
    })
    const result = service.submit(service.validate({ model: modelKey }), route())
    if (rejected) {
      await expect(result).rejects.toBeInstanceOf(RetryableSubmissionRejection)
    } else {
      await expect(result).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
      await expect(result).rejects.not.toBeInstanceOf(RetryableSubmissionRejection)
    }
  })

  it('rejects missing callers and duplicate callers, and unregisters callers', () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const task = service.validate({ model: modelKey })
    const beforeStart = vi.fn()
    expect(() => service.submit(task, { ...route(), beforeStart })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }),
    )
    expect(beforeStart).not.toHaveBeenCalled()
    const caller = { format: 'test-images', key: modelKey, start: async () => ({ status: 'succeeded' as const }) }
    const dispose = service.registerCaller('test-images', modelKey, caller)
    expect(() => service.registerCaller('test-images', modelKey, caller)).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_CALLER' }),
    )
    expect(() => service.submit(service.validate({ model: modelKey }), { ...route(), format: 'other' })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }),
    )
    dispose()
    expect(() => service.submit(task, route())).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }),
    )
  })

  it('estimates from the same parsed configuration', () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const task = service.validate({ model: modelKey })
    expect(service.estimate(task)).toEqual({ currency: 'USD', amount: 1, metrics: { count: 1 } })
  })

  it('exposes the stable error class', () => {
    expect(new GenerationError('safe', 'HUA_GEN_INVALID_CONFIG')).toBeInstanceOf(Error)
  })

  it('normalizes ProviderCallerError into GenerationError on submit while preserving non-provider errors', async () => {
    const service = new HuaGenerationService()
    service.models.register(spec())
    const start = vi.fn()
      .mockRejectedValueOnce(new ProviderCallerError('Volcengine Ark returned HTTP 400 (InvalidParameter)', 'HUA_GEN_PROVIDER_FAILED', { statusCode: 400 }))
      .mockRejectedValueOnce(new ProviderCallerError('Volcengine Ark returned HTTP 500', 'HUA_GEN_PROVIDER_RETRYABLE', { statusCode: 500 }))
      .mockRejectedValueOnce(new DOMException('Provider request cancelled', 'AbortError'))
    service.registerCaller('test-images', modelKey, { format: 'test-images', key: modelKey, start })
    const task = service.validate({ model: modelKey })

    const permanentErr = await service.submit(task, route()).catch((error: unknown) => error)
    expect(permanentErr).toBeInstanceOf(GenerationError)
    expect(permanentErr).toMatchObject({
      code: 'HUA_GEN_PROVIDER_FAILED',
      message: 'Volcengine Ark returned HTTP 400 (InvalidParameter)',
    })
    expect((permanentErr as GenerationError).cause).toBeInstanceOf(ProviderCallerError)

    const retryableErr = await service.submit(task, route()).catch((error: unknown) => error)
    expect(retryableErr).toBeInstanceOf(GenerationError)
    expect(retryableErr).toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })

    const abortErr = await service.submit(task, route()).catch((error: unknown) => error)
    expect(abortErr).not.toBeInstanceOf(GenerationError)
    expect(abortErr).toMatchObject({ name: 'AbortError' })
  })

  it('enforces single first/last image frames, reference caps, and defensive ui views', () => {
    const videoKey = ModelKeySchema.parse('video/test/demo')
    const secondId = MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b004')
    const service = new HuaGenerationService()
    const videoSpec = spec({
      key: videoKey,
      kind: 'video',
      capabilities: {
        outputKind: 'video',
        maxInputImages: 4,
        maxReferenceImages: 1,
        supportsFirstFrame: true,
        supportsLastFrame: true,
        supportsReferenceImages: true,
        supportsLastFrameOutput: true,
      },
      pricingProfile: {
        currency: 'CNY',
        billingMetric: 'duration_second',
        tiers: ['resolution:720p'],
        estimate: () => ({ currency: 'CNY', amount: 2.5, metrics: { durationSeconds: 5 } }),
      },
      ui: {
        defaults: { resolution: '720p' },
        fields: [{ key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: [{ label: '720p', value: '720p' }] }],
        frame: {
          ratioKey: 'ratio',
          ratios: [{ label: '16:9', value: '16:9' }],
          resolutionKey: 'resolution',
          resolutions: [{ label: '720p', value: '720p' }],
        },
      },
      collectInputResources: () => [],
    })
    service.models.register(videoSpec)
    expect(service.models.has(videoKey)).toBe(true)
    expect(service.models.has(modelKey)).toBe(false)

    expect(() => service.validate({
      model: videoKey,
      media: [
        { mediaObjectId: mediaId, kind: 'image', role: 'first_frame' },
        { mediaObjectId: secondId, kind: 'image', role: 'first_frame' },
      ],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    expect(() => service.validate({
      model: videoKey,
      media: [
        { mediaObjectId: mediaId, kind: 'image', role: 'last_frame' },
        { mediaObjectId: secondId, kind: 'image', role: 'last_frame' },
      ],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    expect(() => service.validate({
      model: videoKey,
      media: [{ mediaObjectId: mediaId, kind: 'video', role: 'first_frame' }],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    expect(() => service.validate({
      model: videoKey,
      media: [
        { mediaObjectId: mediaId, kind: 'image', role: 'reference' },
        { mediaObjectId: secondId, kind: 'image', role: 'reference' },
      ],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    const validated = service.validate({
      model: videoKey,
      media: [{ mediaObjectId: mediaId, kind: 'image', role: 'first_frame', metadata: { mimeType: 'image/png', hasAlpha: true } }],
    })
    expect(validated.kind).toBe('video')

    const firstView = service.spec(videoKey)
    const secondView = service.spec(videoKey)
    expect(firstView.pricing).toEqual({ currency: 'CNY', billingMetric: 'duration_second', tiers: ['resolution:720p'] })
    expect(firstView.ui?.defaults).toEqual({ resolution: '720p' })
    expect(firstView.ui).not.toBe(secondView.ui)
    expect(firstView.ui?.fields[0]?.options).not.toBe(secondView.ui?.fields[0]?.options)
    expect(firstView.pricing.tiers).not.toBe(secondView.pricing.tiers)
  })
})

describe('generation.fromCanvasNode', () => {
  const canvasId = newCanvasId()
  const image: Extract<CanvasNode['data'], { nodeType: 'image_generation' }> = {
    nodeType: 'image_generation', title: 'Test', model: modelKey, prompt: 'sunrise',
    params: { prompt: 'stale' }, mediaSlots: {}, mediaView: { versions: [] },
  } as const

  function node(data: CanvasNode['data']): CanvasNode {
    return { id: newNodeId(), createdBy: 'person', frame: { position: { x: 0, y: 0 } }, data }
  }

  function slot(order: number, source: MediaSlotSource, required = true) {
    return { id: newSlotItemId(), order, required, source }
  }

  function setup(nodes: CanvasNode[], overrides?: Partial<ModelSpec>) {
    const read = vi.fn((id: typeof canvasId) => ({ id, seq: 1, nodes, edges: [] }))
    const service = new HuaGenerationService(undefined, undefined, () => ({ read }))
    service.models.register(spec(overrides))
    return { service, read }
  }

  it('reads once and validates the node prompt and ordered reference images with the model', () => {
    const uploadId = newMediaObjectId()
    const selectedId = newMediaObjectId()
    const taskId = newGenTaskId()
    const upload = node({ nodeType: 'local_upload', title: 'Upload', media: { kind: 'image', mimeType: 'image/png', mediaObjectId: uploadId } })
    const upstream = node({ ...image, mediaView: {
      versions: [{ taskId, mediaIds: [mediaId, selectedId] }], selected: { taskId, index: 1 },
    } })
    const target = node({ ...image, mediaSlots: { inputImages: [
      slot(2, { type: 'node_output', nodeId: upstream.id }),
      slot(0, { type: 'media_object', mediaObjectId: mediaId }),
      slot(1, { type: 'node_output', nodeId: upload.id }),
      slot(3, { type: 'node_output', nodeId: newNodeId() }, false),
    ] } })
    const prepareConfig = vi.fn(spec().prepareConfig)
    const { service, read } = setup([upload, target, upstream], {
      capabilities: { outputKind: 'image', supportsReferenceImages: true, maxInputImages: 3 }, prepareConfig,
    })
    const draft = service.fromCanvasNode(canvasId, target.id)
    expect(read).toHaveBeenCalledExactlyOnceWith(canvasId)
    const media = [mediaId, uploadId, selectedId].map(mediaObjectId => ({ mediaObjectId, kind: 'image', role: 'reference' }))
    expect(draft).toEqual({ model: modelKey, params: { prompt: 'sunrise' }, media })
    expect(prepareConfig).toHaveBeenCalledExactlyOnceWith({ params: { prompt: 'sunrise', count: 1 }, media })
    expect(service.estimate(service.validate(draft)).amount).toBe(1)
  })

  it('distinguishes an unavailable canvas, a missing node and an unsupported node', () => {
    const text = node({ nodeType: 'text', title: 'Text', text: 'test' })
    const { service } = setup([text])
    expect(() => new HuaGenerationService().fromCanvasNode(canvasId, text.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_CANVAS_UNAVAILABLE' }))
    expect(() => service.fromCanvasNode(canvasId, newNodeId())).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_NODE_NOT_FOUND' }))
    expect(() => service.fromCanvasNode(canvasId, text.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
  })

  it('rejects incomplete nodes and propagates model and parameter errors', () => {
    const missing = node({ ...image, model: undefined })
    const blank = node({ ...image, prompt: ' ' })
    const unknown = node({ ...image, model: ModelKeySchema.parse('image/test/unknown') })
    const target = node({ ...image })
    const { service } = setup([missing, blank, unknown, target], { paramsSchema: z.strictObject({ count: z.number() }) })
    for (const item of [missing, blank, target]) {
      expect(() => service.fromCanvasNode(canvasId, item.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    }
    expect(() => service.fromCanvasNode(canvasId, unknown.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_MODEL_NOT_FOUND' }))
    const video = setup([target], { kind: 'video' })
    expect(() => video.service.fromCanvasNode(canvasId, target.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
  })

  it('rejects missing required outputs, video references and unsupported image inputs', () => {
    const source = node({ ...image })
    const target = node({ ...image, mediaSlots: { inputImages: [slot(0, { type: 'node_output', nodeId: source.id })] } })
    const { service } = setup([source, target], { capabilities: { outputKind: 'image' } })
    expect(() => service.fromCanvasNode(canvasId, target.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    for (const kind of ['video', 'image'] as const) {
      source.data = { nodeType: 'local_upload', title: 'Upload', media: { kind, mediaObjectId: mediaId, mimeType: kind + '/test' } }
      expect(() => service.fromCanvasNode(canvasId, target.id)).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
    }
  })
})

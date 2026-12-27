import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ConnectionIdSchema, MediaObjectIdSchema, ModelKeySchema } from '@hua/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ProviderCallerError,
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_ARK_OFFICIAL_BASE_URL,
  VOLCENGINE_SEEDREAM_5_5_KEY,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_KEY,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  createVolcengineArkSeedream55Caller,
  createVolcengineArkSeedreamCallers,
  createVolcengineArkSeedreamProCaller,
  parseRetryAfterMs,
  resolveArkEndpoint,
  type HttpTransport,
  type ProviderCallContext,
  type ProviderTask,
  type ProviderTaskMedia,
} from '../src/index.ts'
import {
  TINY_PNG_BASE64,
  replaySeedreamResponse,
  seedreamRecordings,
  type SeedreamFixtureResponseName,
} from './fixtures/volcengine-ark-seedream.ts'

const CONNECTION_ID = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101')
const MEDIA_ID_1 = MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b201')
const MEDIA_ID_2 = MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b202')

interface ProTaskOverrides {
  readonly prompt?: string
  readonly size?: string
  readonly layerDecomposition?: boolean
  readonly background?: 'opaque' | 'transparent'
  readonly optimizePromptMode?: 'standard' | 'fast'
  readonly outputFormat?: 'png' | 'jpeg'
  readonly watermark?: boolean
  readonly inputImages?: readonly {
    readonly mediaObjectId: string
    readonly kind?: 'image' | 'video' | 'audio'
    readonly role?: 'reference' | 'first_frame' | 'last_frame' | 'input'
    readonly metadata?: { readonly mimeType?: string; readonly hasAlpha?: boolean }
  }[]
}

function makeProTask(overrides: ProTaskOverrides = {}): ProviderTask {
  const inputImages = (overrides.inputImages ?? []).map(item => ({
    mediaObjectId: item.mediaObjectId,
    kind: item.kind ?? 'image',
    ...(item.role === undefined ? {} : { role: item.role }),
    ...(item.metadata === undefined ? {} : { metadata: item.metadata }),
  }))
  const params = {
    prompt: overrides.prompt ?? seedreamRecordings.requests.proTextToImage.prompt,
    count: 1 as const,
    layerDecomposition: overrides.layerDecomposition ?? false,
    background: overrides.background ?? 'opaque',
    optimizePromptMode: overrides.optimizePromptMode ?? 'standard',
    ...(overrides.outputFormat === undefined ? {} : { outputFormat: overrides.outputFormat }),
    size: overrides.size ?? (overrides.layerDecomposition ? 'auto' : '2K'),
    watermark: overrides.watermark ?? false,
  }
  const media: ProviderTaskMedia[] = inputImages.map(item => ({
    mediaObjectId: item.mediaObjectId,
    kind: item.kind,
    ...(item.role === undefined ? {} : { role: item.role }),
  }))
  return {
    model: VOLCENGINE_SEEDREAM_5_PRO_KEY,
    config: {
      model: VOLCENGINE_SEEDREAM_5_PRO_KEY,
      params,
      media: { inputImages },
    },
    media,
    mode: 'sync',
    pricingInput: { pricingKey: `size:${params.size}`, billingMetric: 'image', usageAmount: 1 },
  }
}

interface Seedream55TaskOverrides {
  readonly prompt?: string
  readonly size?: string
  readonly layerDecomposition?: boolean
  readonly maxImages?: number
  readonly textRecognition?: boolean
  readonly background?: 'auto' | 'transparent' | 'opaque'
  readonly outputFormat?: 'png' | 'jpeg'
  readonly watermark?: boolean
  readonly inputImages?: readonly {
    readonly mediaObjectId: string
    readonly kind?: 'image' | 'video' | 'audio'
    readonly role?: 'reference' | 'first_frame' | 'last_frame' | 'input'
  }[]
}

function make55Task(overrides: Seedream55TaskOverrides = {}): ProviderTask {
  const inputImages = (overrides.inputImages ?? []).map(item => ({
    mediaObjectId: item.mediaObjectId,
    kind: item.kind ?? 'image',
    ...(item.role === undefined ? {} : { role: item.role }),
  }))
  const params = {
    prompt: overrides.prompt ?? seedreamRecordings.requests.seedream55TextToImage.prompt,
    count: 1 as const,
    layerDecomposition: overrides.layerDecomposition ?? false,
    maxImages: overrides.maxImages ?? 30,
    textRecognition: overrides.textRecognition ?? false,
    background: overrides.background ?? 'auto',
    optimizePromptMode: 'standard' as const,
    outputFormat: overrides.outputFormat ?? 'png',
    size: overrides.size ?? (overrides.layerDecomposition ? 'auto' : '2K'),
    watermark: overrides.watermark ?? false,
  }
  const media: ProviderTaskMedia[] = inputImages.map(item => ({
    mediaObjectId: item.mediaObjectId,
    kind: item.kind,
    ...(item.role === undefined ? {} : { role: item.role }),
  }))
  return {
    model: VOLCENGINE_SEEDREAM_5_5_KEY,
    config: {
      model: VOLCENGINE_SEEDREAM_5_5_KEY,
      params,
      media: { inputImages },
    },
    media,
    mode: 'sync',
    pricingInput: { pricingKey: `size:${params.size}`, billingMetric: 'image', usageAmount: 1 },
  }
}

function createMockTransport() {
  const request = vi.fn<HttpTransport['request']>()
  return { transport: { request } satisfies HttpTransport, request }
}

function parseSentBody(init: RequestInit | undefined): Record<string, unknown> {
  expect.assert(typeof init?.body === 'string')
  return JSON.parse(init.body) as Record<string, unknown>
}

function makeContext(
  transport: HttpTransport,
  overrides: Partial<ProviderCallContext> = {},
): ProviderCallContext {
  return {
    connectionId: CONNECTION_ID,
    source: 'byok',
    transport,
    baseUrl: seedreamRecordings.baseUrl,
    ...overrides,
  }
}

beforeEach(() => {
  // Guard that callers never bypass the injected HttpTransport by touching global fetch.
  vi.stubGlobal('fetch', vi.fn(() => {
    throw new Error('Unexpected global fetch call in offline replay test')
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Volcengine Ark Seedream fixture replay (offline)', () => {
  it('replays Seedream 5.0 Pro text-to-image and maps URL output and usage', async () => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(replaySeedreamResponse('proTextToImageSuccess'))
    const caller = createVolcengineArkSeedreamProCaller()
    const resolveMedia = vi.fn<NonNullable<ProviderCallContext['resolveMedia']>>()

    const result = await caller.start(
      makeProTask(),
      makeContext(transport, { headers: { 'x-trace': 'trace-1' }, resolveMedia }),
    )

    expect(caller.format).toBe(VOLCENGINE_ARK_FORMAT)
    expect(caller.key).toBe(VOLCENGINE_SEEDREAM_5_PRO_KEY)
    expect(resolveMedia).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledOnce()

    const [sentUrl, sentInit] = request.mock.calls[0] ?? []
    expect(sentUrl).toBeInstanceOf(URL)
    expect((sentUrl as URL).href).toBe('https://ark.example.test/api/v3/images/generations')
    expect(sentInit?.method).toBe('POST')
    expect(sentInit?.redirect).toBe('error')
    const headers = new Headers(sentInit?.headers)
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.get('x-trace')).toBe('trace-1')
    expect(parseSentBody(sentInit)).toEqual(seedreamRecordings.requests.proTextToImage)

    expect(result).toEqual({
      status: 'succeeded',
      outputs: [{
        url: 'https://cdn.example.test/outputs/pro-t2i.jpeg?X-Signature=fixture-redacted',
        mimeType: 'image/jpeg',
      }],
      usage: {
        images: 1,
        generated_images: 1,
        output_tokens: 16384,
        total_tokens: 16384,
      },
    })
  })

  it('replays Seedream 5.0 Pro single-image image-to-image with scalar image field', async () => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(replaySeedreamResponse('proImageToImageUrlSuccess'))
    const resolveMedia = vi.fn(async (media: ProviderTaskMedia) => {
      expect(media.mediaObjectId).toBe(MEDIA_ID_1)
      return 'https://media.example.test/inputs/cat-01.png'
    })
    const caller = createVolcengineArkSeedreamProCaller()

    const result = await caller.start(
      makeProTask({
        prompt: seedreamRecordings.requests.proSingleImageToImage.prompt,
        size: '2048x2048',
        optimizePromptMode: 'fast',
        outputFormat: 'png',
        inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'reference' }],
      }),
      makeContext(transport, { resolveMedia }),
    )

    expect(resolveMedia).toHaveBeenCalledOnce()
    const sentBody = parseSentBody(request.mock.calls[0]?.[1])
    expect(sentBody).toEqual(seedreamRecordings.requests.proSingleImageToImage)
    expect(result).toEqual({
      status: 'succeeded',
      outputs: [{
        url: 'https://cdn.example.test/outputs/pro-i2i.png?X-Signature=fixture-redacted',
        mimeType: 'image/png',
      }],
      usage: {
        images: 1,
        generated_images: 1,
        prompt_tokens: 120,
        output_tokens: 16384,
        total_tokens: 16504,
      },
    })
  })

  it('replays Seedream 5.0 Pro multi-image image-to-image and decodes b64_json output', async () => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(replaySeedreamResponse('proImageToImageBase64Success'))
    const mediaMap = new Map<string, string>([
      [MEDIA_ID_1, 'https://media.example.test/inputs/cat-01.png'],
      [MEDIA_ID_2, `data:image/png;base64,${TINY_PNG_BASE64}`],
    ])
    const caller = createVolcengineArkSeedreamProCaller({
      resolveMedia: media => mediaMap.get(media.mediaObjectId) ?? '',
    })

    const result = await caller.start(
      makeProTask({
        prompt: seedreamRecordings.requests.proMultiImageToImage.prompt,
        size: '1.5K',
        watermark: true,
        inputImages: [
          { mediaObjectId: MEDIA_ID_1, role: 'reference' },
          { mediaObjectId: MEDIA_ID_2, role: 'reference' },
        ],
      }),
      makeContext(transport),
    )

    const sentBody = parseSentBody(request.mock.calls[0]?.[1])
    expect(sentBody).toEqual(seedreamRecordings.requests.proMultiImageToImage)
    expect(result.status).toBe('succeeded')
    expect(result.outputs).toEqual([{
      url: `data:image/png;base64,${TINY_PNG_BASE64}`,
      mimeType: 'image/png',
    }])
    expect(result.usage).toEqual({ images: 1, generated_images: 1, total_tokens: 10240 })
  })

  it('replays Seedream 5.0 Pro transparent editing and layer decomposition with z_index sorting', async () => {
    const { transport, request } = createMockTransport()
    request
      .mockResolvedValueOnce(replaySeedreamResponse('proImageToImageUrlSuccess'))
      .mockResolvedValueOnce(replaySeedreamResponse('proLayerDecompositionSuccess'))
    const caller = createVolcengineArkSeedreamProCaller()

    const transparent = await caller.start(
      makeProTask({
        prompt: seedreamRecordings.requests.proTransparentEdit.prompt,
        background: 'transparent',
        inputImages: [{ mediaObjectId: MEDIA_ID_1, metadata: { mimeType: 'image/png', hasAlpha: true } }],
      }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/cat-alpha.png' }),
    )
    expect(parseSentBody(request.mock.calls[0]?.[1])).toEqual(seedreamRecordings.requests.proTransparentEdit)
    expect(transparent.outputs?.[0]?.mimeType).toBe('image/png')

    const layers = await caller.start(
      makeProTask({
        prompt: '   ',
        layerDecomposition: true,
        size: 'auto',
        inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'input' }],
      }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/poster.png' }),
    )
    expect(parseSentBody(request.mock.calls[1]?.[1])).toEqual(seedreamRecordings.requests.proLayerDecomposition)
    expect(layers.outputs).toEqual([
      { url: 'https://cdn.example.test/outputs/layer-0.jpeg', mimeType: 'image/jpeg' },
      { url: 'https://cdn.example.test/outputs/layer-1.png', mimeType: 'image/png' },
      { url: 'https://cdn.example.test/outputs/layer-2.png', mimeType: 'image/png' },
    ])
    expect(layers.usage).toEqual({ images: 3, generated_images: 3, total_tokens: 49152 })
  })

  it('replays Seedream 5.5 text-to-image, image-to-image, and layer decomposition', async () => {
    const { transport, request } = createMockTransport()
    request
      .mockResolvedValueOnce(replaySeedreamResponse('seedream55TextToImageSuccess'))
      .mockResolvedValueOnce(replaySeedreamResponse('seedream55ImageToImageSuccess'))
      .mockResolvedValueOnce(replaySeedreamResponse('seedream55LayerDecompositionSuccess'))
    const caller = createVolcengineArkSeedream55Caller()

    const t2i = await caller.start(make55Task(), makeContext(transport))
    expect(parseSentBody(request.mock.calls[0]?.[1])).toEqual(seedreamRecordings.requests.seedream55TextToImage)
    expect(t2i.outputs).toEqual([{ url: 'https://cdn.example.test/outputs/s55-t2i.png', mimeType: 'image/png' }])

    const i2i = await caller.start(
      make55Task({
        prompt: seedreamRecordings.requests.seedream55ImageToImage.prompt,
        size: '2048x1152',
        background: 'opaque',
        outputFormat: 'jpeg',
        inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'reference' }],
      }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/hero-01.png' }),
    )
    expect(parseSentBody(request.mock.calls[1]?.[1])).toEqual(seedreamRecordings.requests.seedream55ImageToImage)
    expect(i2i.outputs).toEqual([{ url: 'https://cdn.example.test/outputs/s55-i2i.jpeg', mimeType: 'image/jpeg' }])

    const layers = await caller.start(
      make55Task({
        prompt: '',
        layerDecomposition: true,
        maxImages: 12,
        textRecognition: true,
        outputFormat: 'jpeg',
        size: 'auto',
        inputImages: [{ mediaObjectId: MEDIA_ID_1 }],
      }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/poster-55.png' }),
    )
    expect(parseSentBody(request.mock.calls[2]?.[1])).toEqual(seedreamRecordings.requests.seedream55LayerDecomposition)
    expect(layers.outputs).toEqual([
      { url: 'https://cdn.example.test/outputs/s55-layer-0', mimeType: 'image/jpeg' },
      { url: 'https://cdn.example.test/outputs/s55-layer-1', mimeType: 'image/png' },
    ])
  })

  it('supports custom upstream endpoint IDs and exports both callers from the bundle factory', async () => {
    const callers = createVolcengineArkSeedreamCallers({ baseUrl: VOLCENGINE_ARK_OFFICIAL_BASE_URL })
    expect(callers.map(caller => caller.key)).toEqual([VOLCENGINE_SEEDREAM_5_PRO_KEY, VOLCENGINE_SEEDREAM_5_5_KEY])
    expect(callers.every(caller => caller.format === VOLCENGINE_ARK_FORMAT)).toBe(true)

    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(replaySeedreamResponse('proTextToImageSuccess'))
    const customCaller = createVolcengineArkSeedreamProCaller({
      baseUrl: VOLCENGINE_ARK_OFFICIAL_BASE_URL,
      upstreamModel: 'ep-20261216-seedream-pro',
    })
    await customCaller.start(makeProTask(), {
      connectionId: CONNECTION_ID,
      source: 'byok',
      transport,
    })
    expect((request.mock.calls[0]?.[0] as URL).href).toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations')
    expect(parseSentBody(request.mock.calls[0]?.[1]).model).toBe('ep-20261216-seedream-pro')

    expect(() => createVolcengineArkSeedreamProCaller({ upstreamModel: '   ' })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }),
    )
  })
})

describe('Volcengine Ark error normalization to HUA_GEN_*', () => {
  it.each<{
    readonly fixture: SeedreamFixtureResponseName
    readonly code: ProviderCallerError['code']
    readonly statusCode: number
    readonly providerCode?: string
    readonly requestId?: string
    readonly retryAfterMs?: number
  }>([
    {
      fixture: 'invalidParameter400',
      code: 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 400,
      providerCode: 'InvalidParameter',
      requestId: '20261216190000err400',
    },
    {
      fixture: 'unauthorized401',
      code: 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 401,
      providerCode: 'AuthenticationError',
      requestId: 'req-ark-401',
    },
    {
      fixture: 'plainTextAuth401',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 401,
    },
    {
      fixture: 'forbidden403',
      code: 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 403,
      providerCode: 'AccessDenied',
    },
    {
      fixture: 'unprocessable422',
      code: 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 422,
      providerCode: 'InvalidImage',
    },
    {
      fixture: 'timeout408',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 408,
      providerCode: 'RequestTimeout',
    },
    {
      fixture: 'rateLimited429',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 429,
      providerCode: 'RateLimitExceeded',
      requestId: '20261216190000err429',
      retryAfterMs: 5_000,
    },
    {
      fixture: 'serverError500',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 500,
      providerCode: 'InternalServiceError',
      requestId: '20261216190000err500',
    },
    {
      fixture: 'badGateway502Html',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 502,
    },
    {
      fixture: 'serviceUnavailable503',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 503,
      providerCode: 'ServiceUnavailable',
      retryAfterMs: 12_000,
    },
    {
      fixture: 'okNestedPermanentError',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
      providerCode: '50411',
    },
    {
      fixture: 'okNestedTransientError',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
      providerCode: 'ServiceBusy',
    },
    {
      fixture: 'perImageRefusal',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
    },
    {
      fixture: 'emptyData',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
    },
    {
      fixture: 'malformedJson',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
    },
    {
      fixture: 'unsafeHttpOutputUrl',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
    },
    {
      fixture: 'malformedBase64Output',
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
    },
  ])('normalizes $fixture to $code without leaking upstream body or secrets', async expected => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(replaySeedreamResponse(expected.fixture))
    const caller = createVolcengineArkSeedreamProCaller()

    const pending = caller.start(makeProTask(), makeContext(transport))
    await expect(pending).rejects.toBeInstanceOf(ProviderCallerError)
    await expect(pending).rejects.toMatchObject({
      code: expected.code,
      statusCode: expected.statusCode,
      ...(expected.providerCode === undefined ? {} : { providerCode: expected.providerCode }),
      ...(expected.requestId === undefined ? {} : { requestId: expected.requestId }),
      ...(expected.retryAfterMs === undefined ? {} : { retryAfterMs: expected.retryAfterMs }),
    })
    await expect(pending).rejects.not.toThrow(/画一只猫|fixture-only/)
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([
    { status: 202, error: { code: 'InvalidParameter' } },
    { status: 400, error: { code: 'InvalidParameter', id: 'task-123' } },
    { status: 500, error: { code: 'InvalidParameter' } },
  ])('keeps ambiguous HTTP $status parameter errors unconfirmed', async ({ status, error }) => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(Response.json({ error }, { status }))
    const caller = createVolcengineArkSeedreamProCaller()
    await expect(caller.start(makeProTask(), makeContext(transport))).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: status,
    })
  })

  it('does not confirm rate limiting from a truncated HTTP 429 body', async () => {
    const { transport, request } = createMockTransport()
    const body = JSON.stringify({ error: { code: 'RateLimitExceeded' } }).padEnd(64 * 1024 + 1)
    request.mockResolvedValueOnce(new Response(body, { status: 429 }))
    const pending = createVolcengineArkSeedreamProCaller().start(makeProTask(), makeContext(transport))
    await expect(pending).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(pending).rejects.not.toHaveProperty('statusCode', 429)
  })

  it('leaves the submission unconfirmed when the success body exceeds the response limit', async () => {
    const { transport, request } = createMockTransport()
    request.mockResolvedValueOnce(new Response(new Uint8Array(16 * 1024 * 1024 + 1)))
    const caller = createVolcengineArkSeedreamProCaller()
    await expect(caller.start(makeProTask(), makeContext(transport))).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 200,
    })
  })

  it('rejects undecodable base64 image payloads with invalid length or padding', async () => {
    const { transport, request } = createMockTransport()
    const pro = createVolcengineArkSeedreamProCaller()
    const v55 = createVolcengineArkSeedream55Caller()

    for (const badBase64 of ['A', 'AB', 'ABC', 'A===', '====', 'AA=A', 'AAAA=AAA']) {
      request.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ b64_json: badBase64 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      await expect(pro.start(makeProTask(), makeContext(transport))).rejects.toMatchObject({
        code: 'HUA_GEN_PROVIDER_RETRYABLE',
        statusCode: 200,
      })

      request.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ b64_json: badBase64 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      await expect(v55.start(make55Task(), makeContext(transport))).rejects.toMatchObject({
        code: 'HUA_GEN_PROVIDER_RETRYABLE',
        statusCode: 200,
      })
    }

    request.mockResolvedValueOnce(new Response(JSON.stringify({
      data: [{ b64_json: `${TINY_PNG_BASE64.slice(0, 20)}\n  ${TINY_PNG_BASE64.slice(20)}` }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    const wrapped = await pro.start(makeProTask(), makeContext(transport))
    expect(wrapped.outputs).toEqual([{
      url: `data:image/png;base64,${TINY_PNG_BASE64}`,
      mimeType: 'image/png',
    }])
  })

  it('accepts large valid base64 input data URLs and b64_json outputs without regex stack overflow', async () => {
    const largeBase64 = Buffer.alloc(7_090_841, 0x42).toString('base64')
    const largeDataUrl = `data:image/png;base64,${largeBase64}`
    const responseBody = JSON.stringify({
      data: [{ b64_json: largeBase64, output_format: 'png' }],
      usage: { generated_images: 1, total_tokens: 16384 },
    })

    const { transport, request } = createMockTransport()
    const pro = createVolcengineArkSeedreamProCaller()
    const v55 = createVolcengineArkSeedream55Caller()

    request.mockResolvedValueOnce(new Response(responseBody, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    const proResult = await pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'reference' }] }),
      makeContext(transport, { resolveMedia: () => largeDataUrl }),
    )
    expect(parseSentBody(request.mock.calls[0]?.[1]).image).toBe(largeDataUrl)
    expect(proResult.status).toBe('succeeded')
    expect(proResult.outputs).toEqual([{ url: largeDataUrl, mimeType: 'image/png' }])
    expect(proResult.usage).toEqual({ images: 1, generated_images: 1, total_tokens: 16384 })

    request.mockResolvedValueOnce(new Response(responseBody, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    const v55Result = await v55.start(
      make55Task({ inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'reference' }] }),
      makeContext(transport, { resolveMedia: () => largeDataUrl }),
    )
    expect(parseSentBody(request.mock.calls[1]?.[1]).image).toBe(largeDataUrl)
    expect(v55Result.status).toBe('succeeded')
    expect(v55Result.outputs).toEqual([{ url: largeDataUrl, mimeType: 'image/png' }])
    expect(v55Result.usage).toEqual({ images: 1, generated_images: 1, total_tokens: 16384 })

    expect(request).toHaveBeenCalledTimes(2)
  })

  it('rejects broken layer decomposition output on Seedream 5.0 Pro and 5.5', async () => {
    const { transport, request } = createMockTransport()
    request
      .mockResolvedValueOnce(replaySeedreamResponse('brokenLayerMissingBoundingBox'))
      .mockResolvedValueOnce(replaySeedreamResponse('brokenLayerMissingBoundingBox'))
    const pro = createVolcengineArkSeedreamProCaller()
    const v55 = createVolcengineArkSeedream55Caller()

    await expect(pro.start(
      makeProTask({ prompt: '', layerDecomposition: true, size: 'auto', inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/poster.png' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })

    await expect(v55.start(
      make55Task({ prompt: '', layerDecomposition: true, size: 'auto', inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/poster.png' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
  })

  it('redacts transport errors and preserves connection-missing HarnessErrors', async () => {
    const { transport, request } = createMockTransport()
    request
      .mockRejectedValueOnce(new Error('socket hang up with Bearer fixture-only'))
      .mockRejectedValueOnce(new HarnessError('Bound connection missing', 'HUA_GEN_CONNECTION_MISSING'))
    const caller = createVolcengineArkSeedreamProCaller()

    const networkError = caller.start(makeProTask(), makeContext(transport))
    await expect(networkError).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(networkError).rejects.not.toThrow(/fixture-only|Bearer/)
    await expect(networkError).rejects.not.toHaveProperty('cause')

    await expect(caller.start(makeProTask(), makeContext(transport))).rejects.toMatchObject({
      code: 'HUA_GEN_CONNECTION_MISSING',
    })
  })

  it('parses Retry-After HTTP-date headers cleanly', () => {
    const now = Date.UTC(2026, 11, 16, 19, 0, 0)
    const retryDate = new Date(now + 15_000).toUTCString()
    expect(parseRetryAfterMs(new Headers({ 'retry-after': retryDate }), now)).toBe(15_000)
    expect(parseRetryAfterMs(new Headers({ 'retry-after': 'not-a-date' }), now)).toBeUndefined()
  })
})

describe('Volcengine Ark cancellation and timeout handling', () => {
  it('aborts before media resolution or transport when signal is already cancelled', async () => {
    const { transport, request } = createMockTransport()
    const resolveMedia = vi.fn<NonNullable<ProviderCallContext['resolveMedia']>>()
    const caller = createVolcengineArkSeedreamProCaller()

    await expect(caller.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { signal: AbortSignal.abort(), resolveMedia }),
    )).rejects.toMatchObject({ name: 'AbortError' })

    expect(resolveMedia).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it('aborts during input media resolution before invoking transport', async () => {
    const { transport, request } = createMockTransport()
    const controller = new AbortController()
    const caller = createVolcengineArkSeedreamProCaller()

    await expect(caller.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, {
        signal: controller.signal,
        resolveMedia: async (_media, signal) => {
          controller.abort()
          signal?.throwIfAborted()
          return 'https://media.example.test/inputs/cat-01.png'
        },
      }),
    )).rejects.toMatchObject({ name: 'AbortError' })

    expect(request).not.toHaveBeenCalled()
  })

  it.each(['AbortError', 'TimeoutError'] as const)(
    'handles mid-request %s cleanly through injected transport',
    async reasonName => {
      const { transport, request } = createMockTransport()
      const controller = new AbortController()
      request.mockImplementationOnce(async (_url, init) => {
        controller.abort(new DOMException('fixture-only', reasonName))
        init?.signal?.throwIfAborted()
        return replaySeedreamResponse('proTextToImageSuccess')
      })
      const caller = createVolcengineArkSeedreamProCaller()

      const pending = caller.start(makeProTask(), makeContext(transport, { signal: controller.signal }))
      if (reasonName === 'TimeoutError') {
        await expect(pending).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
      } else {
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      }
      await expect(pending).rejects.not.toThrow(/fixture-only/)
    },
  )

  it('propagates cancellation while streaming a response body', async () => {
    const { transport, request } = createMockTransport()
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('{"data":['))
      },
      pull() {
        controller.abort()
        return Promise.reject(new DOMException('cancelled', 'AbortError'))
      },
    })
    request.mockResolvedValueOnce(new Response(stream, { status: 200 }))
    const caller = createVolcengineArkSeedreamProCaller()

    await expect(
      caller.start(makeProTask(), makeContext(transport, { signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('Volcengine Ark endpoint and input validation', () => {
  it('resolves official, bare-host, and custom relay prefixes and rejects unsafe URLs', () => {
    expect(resolveArkEndpoint('https://ark.cn-beijing.volces.com/api/v3', '/images/generations').href)
      .toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations')
    expect(resolveArkEndpoint('https://ark.cn-beijing.volces.com/api/v3/', '/images/generations').href)
      .toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations')
    expect(resolveArkEndpoint('https://ark.example.test', '/images/generations').href)
      .toBe('https://ark.example.test/api/v3/images/generations')
    expect(resolveArkEndpoint('https://relay.example.test/volcengine/v3', '/images/generations').href)
      .toBe('https://relay.example.test/volcengine/v3/images/generations')

    for (const invalid of [
      undefined,
      '',
      'not-a-url',
      'http://ark.example.test/api/v3',
      'https://user:pass@ark.example.test/api/v3',
      'https://ark.example.test/api/v3?key=secret',
      'https://ark.example.test/api/v3#frag',
    ]) {
      expect(() => resolveArkEndpoint(invalid, '/images/generations')).toThrow(
        expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }),
      )
    }
  })

  it('rejects unsupported tasks, invalid configs, and unsafe resolved media before sending HTTP', async () => {
    const { transport, request } = createMockTransport()
    const pro = createVolcengineArkSeedreamProCaller()
    const v55 = createVolcengineArkSeedream55Caller()

    await expect(pro.start(
      { ...makeProTask(), mode: 'async' },
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })

    await expect(pro.start(
      { ...makeProTask(), model: ModelKeySchema.parse(`image/volcengine/${VOLCENGINE_SEEDREAM_5_5_MODEL}`) },
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })

    await expect(pro.start(
      makeProTask({ prompt: '   ' }),
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({ background: 'transparent', outputFormat: 'jpeg', inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({
        background: 'transparent',
        inputImages: [{ mediaObjectId: MEDIA_ID_1, metadata: { mimeType: 'image/jpeg', hasAlpha: false } }],
      }),
      makeContext(transport, { resolveMedia: () => 'https://media.example.test/inputs/cat.jpg' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1, role: 'first_frame' }] }),
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })

    await expect(pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { resolveMedia: () => 'http://insecure.example.test/cat.png' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { resolveMedia: () => 'file:///tmp/cat.png' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(pro.start(
      makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] }),
      makeContext(transport, { resolveMedia: () => 'data:image/png;base64,A' }),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(v55.start(
      { ...make55Task(), model: ModelKeySchema.parse(`image/volcengine/${VOLCENGINE_SEEDREAM_5_PRO_MODEL}`) },
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })

    await expect(v55.start(
      make55Task({ textRecognition: true, layerDecomposition: false }),
      makeContext(transport),
    )).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    expect(request).not.toHaveBeenCalled()
  })

  it('validates a task like start does, without media or a request', async () => {
    const { transport, request } = createMockTransport()
    const invalid: [ReturnType<typeof createVolcengineArkSeedreamProCaller>, ProviderTask][] = [
      [createVolcengineArkSeedreamProCaller(), makeProTask({ prompt: ' ' })],
      [createVolcengineArkSeedreamProCaller(), { ...makeProTask(), mode: 'async' }],
      [createVolcengineArkSeedream55Caller(), make55Task({ textRecognition: true, layerDecomposition: false })],
    ]
    for (const [caller, task] of invalid) {
      const failure = await caller.start(task, makeContext(transport)).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ProviderCallerError)
      expect(() => caller.validate?.(task)).toThrow(failure)
    }
    const withInput = makeProTask({ inputImages: [{ mediaObjectId: MEDIA_ID_1 }] })
    expect(() => createVolcengineArkSeedreamProCaller().validate?.(withInput)).not.toThrow()
    expect(() => createVolcengineArkSeedream55Caller().validate?.(make55Task())).not.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  it('keeps every source file in @hua/provider-callers free of Node and Bun runtime APIs', () => {
    const srcRoot = fileURLToPath(new URL('../src', import.meta.url))
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name)
        if (entry.isDirectory()) walk(fullPath)
        else if (entry.name.endsWith('.ts')) files.push(fullPath)
      }
    }
    walk(srcRoot)
    expect(files.length).toBeGreaterThanOrEqual(4)
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
      expect(code).not.toMatch(/['"]node:/)
      expect(code).not.toMatch(/\bBuffer\b/)
      expect(code).not.toMatch(/\bprocess\./)
      expect(code).not.toMatch(/\bBun\b/)
    }
  })
})

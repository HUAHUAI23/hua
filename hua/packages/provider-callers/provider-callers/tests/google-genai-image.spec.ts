import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GOOGLE_GENAI_FORMAT,
  GOOGLE_GENAI_IMAGE_MODELS,
  ProviderCallerError,
  createGoogleGenaiImageCallers,
  type HttpTransport,
  type ModelCaller,
  type ProviderCallContext,
  type ProviderTask,
} from '../src/index.ts'
import {
  GOOGLE_TINY_PNG_BASE64,
  googleGenaiImageRecordings,
  replayGoogleGenaiResponse,
  type GoogleGenaiResponseName,
} from './fixtures/google-genai-image.ts'

const CONNECTION_ID = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101')
const API_KEY = 'offline-fixture-api-key'

function makeTask(model: typeof GOOGLE_GENAI_IMAGE_MODELS[number], overrides: {
  readonly prompt?: string
  readonly media?: readonly { readonly url: string }[]
} = {}): ProviderTask {
  const params = {
    prompt: overrides.prompt ?? 'A red paper kite over a quiet lake',
    count: 2,
    aspectRatio: '16:9',
    imageSize: '2K',
    personGeneration: 'allow_adult',
    webSearch: false,
    imageSearch: false,
    includeThoughts: false,
  }
  return {
    model: ModelKeySchema.parse(model),
    config: {
      params,
      media: { inputImages: overrides.media ?? [] },
    },
    media: [],
    mode: 'sync',
    pricingInput: { billingMetric: 'image', pricingKey: 'size:2K', usageAmount: 2 },
  }
}

function makeContext(transport: HttpTransport, overrides: Partial<ProviderCallContext> = {}): ProviderCallContext {
  return {
    connectionId: CONNECTION_ID,
    source: 'byok',
    transport,
    baseUrl: googleGenaiImageRecordings.baseUrl,
    headers: { 'x-goog-api-key': API_KEY },
    ...overrides,
  }
}

function selectCaller(model: typeof GOOGLE_GENAI_IMAGE_MODELS[number]): ModelCaller {
  const caller = createGoogleGenaiImageCallers().find(item => item.key === model)
  expect(caller).toBeDefined()
  return caller!
}

function createTransport() {
  const request = vi.fn<HttpTransport['request']>()
  return { request, transport: { request } satisfies HttpTransport }
}

function sentBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
  return JSON.parse(init.body) as Record<string, unknown>
}

afterEach(() => vi.restoreAllMocks())

describe('Google GenAI image caller fixtures', () => {
  it('maps synchronous Imagen prediction bytes into image data URLs', async () => {
    const { request, transport } = createTransport()
    request.mockResolvedValueOnce(replayGoogleGenaiResponse('imagenSuccess'))
    const model = GOOGLE_GENAI_IMAGE_MODELS[0]

    const result = await selectCaller(model).start(makeTask(model), makeContext(transport))

    expect(request).toHaveBeenCalledOnce()
    const [url, init] = request.mock.calls[0]!
    expect((url as URL).href).toBe(`${googleGenaiImageRecordings.baseUrl}/models/imagen-4.0-generate-001:predict`)
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(API_KEY)
    expect(sentBody(init)).toEqual({
      instances: [{ prompt: 'A red paper kite over a quiet lake' }],
      parameters: { sampleCount: 2, aspectRatio: '16:9', personGeneration: 'allow_adult' },
    })
    expect(result).toEqual({
      status: 'succeeded',
      outputs: [{ url: `data:image/png;base64,${GOOGLE_TINY_PNG_BASE64}`, mimeType: 'image/png' }],
      usage: { images: 1 },
    })
    expect((url as URL).search).toBe('')
  })

  it('accepts a 12 MiB base64 image within the response limit', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[0]
    const data = 'A'.repeat(12 * 1024 * 1024)
    request.mockResolvedValueOnce(Response.json({
      predictions: [{ bytesBase64Encoded: data, mimeType: 'image/png' }],
    }))

    const result = await selectCaller(model).start(makeTask(model), makeContext(transport))
    expect(result.outputs?.[0]?.url).toBe(`data:image/png;base64,${data}`)
  })

  it('maps Gemini inline image parts and sends model image settings', async () => {
    const { request, transport } = createTransport()
    request.mockResolvedValueOnce(replayGoogleGenaiResponse('geminiSuccess'))
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]

    const result = await selectCaller(model).start(makeTask(model, {
      media: [{ url: `data:image/png;base64,${GOOGLE_TINY_PNG_BASE64}` }],
    }), makeContext(transport))

    expect((request.mock.calls[0]?.[0] as URL).href)
      .toBe(`${googleGenaiImageRecordings.baseUrl}/models/gemini-3.1-flash-image-preview:generateContent`)
    expect(sentBody(request.mock.calls[0]?.[1])).toEqual({
      contents: [{ parts: [
        { text: 'A red paper kite over a quiet lake' },
        { inlineData: { mimeType: 'image/png', data: GOOGLE_TINY_PNG_BASE64 } },
      ] }],
      generationConfig: {
        candidateCount: 2,
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
      },
    })
    expect(result.status).toBe('succeeded')
    expect(result.outputs).toEqual([{ url: `data:image/jpeg;base64,${GOOGLE_TINY_PNG_BASE64}`, mimeType: 'image/jpeg' }])
    expect(result.usage).toEqual({ images: 1 })
  })

  it('normalizes safety-filtered image responses without exposing response text', async () => {
    const { request, transport } = createTransport()
    request.mockResolvedValueOnce(replayGoogleGenaiResponse('safetyFiltered'))
    const pending = selectCaller(GOOGLE_GENAI_IMAGE_MODELS[2]).start(
      makeTask(GOOGLE_GENAI_IMAGE_MODELS[2]),
      makeContext(transport),
    )

    await expect(pending).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 200,
      providerCode: 'SAFETY',
    })
    await expect(pending).rejects.not.toThrow(/redacted|A red paper kite/)
    expect(request).toHaveBeenCalledOnce()
  })

  it.each<{
    readonly recording: GoogleGenaiResponseName
    readonly code: 'HUA_GEN_PROVIDER_FAILED' | 'HUA_GEN_PROVIDER_RETRYABLE'
    readonly statusCode: number
    readonly providerCode: string
    readonly retryAfterMs?: number
  }>([
    { recording: 'unauthorized', code: 'HUA_GEN_PROVIDER_FAILED', statusCode: 403, providerCode: 'PERMISSION_DENIED' },
    { recording: 'rateLimited', code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 429, providerCode: 'RESOURCE_EXHAUSTED', retryAfterMs: 3_000 },
    { recording: 'serverError', code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 503, providerCode: 'UNAVAILABLE' },
  ])('normalizes $recording to $code without leaking the provider response', async testCase => {
    const { request, transport } = createTransport()
    request.mockResolvedValueOnce(replayGoogleGenaiResponse(testCase.recording))
    const pending = selectCaller(GOOGLE_GENAI_IMAGE_MODELS[1]).start(
      makeTask(GOOGLE_GENAI_IMAGE_MODELS[1]),
      makeContext(transport),
    )

    await expect(pending).rejects.toBeInstanceOf(ProviderCallerError)
    await expect(pending).rejects.toMatchObject({
      code: testCase.code,
      statusCode: testCase.statusCode,
      providerCode: testCase.providerCode,
      ...(testCase.retryAfterMs === undefined ? {} : { retryAfterMs: testCase.retryAfterMs }),
    })
    await expect(pending).rejects.not.toThrow(/offline-fixture-api-key|redacted .* detail/)
    expect(request).toHaveBeenCalledOnce()
  })

  it('normalizes transport timeouts and propagates caller cancellation', async () => {
    const { request, transport } = createTransport()
    request.mockRejectedValueOnce(new DOMException('private timeout diagnostic', 'TimeoutError'))
    request.mockRejectedValueOnce(new DOMException('private cancellation diagnostic', 'AbortError'))
    const caller = selectCaller(GOOGLE_GENAI_IMAGE_MODELS[1])
    const task = makeTask(GOOGLE_GENAI_IMAGE_MODELS[1])

    const timeout = caller.start(task, makeContext(transport))
    await expect(timeout).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(timeout).rejects.not.toThrow(/private timeout diagnostic/)
    await expect(caller.start(task, makeContext(transport, { signal: AbortSignal.abort() })))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(request).toHaveBeenCalledOnce()
  })

  it('rejects an invalid Gemini data URL and unsupported task before HTTP', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    const caller = selectCaller(model)

    await expect(caller.start(makeTask(model, { media: [{ url: 'https://media.example.test/input.png' }] }), makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    await expect(caller.start({ ...makeTask(model), mode: 'async' }, makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
    expect(request).not.toHaveBeenCalled()
  })

  it('exports the Google format and a caller for each catalog model', () => {
    expect(createGoogleGenaiImageCallers().map(caller => caller.key)).toEqual(GOOGLE_GENAI_IMAGE_MODELS)
    expect(createGoogleGenaiImageCallers().every(caller => caller.format === GOOGLE_GENAI_FORMAT)).toBe(true)
  })
})

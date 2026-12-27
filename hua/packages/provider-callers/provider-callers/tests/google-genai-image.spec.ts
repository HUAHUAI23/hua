import { HarnessError } from '@deepseek-ai/dsh-error'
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
  type ProviderMediaResolver,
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

const INPUT_IMAGE = { mediaObjectId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b102', kind: 'image', role: 'input' }

function makeTask(model: typeof GOOGLE_GENAI_IMAGE_MODELS[number], media: ProviderTask['media'] = []): ProviderTask {
  const params = {
    prompt: 'A red paper kite over a quiet lake',
    count: 2,
    aspectRatio: '16:9',
    imageSize: '2K',
    ...(model === GOOGLE_GENAI_IMAGE_MODELS[0]
      ? { personGeneration: 'allow_adult' }
      : { webSearch: false, imageSearch: false, includeThoughts: false }),
  }
  return {
    model: ModelKeySchema.parse(model),
    config: { params, media },
    media,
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
      parameters: { sampleCount: 2, aspectRatio: '16:9', imageSize: '2K', personGeneration: 'allow_adult' },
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

    const media = [INPUT_IMAGE, { mediaObjectId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b103', kind: 'image' }]
    const signal = new AbortController().signal
    const resolveMedia = vi.fn<ProviderMediaResolver>()
      .mockResolvedValueOnce(`data:image/png;base64,${GOOGLE_TINY_PNG_BASE64}`)
      .mockReturnValueOnce('data:image/jpeg;base64,/9j/')
    const result = await selectCaller(model).start(makeTask(model, media), makeContext(transport, { resolveMedia, signal }))

    expect(resolveMedia.mock.calls).toEqual(media.map(item => [item, signal]))
    expect((request.mock.calls[0]?.[0] as URL).href)
      .toBe(`${googleGenaiImageRecordings.baseUrl}/models/gemini-3.1-flash-image-preview:generateContent`)
    expect(sentBody(request.mock.calls[0]?.[1])).toEqual({
      contents: [{ parts: [
        { text: 'A red paper kite over a quiet lake' },
        { inlineData: { mimeType: 'image/png', data: GOOGLE_TINY_PNG_BASE64 } },
        { inlineData: { mimeType: 'image/jpeg', data: '/9j/' } },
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

  it('keeps a prompt block with candidates unresolved without exposing response text', async () => {
    const { request, transport } = createTransport()
    request.mockResolvedValueOnce(replayGoogleGenaiResponse('safetyFiltered'))
    const pending = selectCaller(GOOGLE_GENAI_IMAGE_MODELS[2]).start(
      makeTask(GOOGLE_GENAI_IMAGE_MODELS[2]),
      makeContext(transport),
    )

    await expect(pending).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 200,
      providerCode: 'SAFETY',
    })
    await expect(pending).rejects.not.toThrow(/redacted|A red paper kite/)
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([
    'SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT',
    'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_RECITATION',
  ])('rejects filtered Gemini image parts and preserves %s', async finishReason => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    request.mockResolvedValueOnce(Response.json({
      candidates: [{
        finishReason,
        content: { parts: [{ inlineData: { mimeType: 'image/png', data: GOOGLE_TINY_PNG_BASE64 } }] },
      }],
    }))
    await expect(selectCaller(model).start(makeTask(model), makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', providerCode: finishReason })
  })

  it.each([
    { status: 200, body: { error: { code: 400 } } },
    { status: 200, body: { error: { code: 400, status: 'UNKNOWN' } } },
    { status: 200, body: { error: { code: 400, status: 'INVALID_ARGUMENT', taskId: 'A' } } },
    { status: 200, body: { promptFeedback: { blockReason: 'SAFETY' }, name: 'operations/A' } },
    { status: 200, body: { promptFeedback: { blockReason: 'OTHER' } } },
    { status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT' }, predictions: [{}] } },
    { status: 429, body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED' }, candidates: [{}] } },
  ])('does not confirm rejection for HTTP $status with $body', async ({ status, body }) => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[0]
    request.mockResolvedValueOnce(Response.json(body, { status }))
    const pending = selectCaller(model).start(makeTask(model), makeContext(transport))
    await expect(pending).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(pending).rejects.not.toMatchObject({ statusCode: 429 })
  })

  it.each([
    { error: { code: 429 }, providerCode: '429', retryable: true },
    { error: { code: 503 }, providerCode: '503', retryable: true },
    { error: { status: 'RESOURCE_EXHAUSTED' }, providerCode: 'RESOURCE_EXHAUSTED', retryable: true },
    { error: { status: 'UNAVAILABLE' }, providerCode: 'UNAVAILABLE', retryable: true },
    { error: { status: 'DEADLINE_EXCEEDED' }, providerCode: 'DEADLINE_EXCEEDED', retryable: true },
    { error: { code: 401, status: 'UNAUTHENTICATED' }, providerCode: 'UNAUTHENTICATED', retryable: false },
  ])('classifies $providerCode in an HTTP 200 error response', async ({ error, providerCode, retryable }) => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[0]
    request.mockResolvedValueOnce(Response.json({ error }, { headers: { 'retry-after': '2' } }))
    const pending = selectCaller(model).start(makeTask(model), makeContext(transport))
    await expect(pending).rejects.toMatchObject({
      code: retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : 'HUA_GEN_PROVIDER_FAILED',
      statusCode: 200,
      providerCode,
    })
    if (retryable) await expect(pending).rejects.toHaveProperty('retryAfterMs', 2000)
    else await expect(pending).rejects.not.toHaveProperty('retryAfterMs', 2000)
  })

  it('leaves a Gemini HTTP 200 error with inline image data unresolved', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    request.mockResolvedValueOnce(Response.json({
      error: { code: 400, status: 'INVALID_ARGUMENT' },
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: GOOGLE_TINY_PNG_BASE64 } }] } }],
    }))
    await expect(selectCaller(model).start(makeTask(model), makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 200 })
    expect(request).toHaveBeenCalledOnce()
  })

  it.each(['{"predictions":', '', '{"error":{}}', '{"error":{"code":0}}', '{"predictions":[]}', '{"predictions":[{}]}'])(
    'leaves an unreadable or incomplete HTTP 200 response unresolved: %s', async body => {
      const { request, transport } = createTransport()
      const model = GOOGLE_GENAI_IMAGE_MODELS[0]
      request.mockResolvedValueOnce(new Response(body))
      await expect(selectCaller(model).start(makeTask(model), makeContext(transport)))
        .rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 200 })
      expect(request).toHaveBeenCalledOnce()
    },
  )

  it.each([
    { status: 200, limit: 16 * 1024 * 1024 },
    { status: 503, limit: 64 * 1024, retryAfterMs: 3000 },
  ])('cancels oversized HTTP $status bodies without confirming failure', async ({ status, limit, retryAfterMs }) => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[0]
    const cancel = vi.fn()
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(limit + 1)) },
      cancel,
    })
    request.mockResolvedValueOnce(new Response(body, { status, headers: { 'retry-after': '3' } }))
    await expect(selectCaller(model).start(makeTask(model), makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: status, ...(retryAfterMs && { retryAfterMs }) })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(['HUA_GEN_UNSUPPORTED', 'HUA_GEN_INVALID_CONFIG', 'HUA_GEN_CONNECTION_MISSING'])(
    'preserves transport failure %s without exposing the transport message', async code => {
      const { request, transport } = createTransport()
      const model = GOOGLE_GENAI_IMAGE_MODELS[1]
      request.mockRejectedValueOnce(new HarnessError('private route details', code))
      const pending = selectCaller(model).start(makeTask(model), makeContext(transport))
      await expect(pending).rejects.toBeInstanceOf(ProviderCallerError)
      await expect(pending).rejects.toMatchObject({ code })
      await expect(pending).rejects.not.toThrow(/private route details/)
    },
  )

  it.each<{
    readonly recording: GoogleGenaiResponseName
    readonly code: 'HUA_GEN_PROVIDER_FAILED' | 'HUA_GEN_PROVIDER_RETRYABLE'
    readonly statusCode: number
    readonly providerCode: string
    readonly retryAfterMs?: number
  }>([
    { recording: 'unauthenticated', code: 'HUA_GEN_PROVIDER_FAILED', statusCode: 401, providerCode: 'UNAUTHENTICATED' },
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
    const caller = selectCaller(GOOGLE_GENAI_IMAGE_MODELS[1])
    const task = makeTask(GOOGLE_GENAI_IMAGE_MODELS[1])

    const timeout = caller.start(task, makeContext(transport))
    await expect(timeout).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(timeout).rejects.not.toThrow(/private timeout diagnostic/)
    await expect(caller.start(task, makeContext(transport, { signal: AbortSignal.abort() })))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(request).toHaveBeenCalledOnce()
  })

  it('propagates cancellation after the HTTP request starts', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    const controller = new AbortController()
    request.mockImplementationOnce(async (_url, init) => {
      controller.abort()
      init?.signal?.throwIfAborted()
      return replayGoogleGenaiResponse('geminiSuccess')
    })
    await expect(selectCaller(model).start(makeTask(model), makeContext(transport, { signal: controller.signal })))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(request.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })

  it.each([
    { model: GOOGLE_GENAI_IMAGE_MODELS[0], media: [INPUT_IMAGE] },
    { model: GOOGLE_GENAI_IMAGE_MODELS[1], media: [{ ...INPUT_IMAGE, kind: 'video' }] },
    { model: GOOGLE_GENAI_IMAGE_MODELS[2], media: [{ ...INPUT_IMAGE, role: 'first_frame' }] },
    { model: GOOGLE_GENAI_IMAGE_MODELS[2], media: Array.from({ length: 15 }, () => INPUT_IMAGE) },
  ])('rejects unsupported media for $model before resolving inputs (#$#)', async ({ model, media }) => {
    const { request, transport } = createTransport()
    const resolveMedia = vi.fn<ProviderMediaResolver>()
    await expect(selectCaller(model).start(makeTask(model, media), makeContext(transport, { resolveMedia })))
      .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    expect(resolveMedia).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    'https://media.example.test/input.png',
    'data:text/plain;base64,YWJj',
    'data:image/png;base64,!!!!',
    'data:image/png;base64,YWJj    ',
  ])('rejects invalid Gemini input %s before HTTP', async url => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    const context = makeContext(transport, { resolveMedia: () => url })
    await expect(selectCaller(model).start(makeTask(model, [INPUT_IMAGE]), context))
      .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    expect(request).not.toHaveBeenCalled()
  })

  it('stops before HTTP when media resolution is missing, fails or is cancelled', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    const task = makeTask(model, [INPUT_IMAGE])
    const caller = selectCaller(model)
    await expect(caller.start(task, makeContext(transport))).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    const resolveMedia = vi.fn<ProviderMediaResolver>().mockRejectedValueOnce(new Error('private media path'))
    const failed = caller.start(task, makeContext(transport, { resolveMedia }))
    await expect(failed).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    await expect(failed).rejects.not.toThrow(/private media path/)
    const controller = new AbortController()
    resolveMedia.mockImplementationOnce(() => {
      controller.abort()
      return 'data:image/jpeg;base64,/9j/'
    })
    await expect(caller.start(task, makeContext(transport, { resolveMedia, signal: controller.signal })))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects an unsupported task before HTTP', async () => {
    const { request, transport } = createTransport()
    const model = GOOGLE_GENAI_IMAGE_MODELS[1]
    const caller = selectCaller(model)

    await expect(caller.start({ ...makeTask(model), mode: 'async' }, makeContext(transport)))
      .rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
    expect(request).not.toHaveBeenCalled()
  })

  it('exports the Google format and a caller for each catalog model', () => {
    expect(createGoogleGenaiImageCallers().map(caller => caller.key)).toEqual(GOOGLE_GENAI_IMAGE_MODELS)
    expect(createGoogleGenaiImageCallers().every(caller => caller.format === GOOGLE_GENAI_FORMAT)).toBe(true)
  })
})

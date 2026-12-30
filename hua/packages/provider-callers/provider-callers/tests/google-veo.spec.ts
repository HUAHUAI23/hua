import { ConnectionIdSchema, MediaObjectIdSchema, ModelKeySchema } from '@hua/contracts'
import { HuaGenerationService } from '@hua/generation'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { describe, expect, it } from 'vitest'
import { GoogleVeoCaller, type ModelCaller, type ProviderCallContext, type ProviderTask } from '../src/index.ts'
import { baseUrl, cancelled, completed, denied, filtered, frameRequest, image, model, name, pending, submitted, uri } from './fixtures/google-veo.ts'

const key = ModelKeySchema.parse(`video/google/${model}`)
const service = new HuaGenerationService()
const videoSpecs = GOOGLE_GENAI_MODEL_SPECS.filter(spec => spec.kind === 'video')
const resolveImage = () => `data:${image.inlineData.mimeType};base64,${image.inlineData.data}`
for (const spec of videoSpecs) {
  service.models.register(spec)
  const adapter = new GoogleVeoCaller(spec.key, resolveImage)
  service.registerCaller(adapter.format, spec.key, adapter)
}
const caller = new GoogleVeoCaller(key)
const frame = {
  mediaObjectId: MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b201'),
  kind: 'image', role: 'first_frame',
} as const
const validated = service.validate({
  model: key, params: { prompt: '清晨的湖面', aspectRatio: '9:16', durationSeconds: 6 }, media: [frame],
})
const task: ProviderTask = { ...validated, config: validated.parsedConfig }

function replay(...replies: unknown[]) {
  const requests: Request[] = []
  const context: ProviderCallContext = {
    source: 'byok', connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002'),
    baseUrl, submissionToken: 'local-only', resolveMedia: resolveImage,
    transport: {
      async request(input, init) {
        requests.push(new Request(input, init))
        const reply = replies.shift()
        if (reply instanceof Error) throw reply
        return reply instanceof Response ? reply : Response.json(reply)
      },
    },
  }
  return { context, bound: { ...context, providerTaskId: name }, requests }
}

describe('Veo HTTP replay', () => {
  it('submits the resolved first frame via GEN and polls the saved operation until the video is ready', async () => {
    const { context, requests } = replay(submitted, Response.json(pending, { headers: { 'Retry-After': '10' } }), completed)
    const start = await service.submit(validated, { ...context, format: caller.format })
    expect(start).toEqual({ status: 'running', providerTaskId: name })
    expect(await requests[0]!.json()).toEqual(frameRequest)
    expect(requests[0]!.headers.get('content-type')).toBe('application/json')
    const bound = { ...context, providerTaskId: start.providerTaskId! }
    await expect(caller.poll(task, bound)).resolves.toEqual({ status: 'running', providerTaskId: name, retryAfterMs: 10000 })
    await expect(caller.poll(task, bound)).resolves.toEqual({
      status: 'succeeded', providerTaskId: name, outputs: [{ url: uri, mimeType: 'video/mp4' }],
    })
    expect(requests.map(req => [req.method, req.url, req.redirect])).toEqual([
      ['POST', `${baseUrl}v1beta/models/${model}:predictLongRunning`, 'error'],
      ['GET', `${baseUrl}v1beta/${name}`, 'error'], ['GET', `${baseUrl}v1beta/${name}`, 'error'],
    ])
  })

  it.each(videoSpecs)('uses the text-only catalog defaults for $key', async spec => {
    const { context, requests } = replay({ name: 'operations/op-002' })
    const text = service.validate({ model: spec.key, params: { prompt: '海浪' } })
    await service.submit(text, { ...context, baseUrl: baseUrl + 'v1beta/', format: caller.format })
    expect(requests[0]!.url).toBe(`${baseUrl}v1beta/models/${spec.key.split('/')[2]}:predictLongRunning`)
    expect(await requests[0]!.json()).toEqual({
      instances: [{ prompt: '海浪' }],
      parameters: { aspectRatio: '16:9', durationSeconds: '8', resolution: '720p', personGeneration: 'allow_all' },
    })
  })

  it('maps end frames and asset references to their respective slots', async () => {
    const { context, requests } = replay(submitted, submitted)
    const other = { ...frame, mediaObjectId: MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b202') }
    for (const media of [[frame, { ...other, role: 'last_frame' as const }], [{ ...frame, role: 'reference' as const }]]) {
      const input = service.validate({ model: key, params: { prompt: '湖面' }, media })
      await service.submit(input, { ...context, format: caller.format })
    }
    expect(await requests[0]!.json()).toMatchObject({ instances: [{ image, lastFrame: image }] })
    expect(await requests[1]!.json()).toMatchObject({ instances: [{ referenceImages: [{ image, referenceType: 'asset' }] }] })
  })

  it('rejects non-inline media before submission', async () => {
    const { context, requests } = replay()
    await expect(caller.start(task, { ...context, resolveMedia: () => 'https://example.test/frame' }))
      .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    expect(requests).toHaveLength(0)
  })

  it('returns a terminal moderation failure without private reasons', async () => {
    await expect(caller.poll(task, replay(filtered).bound)).resolves.toEqual({
      status: 'failed', providerTaskId: name, errorCode: 'HUA_GEN_PROVIDER_FAILED', errorMessage: 'Veo output filtered',
    })
  })

  it('keeps the permission code without exposing the response message', async () => {
    const { context } = replay(Response.json(denied, { status: 403 }))
    await expect(caller.start(task, context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_FAILED', statusCode: 403, providerCode: 'PERMISSION_DENIED', message: 'Veo returned HTTP 403',
    })
  })

  it('distinguishes a relay permission error from a lost submission receipt', async () => {
    await expect(caller.start(task, replay(denied).context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_FAILED', providerCode: 'PERMISSION_DENIED', message: 'Veo rejected the request',
    })
  })

  it('forwards a confirmed submission rate limit and its retry delay', async () => {
    const { context } = replay(Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }, {
      status: 429, headers: { 'Retry-After': '3' },
    }))
    await expect(caller.start(task, context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE', statusCode: 429, retryAfterMs: 3000,
    })
  })

  it.each([
    { status: 429, body: 'busy' },
    { status: 429, body: JSON.stringify(denied) },
    { status: 400, body: '{"error":{"code":400}}' },
    { status: 200, body: JSON.stringify({ ...denied, usage: { videos: 1 } }) },
  ])('keeps ambiguous HTTP $status submissions unresolved for $body', async ({ status, body }) => {
    const { context } = replay(new Response(body, { status }))
    const pending = caller.start(task, context)
    await expect(pending).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(pending).rejects.not.toMatchObject({ statusCode: 429 })
  })

  it('propagates throttling delays to the scheduler', async () => {
    const { bound } = replay(new Response('busy', { status: 429, headers: { 'Retry-After': '3' } }))
    await expect(caller.poll(task, bound)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', retryAfterMs: 3000 })
  })

  it.each([{}, new Error('lost response'), { name: 'operations/../files' }])('leaves a lost receipt unresolved', async reply => {
    const { context, requests } = replay(reply)
    await expect(caller.start(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    expect(requests).toHaveLength(1)
    expect(caller.supportsSubmissionTokenLookup).toBe(false)
  })

  it('rejects unsafe operation paths before sending credentials', async () => {
    const { context, requests } = replay()
    for (const providerTaskId of ['', 'operations/..', 'operations/a?key=b', 'models/other/operations/op-001']) {
      await expect(caller.poll(task, { ...context, providerTaskId })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    }
    expect(requests).toHaveLength(0)
  })

  it.each([
    { ...completed, name: 'operations/another' },
    { name, done: true, response: {} },
    { name, done: true, error: {} },
    { name, done: true, error: { code: 0, status: 'OK' } },
    { name, done: false, error: { code: 3 } },
    { ...completed, error: { code: 3 } },
    { name, done: true, response: { generateVideoResponse: { ...completed.response.generateVideoResponse, raiMediaFilteredCount: 1 } } },
    ...['file:///private', uri + '&key=private', uri + '&X-Goog-Api-Key=private', uri + '&access_token=private']
      .map(url => ({ name, done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: url } }] } } })),
  ])('stops polling an invalid receipt without confirming a provider failure', async reply => {
    const poll = caller.poll(task, replay(reply).bound)
    await expect(poll).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_FAILED' })
    await expect(poll).rejects.not.toThrow(/private/)
  })

  it('returns a confirmed failure for the requested operation without leaking details', async () => {
    const poll = await caller.poll(task, replay({ name, done: true, error: { code: 3, message: 'private' } }).bound)
    expect(poll).toMatchObject({ status: 'failed', providerTaskId: name, errorCode: 'HUA_GEN_PROVIDER_FAILED' })
    expect(JSON.stringify(poll)).not.toContain('private')
  })
})

describe('Veo cancellation', () => {
  it('selects local cancellation in TSK and aborts a pending poll without issuing another request', async () => {
    const adapter: ModelCaller = caller
    expect(adapter.cancel).toBeUndefined()
    const { bound, requests } = replay(pending)
    const controller = new AbortController()
    const context = { ...bound, signal: controller.signal }
    const poll = caller.poll(task, context)
    controller.abort()
    await expect(poll).rejects.toMatchObject({ name: 'AbortError' })
    await expect(caller.poll(task, context)).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.signal.aborted).toBe(true)
  })

  it('ends polling when the provider reports cancellation', async () => {
    await expect(caller.poll(task, replay(cancelled).bound)).resolves.toEqual({
      status: 'failed', providerTaskId: name, errorCode: 'HUA_GEN_PROVIDER_FAILED', errorMessage: 'Veo operation cancelled',
    })
  })
})

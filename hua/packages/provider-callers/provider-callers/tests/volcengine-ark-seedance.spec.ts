import { describe, expect, it } from 'vitest'
import { ConnectionIdSchema, MediaObjectIdSchema } from '@hua/contracts'
import { GenerationError, HuaGenerationService } from '@hua/generation'
import { VOLCENGINE_SEEDANCE_SPECS, volcengineSeedance15ProSpec, volcengineSeedance20FastSpec, volcengineSeedance20MiniSpec, volcengineSeedance20Spec, volcengineSeedance25FlashSpec, volcengineSeedance25Spec } from '@hua/generation-volcengine-ark'
import { ProviderCallerError, VOLCENGINE_SEEDANCE_KEYS, VolcengineArkSeedanceCaller, type ProviderCallContext, type ProviderTask } from '../src/index.ts'
import { baseUrl, cancellation, cancelled, collection, frameRequest, id, item, moderationFlow, queued, rejected, running, succeeded, successFlow } from './fixtures/volcengine-ark-seedance.ts'

const model = volcengineSeedance20Spec.key
const caller = new VolcengineArkSeedanceCaller(model, { GenerationError })
const task: ProviderTask = {
  model, mode: 'async', config: { params: { prompt: '海上日出' } }, media: [], pricingInput: {},
}

function replay(...replies: unknown[]) {
  const requests: Request[] = []
  const context: ProviderCallContext = {
    source: 'byok', connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002'),
    baseUrl, providerTaskId: id, submissionToken: 'local-only',
    transport: {
      async request(input, init) {
        requests.push(new Request(input, init))
        const reply = replies.shift()
        if (reply instanceof Error) throw reply
        return reply instanceof Response ? reply : Response.json(reply)
      },
    },
  }
  return { context, requests }
}

describe('Seedance cancellation', () => {
  it('checks the queue, cancels, and verifies the same task', async () => {
    const { context, requests } = replay(...cancellation)
    await caller.cancel(task, context)
    expect(requests.map(request => [request.method, request.url])).toEqual([
      ['GET', item], ['DELETE', item], ['GET', item],
    ])
  })

  it.each(['running', 'failed', 'succeeded', 'expired'])('does not delete a %s task', async status => {
    const { context, requests } = replay({ id, status })
    await expect(caller.cancel(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
    expect(requests.map(request => request.method)).toEqual(['GET'])
  })

  it('preserves a confirmed cancellation on a later poll', async () => {
    const { context } = replay(cancelled)
    await expect(caller.poll(task, context)).resolves.toEqual({ providerTaskId: id, status: 'cancelled' })
  })

  it('accepts an already cancelled task without deleting it', async () => {
    const { context, requests } = replay(cancelled)
    await caller.cancel(task, context)
    expect(requests).toHaveLength(1)
  })

  it.each([running, new Error('connection lost')])('rejects unconfirmed cancellation', async confirmation => {
    const { context } = replay(queued, {}, confirmation)
    await expect(caller.cancel(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
  })
})

describe('Seedance HTTP replay', () => {
  it('sends reviewed frame references verbatim and rejects malformed asset IDs before POST', async () => {
    const { context, requests } = replay(...successFlow)
    const video = { ...task, media: [{ mediaObjectId: 'local', kind: 'image', role: 'first_frame' }] }
    for (const url of ['asset://', 'asset://a/b', 'asset://a?token=1']) {
      await expect(caller.start(video, { ...context, resolveMedia: () => url })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    }
    expect(requests).toHaveLength(0)
    await caller.start(video, { ...context, resolveMedia: () => 'asset://reviewed-1' })
    expect(await requests[0]?.json()).toMatchObject({
      content: [{ type: 'text' }, { type: 'image_url', image_url: { url: 'asset://reviewed-1' } }],
    })
  })

  it('submits resolved frames through GEN and follows the provider receipt to both expiring outputs', async () => {
    const { context, requests } = replay(...successFlow)
    const service = new HuaGenerationService()
    service.models.register(volcengineSeedance20Spec)
    const adapter = new VolcengineArkSeedanceCaller(model, {
      GenerationError, resolveMedia: input => `https://media.example.test/${input.role}.jpg`,
    })
    service.registerCaller(adapter.format, model, adapter)
    const validated = service.validate({
      model, params: { prompt: '海上日出', ratio: 'adaptive', returnLastFrame: true, generateAudio: false },
      media: [
        { mediaObjectId: MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a13-000000000001'), kind: 'image', role: 'first_frame' },
        { mediaObjectId: MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a13-000000000002'), kind: 'image', role: 'last_frame' },
      ],
    })
    const start = await service.submit(validated, { ...context, format: adapter.format })
    expect(start).toEqual({ status: 'running', providerTaskId: id })
    expect(await requests[0]!.json()).toEqual(frameRequest)
    expect(requests[0]!.headers.get('content-type')).toBe('application/json')
    expect(adapter.supportsSubmissionTokenLookup).toBe(false)
    expect(adapter).not.toHaveProperty('queryByToken')
    const bound = { ...context, providerTaskId: start.providerTaskId! }
    for (const status of ['queued', 'running']) {
      await expect(adapter.poll(validated, bound)).resolves.toEqual({ status, providerTaskId: id })
    }
    await expect(adapter.poll(validated, bound)).resolves.toEqual({
      status: 'succeeded', providerTaskId: id,
      outputs: [
        { url: succeeded.content.video_url, expiresAt: 1_800_086_400_000 },
        { url: succeeded.content.last_frame_url, expiresAt: 1_800_086_300_000 },
      ],
      usage: { durationSeconds: 5, completion_tokens: 90, total_tokens: 100 },
    })
    expect(requests.map(request => [request.method, request.url])).toEqual([
      ['POST', collection], ['GET', item], ['GET', item], ['GET', item],
    ])
  })

  it.each(VOLCENGINE_SEEDANCE_SPECS)('maps text-only catalog defaults for $key', async spec => {
    const { context, requests } = replay({ id })
    const service = new HuaGenerationService()
    const adapter = new VolcengineArkSeedanceCaller(spec.key, { GenerationError })
    service.models.register(spec)
    service.registerCaller(adapter.format, spec.key, adapter)
    const input = service.validate({ model: spec.key, params: { prompt: '海上日出' } })
    await service.submit(input, { ...context, format: adapter.format })
    const body: unknown = await requests[0]!.json()
    expect(body).toMatchObject({ model: spec.key.split('/')[2], content: [{ type: 'text', text: '海上日出' }] })
    expect(body).not.toHaveProperty('omni_reference_task_type')
    expect(body).not.toHaveProperty('submission_token')
  })

  it('returns a permanent moderation failure without exposing provider text', async () => {
    const { context } = replay(...moderationFlow)
    await caller.start(task, context)
    await expect(caller.poll(task, context)).resolves.toMatchObject({ status: 'running' })
    const result = await caller.poll(task, context)
    expect(result).toMatchObject({ providerTaskId: id, status: 'failed', errorCode: 'HUA_GEN_CONTENT_REJECTED' })
    expect(JSON.stringify(result)).not.toContain(rejected.error.message)
  })

  it('keeps an ordinary poll failure retryable in the canvas even if its message mentions moderation', async () => {
    const { context } = replay({ ...rejected, error: { code: 'InvalidParameter', message: rejected.error.code } })
    const result = await caller.poll(task, context)
    expect(result).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_PROVIDER_FAILED' })
    expect(JSON.stringify(result)).not.toContain(rejected.error.code)
  })

  it('leaves a submission unconfirmed when a moderation error includes a task ID', async () => {
    const { context } = replay(rejected)
    await expect(caller.start(task, context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE', message: 'Unconfirmed Ark submission',
    })
  })

  it('preserves a revoked route failure before the transport sends anything', async () => {
    const revoked = new GenerationError('Route unavailable', 'HUA_GEN_CONNECTION_MISSING')
    const { context } = replay(revoked)
    await expect(caller.start(task, context)).rejects.toBe(revoked)
  })

  it('keeps a retryable poll failure bound to the original task', async () => {
    const { context, requests } = replay(new Response(null, { status: 429 }), running)
    await expect(caller.poll(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    await expect(caller.poll(task, context)).resolves.toEqual({ status: 'running', providerTaskId: id })
    expect(requests.map(request => [request.method, request.url])).toEqual([['GET', item], ['GET', item]])
  })

  it.each([400, 403, 429, 500, 503])('normalizes HTTP %i without forwarding the error body', async status => {
    const { context, requests } = replay(Response.json({ error: rejected.error }, { status }))
    const operation = caller.start(task, context)
    await expect(operation).rejects.toBeInstanceOf(GenerationError)
    await expect(operation).rejects.toMatchObject({
      code: status === 400 ? 'HUA_GEN_CONTENT_REJECTED' : 'HUA_GEN_PROVIDER_RETRYABLE',
      message: `Ark returned HTTP ${status}`,
    })
    expect(requests).toHaveLength(1)
  })

  it.each(['start', 'poll'] as const)('does not replay a lost %s request or leak the transport error', async method => {
    const { context, requests } = replay(new Error('private transport detail'))
    await expect(caller[method](task, context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE', message: 'Ark request interrupted',
    })
    expect(requests).toHaveLength(1)
  })

  it.each([{}, new Response('truncated')])('keeps an unconfirmed submission eligible for unknown settlement', async reply => {
    const { context, requests } = replay(reply)
    await expect(caller.start(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
    expect(requests).toHaveLength(1)
  })

  it.each([{ ...succeeded, id: 'other' }, { ...succeeded, content: {} }, { id, status: 'unexpected' }])(
    'rejects a mismatched or malformed poll result', async reply => {
      const { context } = replay(reply)
      await expect(caller.poll(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_FAILED' })
    },
  )

  it('rejects invalid bindings, missing media resolution and pre-aborted calls before sending', async () => {
    const { context, requests } = replay()
    await expect(caller.poll(task, { ...context, providerTaskId: '..' })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    await expect(caller.start(task, { ...context, baseUrl: 'http://ark.example.test' })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    await expect(caller.start({
      ...task, media: [{ mediaObjectId: 'local', kind: 'image', role: 'first_frame' }],
    }, context)).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
    await expect(caller.start(task, { ...context, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toHaveLength(0)
  })

  it('rejects inline video before sending and keeps image and audio data URLs', async () => {
    const { context, requests } = replay({ id })
    const video: ProviderTask = {
      ...task, media: [{ mediaObjectId: 'clip', kind: 'video', role: 'reference' }],
    }
    await expect(caller.start(video, {
      ...context, resolveMedia: () => 'data:video/mp4;base64,AAAA',
    })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG', message: 'Invalid Seedance media URL' })
    expect(requests).toHaveLength(0)

    const clip = 'https://media.example.test/clip.mp4'
    const audio = 'data:audio/wav;base64,AAAA'
    const image = 'data:image/png;base64,AAAA'
    await caller.start({
      ...task,
      media: [
        ...video.media,
        { mediaObjectId: 'audio', kind: 'audio', role: 'reference' },
        { mediaObjectId: 'image', kind: 'image', role: 'reference' },
      ],
    }, { ...context, resolveMedia: ({ kind }) => {
      if (kind === 'video') return clip
      return kind === 'audio' ? audio : image
    } })
    expect(await requests[0]!.json()).toMatchObject({
      content: [
        { type: 'text' }, { video_url: { url: clip } }, { audio_url: { url: audio } }, { image_url: { url: image } },
      ],
    })
  })

  it('validates duration, resolution, parameters and media constraints like start without resolving media or sending', async () => {
    expect(VOLCENGINE_SEEDANCE_KEYS).toEqual(VOLCENGINE_SEEDANCE_SPECS.map(spec => spec.key))
    const { context, requests } = replay()
    const cases: [VolcengineArkSeedanceCaller, ProviderTask][] = [
      [new VolcengineArkSeedanceCaller(model), { ...task, mode: 'sync' }],
      [new VolcengineArkSeedanceCaller(model), { ...task, config: { params: { prompt: ' ' } } }],
      [new VolcengineArkSeedanceCaller(model), { ...task, config: { params: { prompt: 'ok', durationSeconds: 3 } } }],
      [new VolcengineArkSeedanceCaller(model), { ...task, config: { params: { prompt: 'ok', durationSeconds: 16 } } }],
      [new VolcengineArkSeedanceCaller(model), { ...task, config: { params: { prompt: 'ok', resolution: '4K' } } }],
      [new VolcengineArkSeedanceCaller(model), { ...task, config: { params: { prompt: 'ok', priceTier: 'cheap' } } }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance15ProSpec.key), { ...task, model: volcengineSeedance15ProSpec.key, config: { params: { prompt: 'ok', durationSeconds: 13 } } }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance20FastSpec.key), { ...task, model: volcengineSeedance20FastSpec.key, config: { params: { prompt: 'ok', resolution: '1080p' } } }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance20MiniSpec.key), { ...task, model: volcengineSeedance20MiniSpec.key, config: { params: { prompt: 'ok', resolution: '1080p' } } }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance20MiniSpec.key), {
        ...task, model: volcengineSeedance20MiniSpec.key,
        config: { params: { prompt: 'ok', ratio: '16:9' } },
        media: [{ mediaObjectId: 'img-1', kind: 'image', role: 'first_frame' }],
      }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance20MiniSpec.key), {
        ...task, model: volcengineSeedance20MiniSpec.key,
        media: [{ mediaObjectId: 'aud-1', kind: 'audio', role: 'reference' }],
      }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance25Spec.key), {
        ...task, model: volcengineSeedance25Spec.key,
        config: { params: { prompt: 'ok', durationSeconds: 31 } },
      }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance25Spec.key), {
        ...task, model: volcengineSeedance25Spec.key,
        config: { params: { prompt: 'ok', omniReferenceTaskType: 'edit', ratio: 'adaptive', durationSeconds: 5 } },
        media: [{ mediaObjectId: 'vid-1', kind: 'video', role: 'reference', metadata: { durationSeconds: 5 } }],
      }],
      [new VolcengineArkSeedanceCaller(volcengineSeedance25FlashSpec.key), {
        ...task, model: volcengineSeedance25FlashSpec.key,
        config: { params: { prompt: 'ok', resolution: '1080p' } },
      }],
    ]
    for (const [candidate, invalidTask] of cases) {
      const failure = await candidate.start(invalidTask, {
        ...context,
        resolveMedia: () => { throw new Error('Unexpected media read') },
      }).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ProviderCallerError)
      expect(() => { candidate.validate(invalidTask) }).toThrow(failure instanceof Error ? failure : undefined)
    }
    const valid25: ProviderTask = {
      ...task, model: volcengineSeedance25Spec.key,
      config: { params: { prompt: 'ok', durationSeconds: -1, resolution: '1080p', ratio: 'adaptive', omniReferenceTaskType: 'edit' } },
      media: [{ mediaObjectId: 'vid-1', kind: 'video', role: 'reference', metadata: { durationSeconds: 6 } }],
    }
    expect(() => { new VolcengineArkSeedanceCaller(volcengineSeedance25Spec.key).validate(valid25) }).not.toThrow()
    expect(requests).toHaveLength(0)
  })

  it('supports channel model aliases, per-call resolveMedia and status metadata on HTTP failures', async () => {
    const aliased = new VolcengineArkSeedanceCaller(model, { upstreamModel: 'ep-seedance-cloud' })
    const { context, requests } = replay({ id })
    await expect(aliased.start({
      ...task,
      config: { params: { prompt: '海岸灯塔', durationSeconds: 5, resolution: '720p', ratio: 'adaptive' } },
      media: [{ mediaObjectId: 'frame-1', kind: 'image', role: 'first_frame' }],
    }, {
      ...context,
      baseUrl: 'https://ark.example.test',
      resolveMedia: () => 'data:image/png;base64,AAAA',
    })).resolves.toEqual({ status: 'running', providerTaskId: id })
    expect(requests[0]?.url).toBe('https://ark.example.test/api/v3/contents/generations/tasks')
    expect(await requests[0]?.json()).toMatchObject({
      model: 'ep-seedance-cloud',
      duration: 5,
      resolution: '720p',
      content: [
        { type: 'text', text: '海岸灯塔' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' }, role: 'first_frame' },
      ],
    })

    const rateLimited = replay(new Response(JSON.stringify({ error: { code: 'RateLimitExceeded' } }), {
      status: 429, headers: { 'Retry-After': '12' },
    }))
    await expect(aliased.start(task, rateLimited.context)).rejects.toMatchObject({
      code: 'HUA_GEN_PROVIDER_RETRYABLE',
      statusCode: 429,
      providerCode: 'RateLimitExceeded',
      retryAfterMs: 12_000,
    })
    expect(() => new VolcengineArkSeedanceCaller(model, { upstreamModel: 'bad alias' })).toThrow(ProviderCallerError)
  })
})

import { describe, expect, it } from 'vitest'
import { ConnectionIdSchema, MediaObjectIdSchema } from '@hua/contracts'
import { GenerationError, HuaGenerationService } from '@hua/generation'
import { VOLCENGINE_SEEDANCE_SPECS, volcengineSeedance20Spec } from '@hua/model-catalog'
import { VolcengineArkSeedanceCaller, type ProviderCallContext, type ProviderTask } from '../src/index.ts'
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

  it('treats moderation errors in a creation response as refusals even if an ID is present', async () => {
    const { context } = replay(rejected)
    await expect(caller.start(task, context)).rejects.toMatchObject({
      code: 'HUA_GEN_CONTENT_REJECTED', message: 'Ark rejected the request',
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
      code: status >= 429 ? 'HUA_GEN_PROVIDER_RETRYABLE' : 'HUA_GEN_CONTENT_REJECTED',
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
})

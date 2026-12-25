import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { GOOGLE_GENAI_FORMAT, ProviderCallerError, VOLCENGINE_ARK_FORMAT } from '@hua/provider-callers'
import { createGatewayAdvanceClient, loadMediaWorkerConfig } from '../../worker/src/media-tasks.ts'
import type { PlatformChannel } from '../src/channels/platform.ts'
import { createInternalGatewayApp } from '../src/internal.ts'
import { createMediaTaskPoller } from '../src/media/poller.ts'

const channelBase = {
  channelId: uuidv7(),
  revision: 1n,
  weight: 10n,
}

it('adapts Volcengine Ark Seedance poll and queued cancel on the pinned channel', async () => {
  const resolve = createMediaTaskPoller()
  const model = 'video/volcengine/doubao-seedance-2-0-260128'
  const route: PlatformChannel = {
    ...channelBase,
    upstream: 'https://ark.example/api/v3',
    format: VOLCENGINE_ARK_FORMAT,
    modelAliases: { [model]: 'ep-seedance-pinned' },
  }
  const poller = resolve({ kind: 'video', model, upstreamModel: 'ep-seedance-pinned', route })
  expect(poller?.cancel).toBeDefined()

  const secret = 'ark-secret-credential'
  const attempt = {
    id: uuidv7(),
    kind: 'video' as const,
    model,
    upstreamModel: 'ep-seedance-pinned',
    submissionId: uuidv7(),
    providerTaskId: 'cgt-20261225-abc',
    route,
    key: Buffer.from(secret, 'utf8'),
    lease: { kind: 'media' as const, id: uuidv7(), version: 2n },
  }

  const seen: { method: string; url: string; auth: string | null }[] = []
  let remoteStatus: 'queued' | 'running' | 'cancelled' | 'succeeded' = 'queued'
  const transport = {
    async request(input: RequestInfo | URL, init?: RequestInit) {
      const headers = new Headers(init?.headers)
      const method = init?.method ?? 'GET'
      seen.push({ method, url: String(input), auth: headers.get('Authorization') })
      if (method === 'DELETE') {
        remoteStatus = 'cancelled'
        return new Response(null, { status: 204 })
      }
      if (remoteStatus === 'succeeded') {
        return Response.json({
          id: attempt.providerTaskId,
          status: 'succeeded',
          duration: 5,
          updated_at: 1_766_650_000,
          content: { video_url: 'https://cdn.example/out.mp4?x-expires=1766736400' },
        })
      }
      return Response.json({ id: attempt.providerTaskId, status: remoteStatus })
    },
  }

  const controller = new AbortController()
  await poller!.cancel!(attempt, transport, controller.signal)
  expect(seen).toEqual([
    { method: 'GET', url: 'https://ark.example/api/v3/contents/generations/tasks/cgt-20261225-abc', auth: `Bearer ${secret}` },
    { method: 'DELETE', url: 'https://ark.example/api/v3/contents/generations/tasks/cgt-20261225-abc', auth: `Bearer ${secret}` },
    { method: 'GET', url: 'https://ark.example/api/v3/contents/generations/tasks/cgt-20261225-abc', auth: `Bearer ${secret}` },
  ])

  // Running tasks cannot be deleted safely on Ark; cancel rejects so the caller falls through to poll.
  remoteStatus = 'running'
  await expect(poller!.cancel!(attempt, transport, controller.signal)).rejects.toMatchObject({
    code: 'HUA_GEN_UNSUPPORTED',
  })

  remoteStatus = 'succeeded'
  const polled = await poller!.poll(attempt, transport, controller.signal)
  expect(polled).toMatchObject({
    status: 'succeeded',
    providerTaskId: attempt.providerTaskId,
    usage: { durationSeconds: 5 },
    outputs: [{ url: 'https://cdn.example/out.mp4?x-expires=1766736400' }],
  })
})

it('adapts Google GenAI Veo operation polling with aliased model names and omits remote cancel', async () => {
  const resolve = createMediaTaskPoller()
  const model = 'video/google/veo-2.0-generate-001'
  const route: PlatformChannel = {
    ...channelBase,
    upstream: 'https://generativelanguage.example',
    format: GOOGLE_GENAI_FORMAT,
    modelAliases: { [model]: 'veo-2.0-generate-preview' },
  }
  const poller = resolve({ kind: 'video', model, upstreamModel: 'veo-2.0-generate-preview', route })
  expect(poller).toBeDefined()
  expect(poller?.cancel).toBeUndefined()

  const secret = 'google-api-key-value'
  const operationName = 'models/veo-2.0-generate-preview/operations/op-99'
  const attempt = {
    id: uuidv7(),
    kind: 'video' as const,
    model,
    upstreamModel: 'veo-2.0-generate-preview',
    submissionId: uuidv7(),
    providerTaskId: operationName,
    route,
    key: Buffer.from(secret, 'utf8'),
    lease: { kind: 'media' as const, id: uuidv7(), version: 3n },
  }

  const apiKeyHeaders: (string | null)[] = []
  const polled = await poller!.poll(attempt, {
    async request(input, init) {
      apiKeyHeaders.push(new Headers(init?.headers).get('x-goog-api-key'))
      expect(String(input)).toBe(`https://generativelanguage.example/v1beta/${operationName}`)
      return Response.json({
        name: operationName,
        done: true,
        response: {
          generateVideoResponse: {
            generatedSamples: [{ video: { uri: 'https://storage.example/video.mp4', mimeType: 'video/mp4' } }],
          },
        },
      })
    },
  }, new AbortController().signal)

  expect(apiKeyHeaders).toEqual([secret])
  expect(polled).toEqual({
    status: 'succeeded',
    providerTaskId: operationName,
    outputs: [{ url: 'https://storage.example/video.mp4', mimeType: 'video/mp4' }],
  })
})

it('validates worker internal configuration and authenticates internal lease advance calls without leaking secrets', async () => {
  expect(loadMediaWorkerConfig({})).toBeUndefined()
  const validToken = 'w'.repeat(32)
  expect(loadMediaWorkerConfig({
    HUA_CLOUD_GATEWAY_URL: 'https://gateway.internal.example/',
    HUA_CLOUD_WORKER_TOKEN: validToken,
  })).toEqual({
    gatewayUrl: 'https://gateway.internal.example',
    token: validToken,
    leaseMs: 60_000,
  })

  for (const badEnv of [
    { HUA_CLOUD_GATEWAY_URL: 'https://gateway.internal.example' },
    { HUA_CLOUD_WORKER_TOKEN: validToken },
    { HUA_CLOUD_GATEWAY_URL: 'http://gateway.public.example', HUA_CLOUD_WORKER_TOKEN: validToken },
    { HUA_CLOUD_GATEWAY_URL: 'https://gateway.internal.example', HUA_CLOUD_WORKER_TOKEN: 'short-secret' },
  ]) {
    let message = ''
    try {
      loadMediaWorkerConfig(badEnv)
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toMatch(/^Invalid Cloud worker configuration for: /)
    expect(message).not.toContain('short-secret')
    expect(message).not.toContain(validToken)
  }

  const received: { id: string; version: bigint }[] = []
  let failNext = false
  const internal = createInternalGatewayApp({
    token: validToken,
    async advanceMediaTask(id, leaseVersion) {
      if (failNext) {
        failNext = false
        throw new ProviderCallerError('upstream echoed ' + validToken, 'HUA_GEN_PROVIDER_RETRYABLE')
      }
      received.push({ id, version: leaseVersion })
    },
  })

  const taskId = uuidv7()
  const unauth = await internal.fetch(new Request(`https://gateway.internal.example/internal/media/tasks/${taskId}/advance`, {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ lease_version: '2' }),
  }))
  expect(unauth.status).toBe(401)

  const badPayload = await internal.fetch(new Request(`https://gateway.internal.example/internal/media/tasks/${taskId}/advance`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ lease_version: '0' }),
  }))
  expect(badPayload.status).toBe(400)

  const client = createGatewayAdvanceClient({
    gatewayUrl: 'https://gateway.internal.example',
    token: validToken,
    fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) =>
      internal.fetch(new Request(input, init))) as typeof fetch,
  })
  const largeVersion = 9_007_199_254_740_995n
  await client({ kind: 'media', id: taskId, version: largeVersion, expiresAt: new Date('2026-12-25T12:00:00.000Z') })
  expect(received).toEqual([{ id: taskId, version: largeVersion }])

  failNext = true
  const rawFailure = await internal.fetch(new Request(`https://gateway.internal.example/internal/media/tasks/${taskId}/advance`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${validToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ lease_version: '4' }),
  }))
  expect(rawFailure.status).toBe(503)
  const errorText = await rawFailure.text()
  expect(errorText).not.toContain(validToken)
  expect(JSON.parse(errorText)).toMatchObject({ code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: true })
})

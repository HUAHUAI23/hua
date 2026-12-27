import { createFakeCloudAccess, type CloudOperation } from '@hua/account'
import { FakeConnectionsService } from '@hua/connections'
import { newConnectionId, newGenTaskId, uuidv7 } from '@hua/ids'
import { describe, expect, it, vi } from 'vitest'
import { createFakeCloudGenerationRouteResolver } from '../src/index.ts'

const apiOrigin = 'https://api.hua.example.test'
const gwOrigin = 'https://gw.hua.example.test'
const uploadOrigin = 'https://upload.hua.example.test'
const model = 'image/openai/gpt-image-1'

describe('cloud generation route resolver contract', () => {
  it('routes cloud media calls through CloudAccess without touching BYOK keychain and isolates account bindings', async () => {
    const cloudOps: CloudOperation[] = []
    const account = createFakeCloudAccess(async op => {
      cloudOps.push(op)
      return Response.json({ id: uuidv7() }, { status: 202 })
    })
    const bindingA = account.bind({ userId: 'user-a', accountId: 'account-a', environment: apiOrigin })

    const byokLookup = vi.fn(async () => ({ source: 'keychain' as const, value: 'sk-byok-never' }))
    const byokSend = vi.fn(async () => new Response('byok'))
    const uploadSend = vi.fn(async (input: RequestInfo | URL) => {
      const req = new Request(input)
      expect(req.headers.has('Authorization')).toBe(false)
      expect(req.headers.has('Cookie')).toBe(false)
      return new Response(null, { status: 200 })
    })

    const connections = new FakeConnectionsService()
    connections.registerCloudConnection({
      kind: 'image',
      gatewayBaseUrl: gwOrigin,
      models: [model],
    })
    const snapshot = connections.select({ kind: 'image', model, source: 'cloud' })
    const resolver = createFakeCloudGenerationRouteResolver({
      connections,
      account,
      trustedGatewayOrigin: gwOrigin,
      trustedUploadOrigins: [uploadOrigin],
      uploadTransport: { request: uploadSend },
      byokCredentials: { resolve: byokLookup },
      byokTransport: { request: byokSend },
    })

    const taskId = newGenTaskId()
    const submissionToken = uuidv7()
    const signal = new AbortController().signal
    const pinned = { accountId: String(bindingA.accountId), environment: bindingA.environment }

    const route = await resolver.resolve(snapshot, taskId, submissionToken, signal, pinned)
    expect(route).toMatchObject({
      connectionId: snapshot.id,
      source: 'cloud',
      format: 'hua-cloud',
      cloudAccountId: 'account-a',
      cloudEnvironment: apiOrigin,
    })
    expect(byokLookup).not.toHaveBeenCalled()
    expect(byokSend).not.toHaveBeenCalled()

    // Presigned PUT upload strips auth headers and targets trusted upload origin.
    await route.transport.request(new Request(`${uploadOrigin}/slot-0`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer leaked', Cookie: 'session=leaked' },
      body: 'bytes',
    }))
    expect(uploadSend).toHaveBeenCalledOnce()

    expect(route.acceptsDownload?.(`${uploadOrigin}/output?signature=1`)).toBe(true)
    expect(route.acceptsDownload?.(`${gwOrigin}/output`)).toBe(true)
    for (const url of ['https://evil.invalid/output', uploadOrigin.replace('https:', 'http:'), `blob:${gwOrigin}/output`, 'not a url']) {
      expect(route.acceptsDownload?.(url)).toBe(false)
    }

    // Gateway task submission translates into a named submitMediaTask CloudOperation.
    await route.transport.request(new Request(`${gwOrigin}/v1/media/tasks`, {
      method: 'POST',
      headers: { 'Idempotency-Key': submissionToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_task_id: submissionToken,
        kind: 'image',
        model,
        params: { prompt: 'lighthouse' },
        inputs: [],
      }),
    }))
    expect(cloudOps).toEqual([{
      name: 'submitMediaTask',
      idempotencyKey: submissionToken,
      body: {
        client_task_id: submissionToken,
        kind: 'image',
        model,
        params: { prompt: 'lighthouse' },
        inputs: [],
      },
    }])

    // Cross-origin or non-media gateway paths are blocked before reaching CloudAccess.
    await expect(route.transport.request(`${gwOrigin}/v1/chat/completions`, { method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    await expect(route.transport.request('https://evil.invalid/v1/media/tasks'))
      .rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })

    // Switching accounts invalidates both existing route transports and new resolutions for account-a tasks.
    account.bind({ userId: 'user-b', accountId: 'account-b', environment: apiOrigin })
    await expect(route.transport.request(`${gwOrigin}/v1/media/tasks/by-key/${submissionToken}`))
      .rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    await expect(resolver.resolve(snapshot, taskId, submissionToken, signal, pinned))
      .rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    expect(byokLookup).not.toHaveBeenCalled()
    expect(byokSend).not.toHaveBeenCalled()
  })

  it('keeps an accepted cloud task on its connection after a source switch and never turns a BYOK failure into a cloud call', async () => {
    const cloudOps: string[] = []
    const account = createFakeCloudAccess(async op => {
      cloudOps.push(op.name)
      return Response.json({ id: uuidv7() })
    })
    const binding = account.bind({ userId: 'user-a', accountId: 'account-a', environment: apiOrigin })
    const connections = new FakeConnectionsService()
    const cloud = connections.registerCloudConnection({ kind: 'image', gatewayBaseUrl: gwOrigin, models: [model] })
    connections.upsert({
      id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'openai', format: 'openai-images',
      baseUrl: 'https://byok.example.test', secretRef: 'IMAGE_KEY', models: [model], weight: 1, enabled: true,
      health: 'healthy', healthScore: 1,
    })
    const byokSend = vi.fn(async () => new Response(null, { status: 503 }))
    const resolver = createFakeCloudGenerationRouteResolver({
      connections, account, trustedGatewayOrigin: gwOrigin,
      byokCredentials: { resolve: async () => ({ source: 'keychain', value: 'mock-key' }) },
      byokTransport: { request: byokSend },
    })
    const signal = new AbortController().signal

    const byok = connections.select({ kind: 'image', model, source: connections.resolveSource('image', model) })
    const byokRoute = await resolver.resolve(byok, newGenTaskId(), uuidv7(), signal)
    expect((await byokRoute.transport.request('https://byok.example.test/images')).status).toBe(503)
    connections.selector.reportFailure(byok, 'HUA_GEN_PROVIDER_RETRYABLE')
    expect(cloudOps).toEqual([])

    connections.setSourceFor('image', 'cloud')
    const accepted = connections.select({ kind: 'image', model, source: 'cloud' })
    connections.setSourceFor('image', 'byok')
    cloud.updateModels([])
    const pinned = { accountId: String(binding.accountId), environment: binding.environment }
    const route = await resolver.resolve(accepted, newGenTaskId(), uuidv7(), signal, pinned)
    await route.transport.request(`${gwOrigin}/v1/media/tasks/${uuidv7()}`)
    expect(cloudOps).toEqual(['getMediaTask'])
    expect(byokSend).toHaveBeenCalledOnce()
  })
})

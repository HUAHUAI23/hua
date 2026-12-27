import { Context } from '@deepseek-ai/cordis'
import { createFakeCloudAccess } from '@hua/account'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import { newConnectionId, newGenTaskId, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as routes from '../src/index.ts'

it('keeps the default profile offline and revokes issued routes when the plugin unloads', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(() => { cleanup() })
  ctx.provide('huaDb', database)
  const network = vi.fn<typeof fetch>()
  vi.stubEnv('HUA_MODEL_MODE', undefined)
  vi.stubGlobal('fetch', network)
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
  })
  ctx.provide('credentials', { resolve: async () => ({ source: 'keychain', value: 'mock-key' }) })
  await ctx.plugin(connections)
  const plugin = ctx.plugin(routes)
  await plugin
  const selection = { kind: 'image', source: 'byok', model: 'image/test/demo' } as const
  ctx.connections.selector.register({
    id: newConnectionId(), kind: selection.kind, source: selection.source, upstream: 'test',
    format: 'test-images', baseUrl: 'https://provider.test', secretRef: 'IMAGE_KEY', models: [selection.model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  const route = await ctx.generationRouteResolver.resolve(
    ctx.connections.select(selection), newGenTaskId(), 'attempt-1', new AbortController().signal,
  )
  await expect(route.transport.request('https://provider.test/images')).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
  expect(network).not.toHaveBeenCalled()
  await plugin.dispose()
  expect(route.signal?.aborted).toBe(true)
  expect(ctx.get('generationRouteResolver')).toBeUndefined()
})

it('uses the signed-in Host gateway only for the pinned account, environment and submission key', async () => {
  const ctx = new Context()
  const lookup = vi.fn()
  ctx.provide('credentials', { resolve: lookup })
  const registry = new connections.FakeConnectionsService()
  ctx.provide('connections', registry)
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  const upload = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }))
  vi.stubGlobal('fetch', upload)
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
  })
  const local = 'http://127.0.0.1:9000'
  expect(() => { routes.apply(ctx, { trustedUploadOrigins: [local] }) }).toThrow()
  await ctx.plugin(routes, { trustedUploadOrigins: ['https://objects.hua.test', local], allowLoopback: true })
  const gatewayBaseUrl = 'https://gateway.hua.test'
  const model = 'image/test/demo'
  registry.registerCloudConnection({ kind: 'image', gatewayBaseUrl, models: [model] })
  const connection = registry.select({ kind: 'image', source: 'cloud', model })
  const pinned = { accountId: 'original', environment: 'https://api.hua.test' }
  const token = uuidv7()
  const taskId = newGenTaskId()
  const resolve = () => ctx.generationRouteResolver.resolve(connection, taskId, token, new AbortController().signal, pinned)
  const missing = { code: 'HUA_GEN_CONNECTION_MISSING' }
  await expect(resolve()).rejects.toMatchObject(missing)
  const send = vi.fn(async () => Response.json({}))
  const account = createFakeCloudAccess(send)
  const identity = { ...pinned, userId: 'user' }
  account.bind(identity)
  let phase = 'offline'
  ctx.provide('huaAccount', {
    gatewayBaseUrl, state: () => ({ phase }), current: () => account.current(), request: account.request.bind(account),
  })
  await expect(resolve()).rejects.toMatchObject(missing)
  phase = 'signed-in'
  const route = await resolve()
  expect(route.acceptsDownload?.(local + '/object')).toBe(true)
  expect(route.acceptsDownload?.('http://127.0.0.1:9001/object')).toBe(false)
  const put = { method: 'PUT', headers: { Authorization: 'blocked', Cookie: 'blocked' }, body: 'bytes' }
  await expect(route.transport.request('https://other.hua.test/file', put)).rejects.toMatchObject(missing)
  await route.transport.request('https://objects.hua.test/file?signature=temporary', put)
  expect(upload).toHaveBeenCalledOnce()
  const [uploaded, init] = upload.mock.calls[0]!
  expect(init?.redirect).toBe('error')
  const headers = new Request(uploaded).headers
  expect(headers.has('Authorization')).toBe(false)
  expect(headers.has('Cookie')).toBe(false)
  const path = gatewayBaseUrl + '/v1/media/tasks'
  const other = uuidv7()
  await expect(route.transport.request(`${path}/by-key/${other}`)).rejects.toMatchObject(missing)
  await expect(route.transport.request(path, {
    method: 'POST', headers: { 'Idempotency-Key': token }, body: JSON.stringify({ client_task_id: other }),
  })).rejects.toMatchObject(missing)
  account.bind({ ...identity, environment: 'https://other.hua.test' })
  await expect(resolve()).rejects.toMatchObject(missing)
  account.bind(identity)
  await expect(route.transport.request(`${path}/by-key/${token}`)).rejects.toMatchObject(missing)
  expect(send).not.toHaveBeenCalled()
  await (await resolve()).transport.request(`${path}/by-key/${token}`)
  expect(send).toHaveBeenCalledOnce()
  expect(lookup).not.toHaveBeenCalled()
})

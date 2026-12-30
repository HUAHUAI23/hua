import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import * as google from '@hua/generation-google-genai'
import type { CredentialProvider, ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import { ConnectionSelector, type ConnectionInput } from '@hua/connections'
import { newConnectionId, newGenTaskId } from '@hua/ids'
import type { HttpTransport } from '@hua/provider-callers'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGenerationRouteResolver, type GenerationRouteResolver } from '../src/index.ts'

const baseUrl = 'https://provider.test/v1'
const endpoint = baseUrl + '/images/generations'
const missing = { code: 'HUA_GEN_CONNECTION_MISSING' }

function setup(overrides: Partial<ConnectionInput> = {}) {
  const registry = new ConnectionSelector()
  const record: ConnectionInput = {
    id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'test', format: 'test-images',
    baseUrl, secretRef: 'IMAGE_KEY', models: ['image/test/demo'], weight: 1, enabled: true,
    health: 'healthy', healthScore: 1, ...overrides,
  }
  const remove = registry.register(record)
  const snapshot = registry.select({ kind: 'image', model: 'image/test/demo', source: record.source })
  const lookup = vi.fn<CredentialProvider['resolve']>().mockResolvedValue({ source: 'keychain', value: 'mock-key' })
  const send = vi.fn<HttpTransport['request']>().mockResolvedValue(new Response('ok'))
  const lifetime = new AbortController()
  const task = new AbortController()
  const taskId = newGenTaskId()
  const resolver: GenerationRouteResolver = createGenerationRouteResolver(
    registry, { resolve: lookup }, { request: send }, lifetime.signal,
  )
  const resolve = () => resolver.resolve(snapshot, taskId, 'attempt-1', task.signal)
  return { registry, record, remove, lookup, send, lifetime, task, taskId, resolve }
}

it('uses the pinned connection even when a higher-weight candidate appears and refreshes the key per operation', async () => {
  const { registry, record, lookup, send, taskId, resolve } = setup()
  registry.register({ ...record, id: newConnectionId(), weight: 10, secretRef: 'OTHER_KEY' })
  const route = await resolve()
  expect(route).toMatchObject({ connectionId: record.id, source: 'byok', format: record.format, baseUrl, taskId, submissionToken: 'attempt-1' })
  expect(JSON.stringify(route)).not.toContain('mock-key')
  expect(lookup).toHaveBeenCalledWith('IMAGE_KEY')
  expect(send).not.toHaveBeenCalled()
  const input = new Request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  const response = await route.transport.request(input, { redirect: 'follow' })
  expect(await response.text()).toBe('ok')
  const request = send.mock.calls[0]?.[0]
  expect.assert(request instanceof Request)
  expect(request.url).toBe(endpoint)
  expect(request.redirect).toBe('error')
  expect(request.headers.get('authorization')).toBe('Bearer mock-key')
  expect(request.headers.get('content-type')).toBe('application/json')
  expect(await request.text()).toBe('{}')
  expect(input.headers.has('authorization')).toBe(false)
  lookup.mockResolvedValue({ source: 'keychain', value: 'rotated' })
  await (await resolve()).transport.request(endpoint)
  const next = send.mock.calls[1]?.[0]
  expect.assert(next instanceof Request)
  expect(next.headers.get('authorization')).toBe('Bearer rotated')
})

it('uses a key saved in the encrypted store of the browser version', async () => {
  const { lookup, send, resolve } = setup()
  lookup.mockResolvedValue({ source: 'hua-encrypted', value: 'web-key' })
  await (await resolve()).transport.request(endpoint)
  const request = send.mock.calls[0]?.[0]
  expect.assert(request instanceof Request)
  expect(request.headers.get('authorization')).toBe('Bearer web-key')
})

it.each([undefined, { source: 'keychain', value: '' }, { source: 'hua-encrypted', value: 'bad\nkey' }, { source: 'keychain', value: 'bad\nkey' },
  { source: 'env', value: 'mock-key' }, { source: 'file', value: 'mock-key' },
])('rejects absent, malformed or unsaved credentials (%j)', async result => {
  const { lookup, send, resolve } = setup()
  lookup.mockResolvedValue(result)
  await expect(resolve()).rejects.toMatchObject(missing)
  expect(lookup).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('keeps keychain failures out of the error chain', async () => {
  const { lookup, resolve } = setup()
  lookup.mockRejectedValue(new Error('mock-key'))
  const result = resolve()
  await expect(result).rejects.toMatchObject(missing)
  await expect(result).rejects.not.toHaveProperty('cause')
  await expect(result).rejects.not.toThrow('mock-key')
})

it.each([{ source: 'cloud' }, { secretRef: 'invalid/ref' }] as const)('rejects unusable snapshots before lookup (%j)', async changes => {
  const { lookup, resolve } = setup(changes)
  await expect(resolve()).rejects.toMatchObject(missing)
  expect(lookup).not.toHaveBeenCalled()
})

it.each(['http://provider.test', 'https://provider.test/?query'])('rejects an unsafe saved address before looking up the key (%s)', async address => {
  const { registry, lookup, send, taskId, task, lifetime } = setup()
  const snapshot = { ...registry.select({ kind: 'image', source: 'byok', model: 'image/test/demo' }), baseUrl: address }
  const resolver = createGenerationRouteResolver({ list: () => [snapshot] }, { resolve: lookup }, { request: send }, lifetime.signal)
  await expect(resolver.resolve(snapshot, taskId, 'attempt-1', task.signal)).rejects.toMatchObject(missing)
  expect(lookup).not.toHaveBeenCalled()
})

it('never reselects a replacement after deletion', async () => {
  const { registry, record, remove, lookup, resolve } = setup()
  remove()
  registry.register({ ...record, id: newConnectionId() })
  await expect(resolve()).rejects.toMatchObject(missing)
  expect(lookup).not.toHaveBeenCalled()
})

it.each([{ source: 'cloud' }, { enabled: false }, { baseUrl: 'https://other.test' }, { format: 'other' },
  { secretRef: 'OTHER_KEY' }, { upstream: 'other' }, { kind: 'audio' }] as const)('rejects changed bindings (%j)', async changes => {
  const { registry, record, lookup, resolve } = setup()
  registry.replace({ ...record, ...changes })
  await expect(resolve()).rejects.toMatchObject(missing)
  expect(lookup).not.toHaveBeenCalled()
})

it('detects deletion during a pending keychain read and after route resolution', async () => {
  const first = setup()
  const pending = first.resolve()
  first.remove()
  await expect(pending).rejects.toMatchObject(missing)
  const second = setup()
  const route = await second.resolve()
  second.remove()
  await expect(route.transport.request(endpoint)).rejects.toMatchObject(missing)
  expect(second.send).not.toHaveBeenCalled()
})

it.each(['https://other.test/v1/image', baseUrl + '2/image', baseUrl + '/../image'])('blocks credential forwarding to %s', async url => {
  const { resolve, send } = setup()
  const route = await resolve()
  await expect(route.transport.request(url)).rejects.toMatchObject(missing)
  expect(send).not.toHaveBeenCalled()
})

it('stops before keychain access if already cancelled', async () => {
  const { task, lookup, resolve } = setup()
  task.abort()
  await expect(resolve()).rejects.toBe(task.signal.reason)
  expect(lookup).not.toHaveBeenCalled()
})

it('cancels immediately while the credential store is locked', async () => {
  const { task, lookup, resolve } = setup()
  const locked = Promise.withResolvers<ResolvedCredential>()
  lookup.mockReturnValue(locked.promise)
  const pending = resolve()
  task.abort()
  await expect(pending).rejects.toBe(task.signal.reason)
  locked.reject(new Error('late failure'))
})

it.each(['task', 'lifetime'] as const)('aborts transport and prevents further requests on %s cancellation', async owner => {
  const fixture = setup()
  const route = await fixture.resolve()
  await route.transport.request(endpoint, { signal: new AbortController().signal })
  const signal = fixture.send.mock.calls[0]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  fixture[owner].abort()
  expect(signal?.aborted).toBe(true)
  await expect(route.transport.request(endpoint)).rejects.toBe(fixture[owner].signal.reason)
  expect(fixture.send).toHaveBeenCalledOnce()
})

it('passes the connection model names on and sends a Google key only in the Google header', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => { await ctx.fiber.dispose(); cleanup() })
  ctx.provide('huaDb', database)
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  await ctx.plugin(google)
  const model = google.GOOGLE_GENAI_MODEL_SPECS[0].key
  const modelAliases = { [model]: 'relay-demo' }
  const snapshot = ctx.connections.upsert({
    id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'test', format: 'google-genai', vendor: 'google',
    baseUrl, secretRef: 'IMAGE_KEY', models: [model], weight: 1, enabled: true, modelAliases, health: 'healthy', healthScore: 1,
  })
  const send = vi.fn<HttpTransport['request']>().mockResolvedValue(new Response('ok'))
  const signal = new AbortController().signal
  const resolver = createGenerationRouteResolver(ctx.connections, {
    resolve: async () => ({ source: 'keychain', value: 'mock-key' }),
  }, { request: send }, signal)
  const route = await resolver.resolve(snapshot, newGenTaskId(), 'attempt-1', signal)
  expect(route.modelAliases).toEqual(modelAliases)
  await route.transport.request(endpoint)
  const request = send.mock.calls[0]?.[0]
  expect.assert(request instanceof Request)
  expect(request.headers.get('x-goog-api-key')).toBe('mock-key')
  expect(request.headers.has('authorization')).toBe(false)
})

it.each(['127.0.0.1', 'localhost', '[::1]'])('permits a local BYOK endpoint on %s', async host => {
  const baseUrl = `http://${host}:9234/v1`
  const { resolve, send } = setup({ baseUrl })
  const route = await resolve()
  await route.transport.request(baseUrl + '/tasks')
  expect(send).toHaveBeenCalledOnce()
  await expect(route.transport.request('http://other.test/v1')).rejects.toMatchObject(missing)
})

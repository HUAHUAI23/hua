import { Context } from '@deepseek-ai/cordis'
import * as images from '@hua/generation-openai-images'
import * as generation from '@hua/generation'
import * as connections from '../src/index.ts'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ConnectionSelector, ConnectionsRemoteController } from '../src/index.ts'
import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'

const model = ModelKeySchema.parse('image/openai/gpt-image-1')
const request = { kind: 'image', source: 'byok', model } as const
const id = (suffix: string) => ConnectionIdSchema.parse(`018f2f4e-7a50-7cc0-8a12-0d8d4ef00${suffix}`)
const connection = (suffix: string, source: 'byok' | 'cloud', overrides: Record<string, unknown> = {}) => ({
  id: id(suffix), kind: 'image' as const, source, upstream: 'openai', format: 'openai-images',
  baseUrl: 'https://api.example.test', models: [model], weight: 1, enabled: true, health: 'healthy' as const, healthScore: 1,
  ...overrides,
})

describe('ConnectionSelector', () => {
  it('interleaves weighted shares per model without advancing on inspection', () => {
    const selector = new ConnectionSelector()
    const models = [model, 'other']
    selector.register(connection('001', 'byok', { models, weight: 3 }))
    selector.register(connection('002', 'byok', { models }))
    selector.register(connection('003', 'byok', { models }))
    selector.register(connection('004', 'byok', { weight: 100, enabled: false }))
    selector.register(connection('005', 'cloud', { weight: 100 }))
    const cycle = ['001', '002', '001', '003', '001'].map(id)
    for (const expected of [...cycle, ...cycle]) {
      expect(selector.candidates(request).map(item => item.id)).toEqual(['001', '002', '003'].map(id))
      expect(selector.preview(request).connectionId).toBe(expected)
      const preview = selector.preview(request)
      expect(selector.select({ ...request, selectedServiceId: preview.serviceId }).id).toBe(expected)
      expect(selector.select({ ...request, model: 'other' }).id).toBe(expected)
    }
  })

  it('starts a fresh rotation after a weight change or removal', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok'))
    const remove = selector.register(connection('002', 'byok'))
    expect(selector.select(request).id).toBe(id('001'))
    selector.replace(connection('001', 'byok', { weight: 2 }))
    expect(selector.select(request).id).toBe(id('001'))
    remove()
    expect(selector.select(request).id).toBe(id('001'))
  })

  it('previews without reserving a probe and refuses a retired or excluded selection', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    onTestFinished(() => { clock.mockRestore() })
    const selector = new ConnectionSelector({ cooldownMs: 50 })
    const remove = selector.register(connection('001', 'byok', { health: 'open', secretRef: 'PRIVATE' }))
    selector.register(connection('002', 'byok'))
    clock.mockReturnValue(51)
    const preview = selector.preview(request)
    expect(preview).toEqual({ serviceId: id('001'), connectionId: id('001'), upstream: 'openai', source: 'byok' })
    expect(selector.list()[0]?.health).toBe('open')
    const pinned = { ...request, selectedServiceId: preview.serviceId }
    expect(() => selector.select({ ...pinned, allowedConnectionIds: [id('002')] })).toThrow()
    expect(selector.select(pinned).health).toBe('half_open')
    expect(() => selector.select(pinned)).toThrow()
    remove()
    expect(() => selector.select(pinned)).toThrow()
    expect(selector.select(request).id).toBe(id('002'))
  })

  it('keeps BYOK selection isolated from cloud', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'cloud'))
    expect(() => selector.select({ kind: 'image', model, source: 'byok' })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }),
    )
  })

  it('selects the next same-source connection when a task excludes a failed route', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok', { healthScore: 1 }))
    selector.register(connection('002', 'byok', { healthScore: 0.8 }))
    selector.register(connection('003', 'cloud', { healthScore: 1 }))
    expect(selector.select({ ...request, excludedConnectionIds: [id('001')] }).id).toBe(id('002'))
    expect(() => selector.select({ ...request, excludedConnectionIds: [id('001'), id('002')] })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }),
    )
    expect(selector.select({ kind: 'image', model, source: 'cloud', excludedConnectionIds: [id('001')] }).id).toBe(id('003'))
  })

  it('limits both route previews and retries to the prepared media space', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok'))
    selector.register(connection('002', 'byok'))
    const restricted = { ...request, allowedConnectionIds: [id('002')] }
    expect(selector.candidates(restricted).map(item => item.id)).toEqual([id('002')])
    expect(selector.select(restricted).id).toBe(id('002'))
    expect(() => selector.select({ ...restricted, excludedConnectionIds: [id('002')] })).toThrow()
    expect(() => selector.select({ ...request, allowedConnectionIds: [] })).toThrow()
  })

  it('orders healthy same-source candidates by health and weight', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok', { weight: 100, healthScore: 0.4 }))
    selector.register(connection('002', 'byok', { weight: 1, healthScore: 0.9 }))
    selector.register(connection('003', 'byok', { health: 'degraded', healthScore: 1 }))
    expect(selector.select({ kind: 'image', model, source: 'byok' }).id).toBe(id('002'))
  })

  it('rejects duplicate ids and invalid protocols', () => {
    const selector = new ConnectionSelector()
    const first = connection('001', 'byok')
    selector.register(first)
    expect(() => selector.register(first)).toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_CONNECTION' }))
    expect(() => selector.register(connection('002', 'byok', { baseUrl: 'ftp://api.example.test' }))).toThrow()
    for (const baseUrl of [
      'https://user:password@api.example.test',
      'https://api.example.test/v1?key=demo-only',
      'https://api.example.test/v1#fragment',
    ]) {
      expect(() => selector.register(connection('003', 'byok', { baseUrl }))).toThrow()
    }
  })

  it('returns copies without exposing mutable arrays', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok'))
    const listed = selector.list()
    expect(listed[0]?.models).not.toBe(selector.list()[0]?.models)
    expect(listed[0]?.models).toEqual([model])
  })
})

it('returns only a provider-generated mask from connection settings', async () => {
  const ctx = new Context()
  const entry = connection('009', 'byok', { secretRef: 'HUA_PRIVATE_KEY' })
  ctx.provide('connections', {
    selector: new ConnectionSelector(), list: () => [entry],
  } as never)
  ctx.provide('credentials', {
    describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••abcd' })),
  } as never)
  const controller = new ConnectionsRemoteController(ctx)
  const [view] = await controller.list()
  expect(view).toMatchObject({ credentialConfigured: true, maskedSecret: '••••abcd' })
  expect(view).not.toHaveProperty('secretRef')
  expect(view).not.toHaveProperty('secret')
  await ctx.fiber.dispose()
})

it('stores a submitted BYOK secret in the keychain and omits it from the remote result', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  ctx.provide('huaDb', database)
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  await ctx.plugin(images)
  const saved = ctx.connections.selector
  const set = vi.fn(async (_ref: string, _value: string) => {})
  ctx.provide('credentials', {
    set,
    describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••cret' })),
  } as never)
  const controller = new ConnectionsRemoteController(ctx)
  const result = await controller.upsert({
    kind: 'image', source: 'byok', upstream: 'provider', vendor: 'openai', format: 'openai-images',
    baseUrl: 'https://api.example.test/v1', models: ['image/openai/gpt-image-1'], secret: 'top-secret-value',
  })
  expect(set).toHaveBeenCalledWith(saved.list()[0]?.secretRef, 'top-secret-value')
  expect(result).toMatchObject({ credentialConfigured: true, maskedSecret: '••••cret' })
  expect(result.baseUrl).toBe('https://api.example.test/v1')
  expect(result).not.toHaveProperty('secretRef')
  expect(JSON.stringify(result)).not.toContain('top-secret-value')
  await ctx.fiber.dispose()
})

it('removes the selected connection and its credential via removeConnection', async () => {
  const ctx = new Context()
  const saved = new ConnectionSelector()
  const unset = vi.fn(async () => {})
  saved.register(connection('011', 'byok', { secretRef: 'HUA_CONNECTION_OLD' }))
  ctx.provide('connections', saved as never)
  ctx.provide('credentials', { unset } as never)
  const controller = new ConnectionsRemoteController(ctx)
  await controller.removeConnection(id('011'))
  expect(saved.list()).toEqual([])
  expect(unset).toHaveBeenCalledWith('HUA_CONNECTION_OLD')
  await ctx.fiber.dispose()
})

it('rejects an unsupported LLM update before changing the stored credential', async () => {
  const ctx = new Context()
  const existing = connection('011', 'byok', { kind: 'llm', format: 'openai-compatible', secretRef: 'HUA_CONNECTION_OLD' })
  const set = vi.fn(async (_ref: string, _value: string) => {})
  const upsert = vi.fn()
  ctx.provide('connections', { selector: new ConnectionSelector(), list: () => [existing], upsert } as never)
  ctx.provide('credentials', { set } as never)
  const controller = new ConnectionsRemoteController(ctx)
  await expect(controller.upsert({
    id: existing.id, kind: 'llm', source: 'byok', upstream: 'provider', format: 'unsupported',
    baseUrl: 'https://api.example.test/v1', models: ['chat/example'], secret: 'replacement-secret',
  })).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
  expect(set).not.toHaveBeenCalled()
  expect(upsert).not.toHaveBeenCalled()
  await ctx.fiber.dispose()
})

it('keeps the saved key for same-origin edits and requires a new key for a different origin', async () => {
  const ctx = new Context()
  const database = openTestDatabase()
  onTestFinished(() => { database.cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database.database)
  const set = vi.fn(async (_ref: string, _value: string) => {})
  const unset = vi.fn(async (_ref: string) => {})
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  await ctx.plugin(images)
  const getController = (): unknown => ctx.get('connectionsRemote')
  expect(getController()).toBeUndefined()
  ctx.provide('credentials', {
    set, unset,
    resolve: async () => ({ source: 'keychain', value: 'original-secret' }),
    describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain' })),
  } as never)
  await expect.poll(getController).toBeInstanceOf(ConnectionsRemoteController)
  const existing = connection('012', 'byok', { secretRef: 'HUA_CONNECTION_OLD' })
  ctx.connections.upsert(existing)
  const controller = getController()
  if (!(controller instanceof ConnectionsRemoteController)) throw new Error('Connections controller was not installed')
  const { id, kind, source, upstream, format, models } = existing
  const input = { id, kind, source, upstream, format, models }
  const sameOrigin = 'https://api.example.test:443/v2'
  await controller.upsert({ ...input, baseUrl: sameOrigin })
  expect(ctx.connections.list()).toEqual([expect.objectContaining({ baseUrl: sameOrigin, secretRef: 'HUA_CONNECTION_OLD' })])

  const newOrigin = 'https://new.example.test/v2'
  await expect(controller.upsert({ ...input, baseUrl: newOrigin })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  expect(ctx.connections.list()).toEqual([expect.objectContaining({ baseUrl: sameOrigin, secretRef: 'HUA_CONNECTION_OLD' })])
  expect(set).not.toHaveBeenCalled()
  expect(unset).not.toHaveBeenCalled()

  await controller.upsert({ ...input, baseUrl: newOrigin, secret: 'replacement-secret' })
  const [saved] = ctx.connections.list()
  expect(saved?.baseUrl).toBe(newOrigin)
  expect(typeof saved?.secretRef).toBe('string')
  expect(saved?.secretRef).not.toBe('HUA_CONNECTION_OLD')
  expect(set).toHaveBeenCalledWith(saved?.secretRef, 'replacement-secret')
  expect(unset).toHaveBeenCalledWith('HUA_CONNECTION_OLD')
})

it('keeps the original endpoint and key when a cross-origin update fails to persist', async () => {
  const ctx = new Context()
  const existing = connection('012', 'byok', { secretRef: 'HUA_CONNECTION_OLD' })
  const set = vi.fn(async (_ref: string, _value: string) => {})
  const unset = vi.fn(async (_ref: string) => {})
  const fake = new connections.FakeConnectionsService()
  fake.selector.register(existing)
  vi.spyOn(fake, 'upsert').mockImplementation(() => { throw new Error('database unavailable') })
  ctx.provide('connections', fake)
  ctx.provide('generation', fake.generation)
  await ctx.plugin(images)
  ctx.provide('credentials', {
    set, unset,
    resolve: async () => ({ source: 'keychain', value: 'original-secret' }),
  } as never)
  const controller = new ConnectionsRemoteController(ctx)
  await expect(controller.upsert({
    id: existing.id, kind: 'image', source: 'byok', upstream: 'provider', format: 'openai-images',
    baseUrl: 'https://new.example.test/v1', models: ['image/openai/gpt-image-1'], secret: 'replacement-secret',
  })).rejects.toThrow('database unavailable')
  expect(set.mock.calls[0]?.[0]).not.toBe('HUA_CONNECTION_OLD')
  expect(unset).toHaveBeenCalledWith(set.mock.calls[0]?.[0])
  expect(unset).not.toHaveBeenCalledWith('HUA_CONNECTION_OLD')
  expect(ctx.connections.list()).toEqual([expect.objectContaining({
    baseUrl: 'https://api.example.test', secretRef: 'HUA_CONNECTION_OLD',
  })])
  await ctx.fiber.dispose()
})

describe('connection health', () => {
  const errorCode = 'HUA_GEN_PROVIDER_RETRYABLE'

  function expectMissingConnection(select: () => connections.ConnectionRecord): void {
    expect(select).toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))
  }

  it('validates positive integer limits and supplies defaults for an omitted profile', () => {
    expect(connections.Config.parse(undefined)).toEqual({ failureThreshold: 3, cooldownMs: 30_000, testTimeoutMs: 10_000 })
    for (const invalid of [0, -1, 1.5, Infinity, '3']) {
      expect(() => connections.Config.parse({ failureThreshold: invalid })).toThrow()
      expect(() => connections.Config.parse({ cooldownMs: invalid })).toThrow()
      expect(() => connections.Config.parse({ testTimeoutMs: invalid })).toThrow()
    }
    expect(() => connections.Config.parse({ coolDownMs: 100 })).toThrow()
  })

  it('emits only state changes and admits a single probe after each full cooldown', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    ctx.provide('huaDb', database.database)
    onTestFinished(() => { database.cleanup() })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const events: connections.ConnectionHealthEvent[] = []
    ctx.on('hua/generation/connection-health', event => { events.push(event) })
    await ctx.plugin(connections, { failureThreshold: 3, cooldownMs: 100 })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    onTestFinished(() => { clock.mockRestore() })
    const { selector, select } = ctx.connections
    const connectionId = id('001')
    selector.register(connection('001', 'byok', { secretRef: 'TEST_KEY' }))
    selector.register(connection('002', 'cloud'))
    ctx.connections.setSourceFor('image', 'cloud')
    expect(database.database.read(db => db.get('SELECT source FROM hua_connection_sources WHERE kind = ?', ['image'])))
      .toEqual({ source: 'cloud' })
    const saved = database.database.read(db => db.get('SELECT record_json FROM hua_connections WHERE id = ?', [connectionId]))
    expect(saved?.record_json).toMatch(/TEST_KEY/)
    const late = select(request)
    const first = select(request)
    selector.reportFailure(first, errorCode)
    selector.reportFailure(first, errorCode)
    selector.reportFailure(select(request), errorCode)
    expect(selector.list()[0]?.health).toBe('degraded')
    selector.reportFailure(select(request), errorCode)
    expect(ctx.connections.list()[0]?.health).toBe('open')
    clock.mockReturnValue(1099)
    expectMissingConnection(() => select(request))
    clock.mockReturnValue(1100)
    expect(selector.candidates(request).map(item => item.health)).toEqual(['half_open'])
    expect(events).toHaveLength(2)
    const probe = select(request)
    expect(probe.health).toBe('half_open')
    selector.reportSuccess(late)
    expectMissingConnection(() => select(request))
    selector.reportFailure(probe, errorCode)
    clock.mockReturnValue(1199)
    expectMissingConnection(() => select(request))
    clock.mockReturnValue(1200)
    selector.reportSuccess(select(request))
    expect(select(request)).toMatchObject({ id: connectionId, health: 'healthy' })
    expect(events).toStrictEqual([
      { connectionId, state: 'degraded', errorCode },
      { connectionId, state: 'open', errorCode },
      { connectionId, state: 'half_open' },
      { connectionId, state: 'open', errorCode },
      { connectionId, state: 'half_open' },
      { connectionId, state: 'healthy' },
    ])
  })

  it('breaks a failure streak on success and retires outstanding results on replacement', () => {
    const selector = new ConnectionSelector({ failureThreshold: 2 })
    const record = connection('001', 'byok')
    const dispose = selector.register(record)
    selector.reportFailure(selector.select(request), errorCode)
    selector.reportSuccess(selector.select(request))
    selector.reportFailure(selector.select(request), errorCode)
    const late = selector.select(request)
    expect(late.health).toBe('degraded')
    selector.replace({ ...record, baseUrl: 'https://replacement.test' })
    selector.reportFailure(late, errorCode)
    expect(selector.select(request).health).toBe('healthy')
    dispose()
    expect(selector.list()).toEqual([])
  })

  it('releases an unused half-open probe without clearing failures', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    onTestFinished(() => { clock.mockRestore() })
    const selector = new ConnectionSelector({ failureThreshold: 1, cooldownMs: 50 })
    selector.register(connection('001', 'byok'))
    selector.reportFailure(selector.select(request), errorCode)
    clock.mockReturnValue(50)
    const unusedProbe = selector.select(request)
    selector.release(unusedProbe)
    expect(selector.list()[0]).toMatchObject({ health: 'open' })
    expect(selector.select(request)).toMatchObject({ health: 'half_open' })
  })

  it('keeps saved connections when the plugin is disposed and reloaded', async () => {
    const database = openTestDatabase()
    onTestFinished(() => { database.cleanup() })
    const first = new Context()
    first.provide('huaDb', database.database)
    await first.plugin(generation)
    await first.plugin(connections)
    await first.plugin(images)
    first.connections.upsert(connection('010', 'byok'))
    first.connections.setSourceFor('image', 'cloud')
    expect(() => first.connections.resolveSource('image', model)).toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))
    expect(() => first.connections.upsert(connection('011', 'cloud')))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    first.connections.registerCloudConnection({ kind: 'image', gatewayBaseUrl: 'https://gw.example.test', models: [model] })
    expect(first.connections.resolveSource('image', model)).toBe('cloud')
    await first.fiber.dispose()

    expect(database.database.read(db => db.get('SELECT COUNT(*) AS count FROM hua_connections'))).toEqual({ count: 1 })

    const second = new Context()
    second.provide('huaDb', database.database)
    onTestFinished(async () => { await second.fiber.dispose() })
    await second.plugin(connections)
    expect(second.connections.sourceFor('image')).toBe('cloud')
    expect(second.connections.list().map(record => record.id)).toEqual([id('010')])
  })

  it('shares the circuit across models and gives a due probe priority over healthy peers', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    onTestFinished(() => { clock.mockRestore() })
    const selector = new ConnectionSelector({ failureThreshold: 1, cooldownMs: 50 })
    const other = { ...request, model: 'other' }
    selector.register(connection('001', 'byok', { models: [model, other.model] }))
    selector.register(connection('002', 'byok', { weight: 100 }))
    selector.reportFailure(selector.select(other), errorCode)
    expect(selector.select(request).id).toBe(id('002'))
    clock.mockReturnValue(50)
    const probe = selector.select(request)
    expect(probe).toMatchObject({ id: id('001'), health: 'half_open' })
    expectMissingConnection(() => selector.select(other))
    expect(selector.select(request).id).toBe(id('002'))
    selector.reportSuccess(probe)
    expect(selector.select(other).health).toBe('healthy')
  })

  it('streams connection health events over followHealth until aborted', async () => {
    const ctx = new Context()
    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', { register: () => () => {} } as never)
    ctx.provide('typertGateway', { register: () => () => {} } as never)
    ctx.provide('connections', { list: () => [] } as never)
    ctx.provide('credentials', {} as never)
    ctx.provide('modelCatalog', {} as never)
    const controller = new ConnectionsRemoteController(ctx)
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const abort = new AbortController()
    const stream = controller.followHealth(abort.signal)[Symbol.asyncIterator]()
    const first = stream.next()
    const targetId = id('001')
    ctx.emit('hua/generation/connection-health', {
      connectionId: targetId,
      state: 'open',
      errorCode: 'HUA_GEN_PROVIDER_RETRYABLE',
    })
    expect(await first).toEqual({
      done: false,
      value: {
        connectionId: String(targetId),
        state: 'open',
        errorCode: 'HUA_GEN_PROVIDER_RETRYABLE',
      },
    })

    const second = stream.next()
    ctx.emit('hua/generation/connection-health', {
      connectionId: targetId,
      cloudModels: [],
      state: 'healthy',
    })
    expect(await second).toEqual({
      done: false,
      value: {
        connectionId: String(targetId),
        cloudModels: [],
        state: 'healthy',
      },
    })

    abort.abort()
    expect(await stream.next()).toEqual({ done: true, value: undefined })
  })

  it('streams all four current sources, then each saved change over followSources', async () => {
    const database = openTestDatabase()
    onTestFinished(() => { database.cleanup() })
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', database.database)
    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', { register: () => () => {} } as never)
    ctx.provide('typertGateway', { register: () => () => {} } as never)
    ctx.provide('modelCatalog', {} as never)
    await ctx.plugin(connections)
    ctx.connections.setSourceFor('video', 'cloud')
    const abort = new AbortController()
    const stream = new ConnectionsRemoteController(ctx).followSources(abort.signal)[Symbol.asyncIterator]()
    const next = async (): Promise<unknown> => (await stream.next()).value
    expect([await next(), await next(), await next(), await next()]).toEqual([
      { kind: 'llm', source: 'byok' },
      { kind: 'image', source: 'byok' },
      { kind: 'video', source: 'cloud' },
      { kind: 'audio', source: 'byok' },
    ])
    const change = next()
    ctx.connections.setSourceFor('video', 'cloud')
    ctx.connections.setSourceFor('llm', 'cloud')
    expect(await change).toEqual({ kind: 'llm', source: 'cloud' })
    ctx.emit('hua/connections/review-changed')
    expect(await next()).toEqual({ kind: 'review' })
    const end = stream.next()
    abort.abort()
    expect(await end).toEqual({ done: true, value: undefined })
  })
})

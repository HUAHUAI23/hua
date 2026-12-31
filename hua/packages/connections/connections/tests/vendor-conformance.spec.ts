/** 安装包和示例按同一条路径挂载、停用并恢复。 */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import * as images from '@hua/generation-openai-images'
import * as google from '@hua/generation-google-genai'
import * as ark from '@hua/generation-volcengine-ark'
import { newConnectionId } from '@hua/ids'
import * as catalog from '@hua/model-catalog'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'

const river = await import(new URL('../../../agent/skills/model-plugin/template/index.js', import.meta.url).href) as {
  apply: (ctx: Context) => void
}

it.each([
  ['openai', images, 1],
  ['google', google, 5],
  ['volcengine', ark, 8],
  ['river', river, 2],
] as const)('%s registers one complete batch and can resume a saved relay after restart', async (vendor, plugin, count) => {
  const { database, cleanup } = openTestDatabase()
  const createHost = async () => {
    const ctx = new Context()
    ctx.provide('huaDb', database)
    await ctx.plugin(generation)
    await ctx.plugin(catalog)
    await ctx.plugin(connections)
    return ctx
  }
  let ctx = await createHost()
  onTestFinished(async () => { await ctx.fiber.dispose(); cleanup() })
  const spy = vi.spyOn(ctx.connections, 'registerGenerationVendor')
  const original = ctx.connections.selector.vendors.list()
  const mounted = await ctx.plugin(plugin)
  const merged = ctx.connections.selector.vendors.list().filter(row => row.id === vendor)
  expect(merged).toHaveLength(1)
  expect(merged[0]?.offers.llm).toEqual(original.find(row => row.id === vendor)?.offers.llm)
  expect(merged[0]?.offers.image).toBeDefined()
  expect(spy).toHaveBeenCalledOnce()
  const batch = spy.mock.calls[0]![0]
  if ('protocol' in batch) throw new Error('Expected a model provider')
  expect(batch.id).toBe(vendor)
  expect(batch.probe).toBeDefined()
  expect(batch.models).toHaveLength(count)
  expect(ctx.modelCatalog.list()).toHaveLength(count)
  const controller = new connections.ConnectionsRemoteController(ctx)
  const inferred = []
  for (const { spec, callers } of batch.models) {
    expect(ctx.modelCatalog.get(spec.key).capabilities).toEqual(spec.capabilities)
    expect(ctx.generation.validate({ model: spec.key, params: { prompt: 'sunrise' } }).kind).toBe(spec.kind)
    for (const caller of callers) expect(ctx.generation.callers.resolve(caller.format, spec.key)).toBe(caller)
    const route = {
      kind: spec.kind, source: 'byok' as const, format: batch.offers[spec.kind]!.format,
      upstream: batch.name, baseUrl: 'https://relay.test', models: [spec.key],
    }
    const request = { kind: spec.kind, source: route.source, model: spec.key }
    const host = ctx.connections.upsert({
      ...route, id: newConnectionId(), enabled: true, weight: 1, health: 'healthy', healthScore: 1,
    })
    expect(host).toMatchObject({ vendor, pluginVendor: true })
    expect(ctx.connections.selector.candidates(request)).toEqual([host])
    ctx.connections.remove(host.id)
    const remote = await controller.upsert(route)
    expect(remote).toMatchObject({ vendor, pluginVendor: true })
    await controller.upsert({ ...route, id: remote.id, upstream: 'edited' })
    const [record] = ctx.connections.selector.candidates(request)
    expect(record).toMatchObject({ id: remote.id, vendor, pluginVendor: true, upstream: 'edited' })
    expect(await controller.test(remote.id)).toMatchObject({ outcome: 'skipped' })
    inferred.push({ request, id: remote.id })
  }
  const { spec } = batch.models[0]!
  const offer = batch.offers[spec.kind]!
  const request = { model: spec.key, kind: spec.kind, source: 'byok' as const }
  const saved = ctx.connections.upsert({
    id: newConnectionId(), vendor, source: 'byok', kind: spec.kind, format: offer.format,
    upstream: batch.name, baseUrl: 'https://relay.test', models: [], enabled: true, weight: 1,
    health: 'healthy', healthScore: 1, secretRef: 'TEST_REFERENCE',
    ...(offer.endpoints && { endpoints: { imageGeneration: '/custom/{model}' } }),
  })
  expect(ctx.connections.selector.candidates(request)).toContainEqual(saved)
  await mounted.dispose()
  expect(ctx.connections.selector.vendors.list()).toEqual(original)
  expect(ctx.generation.listModels()).toEqual([])
  expect(ctx.modelCatalog.list()).toEqual([])
  expect(ctx.connections.selector.candidates(request)).toEqual([])
  for (const { spec, callers } of batch.models) {
    for (const caller of callers) expect(() => ctx.generation.callers.resolve(caller.format, spec.key)).toThrow()
  }
  await ctx.fiber.dispose()
  ctx = await createHost()
  expect(ctx.connections.list()).toHaveLength(count + 1)
  for (const { request } of inferred) expect(ctx.connections.selector.candidates(request)).toEqual([])
  expect(ctx.connections.selector.candidates(request)).toEqual([])
  await ctx.plugin(plugin)
  expect(ctx.connections.selector.candidates(request)).toContainEqual(saved)
  for (const { request, id } of inferred) {
    expect(ctx.connections.selector.candidates(request).map(row => row.id)).toContain(id)
  }
  expect(ctx.modelCatalog.list()).toHaveLength(count)
})

it('shares the model between channels, rolls back invalid formats and removes only the relay', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); cleanup() })
  ctx.provide('huaDb', database)
  await ctx.plugin(generation)
  await ctx.plugin(catalog)
  await ctx.plugin(connections)
  const owner = await ctx.plugin(images)
  const remote = new connections.ConnectionsRemoteController(ctx)
  const [model] = ctx.generation.listModels()
  const key = model!.key
  const format = 'relay-images'
  const baseUrl = 'https://relay.test'
  const start = vi.fn(async () => ({ status: 'running' as const, providerTaskId: 'relay-id' }))
  const caller = { key, format, start }
  const relay: connections.GenerationVendor = {
    apiVersion: 1, id: 'relay', name: 'Relay', keyUrl: baseUrl, models: [],
    offers: { image: { format, families: 'Pictures', baseUrl } }, channels: [caller],
  }
  const register = (overrides: Partial<connections.GenerationVendor> = {}) =>
    ctx.connections.registerGenerationVendor({ ...relay, ...overrides })
  expect(() => register({ channels: [caller, caller] })).toThrow()
  expect(() => register({ channels: [{ ...caller, format: 'other' }] })).toThrow()
  expect(() => register({ channels: [{ ...caller, key: '*' }] })).toThrow()
  expect(() => ctx.generation.callers.resolve(format, key)).toThrow()
  const remove = register()
  expect(ctx.modelCatalog.list()).toHaveLength(1)
  expect(ctx.generation.listModels()).toHaveLength(1)
  expect(remote.vendors().find(row => row.id === 'relay')?.offers[0]?.models).toEqual([{ id: key, name: model!.displayName }])
  const connection = ctx.connections.upsert({
    id: newConnectionId(), vendor: 'relay', source: 'byok', kind: 'image', format, baseUrl, upstream: 'Relay',
    models: [], enabled: true, weight: 1, health: 'healthy', healthScore: 1,
  })
  const request = { model: key, source: 'byok' as const, kind: 'image' as const }
  expect(ctx.connections.select(request)).toEqual(connection)
  const task = ctx.generation.validate({ model: key, params: { prompt: 'sunrise' } })
  const route = { source: 'byok' as const, connectionId: connection.id, format, transport: { request: vi.fn() } }
  expect(await ctx.generation.submit(task, route)).toMatchObject({ providerTaskId: 'relay-id' })
  await owner.dispose()
  expect(ctx.connections.selector.candidates(request)).toEqual([])
  await ctx.plugin(images)
  expect(ctx.connections.select(request)).toEqual(connection)
  remove()
  expect(ctx.connections.selector.candidates(request)).toEqual([])
  expect(ctx.generation.listModels()).toEqual([model])
  expect(() => ctx.generation.submit(task, route)).toThrow()
  expect(start).toHaveBeenCalledOnce()
})

it('keeps the format owner unambiguous and rejects partial or conflicting protocol declarations', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => { await ctx.fiber.dispose(); cleanup() })
  ctx.provide('huaDb', database)
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  const relay = { apiVersion: 1, id: 'mirror', name: 'Mirror', protocol: 'volcengine', baseUrl: 'https://mirror.test' } as const
  const register = (change: Partial<connections.GenerationRelay> = {}) => ctx.connections.registerGenerationVendor({ ...relay, ...change })
  expect(() => register()).toThrow()
  const owner = await ctx.plugin(ark)
  for (const change of [
    { name: ' ' }, { id: '' }, { id: 'volcengine' }, { name: ' Volcengine · 火山方舟 ' }, { protocol: 'unknown' },
    { baseUrl: '' }, { baseUrl: 'http://mirror.test' }, { baseUrl: 'https://a:b@mirror.test' }, { baseUrl: 'https://mirror.test?key=x' },
  ]) expect(() => register(change)).toThrow()
  expect(() => ctx.connections.registerGenerationVendor({ ...relay, models: [] })).toThrow()
  const remove = register()
  expect(() => register({ id: 'second', name: ' ＭＩＲＲＯＲ ' })).toThrow()
  expect(() => register({ id: 'second', name: 'Second', protocol: 'mirror' })).toThrow()
  const registry = ctx.connections.selector.vendors
  const record = { kind: 'video', format: ark.VOLCENGINE_ARK_FORMAT } as const
  expect(registry.resolve(record)?.vendor.id).toBe('volcengine')
  const request = { ...record, vendor: relay.id }
  expect(registry.resolve(request)?.vendor.id).toBe(relay.id)
  await owner.dispose()
  expect(registry.resolve(request)).toBeUndefined()
  expect(registry.get(relay.id)).toBeUndefined()
  await ctx.plugin(ark)
  expect(registry.resolve(request)?.vendor.id).toBe(relay.id)
  remove()
  expect(registry.resolve(request)).toBeUndefined()
  expect(registry.resolve(record)?.vendor.id).toBe('volcengine')
})

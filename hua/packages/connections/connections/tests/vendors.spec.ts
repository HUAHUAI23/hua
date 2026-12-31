import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import * as ark from '@hua/generation-volcengine-ark'
import * as google from '@hua/generation-google-genai'
import * as images from '@hua/generation-openai-images'
import { HuaGenerationService } from '@hua/generation'
import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'
import { newConnectionId } from '@hua/ids'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { VOLCENGINE_SEEDREAM_SPECS } from '@hua/generation-volcengine-ark'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'
import { ConnectionSettingsInputSchema, ConnectionsRemoteController, type ConnectionInput } from '../src/index.ts'

const seedream = VOLCENGINE_SEEDREAM_SPECS[0]!.key
const imagen = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'image')!.key

async function host() {
  const ctx = new Context()
  const database = openTestDatabase()
  onTestFinished(() => { database.cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database.database)
  const generation = new HuaGenerationService()
  ctx.provide('generation', generation)
  const set = vi.fn(async (_ref: string, _value: string) => {})
  const resolve = vi.fn(async () => ({ source: 'keychain', value: 'demo-key' }))
  const unset = vi.fn(async (_ref: string) => {})
  ctx.provide('credentials', {
    resolve,
    set, unset,
    describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••cret' })),
  } as never)
  await ctx.plugin(connections)
  await ctx.plugin(ark)
  await ctx.plugin(google)
  await ctx.plugin(images)
  const remote = (): unknown => ctx.get('connectionsRemote')
  await expect.poll(remote).toBeInstanceOf(ConnectionsRemoteController)
  const controller = remote()
  if (!(controller instanceof ConnectionsRemoteController)) throw new Error('Connections controller was not installed')
  return { ctx, set, unset, resolve, controller }
}

const official: Parameters<ConnectionsRemoteController['upsert']>[0] = {
  kind: 'image', source: 'byok', upstream: 'Volcengine · 官方 · 图片', format: 'volcengine-ark', vendor: 'volcengine',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], secret: 'top-secret-value',
}

const both = { ...official, companion: { kind: 'video' as const, format: official.format, models: [] } }

it('persists one service per save, even for identical names, and releases its key only after the last removal', async () => {
  const { controller, ctx, set, unset } = await host()
  const first = await controller.upsert(both)
  const second = await controller.upsert(both)
  expect(first.serviceId).toBeDefined()
  expect(first.serviceId).not.toBe(second.serviceId)
  const request = { kind: 'image', model: seedream, source: 'byok' } as const
  controller.setModelShare(second.id, seedream, 50)
  const preview = ctx.connections.preview(request)
  expect(preview).toMatchObject({ serviceId: first.serviceId, connectionId: first.id })
  ctx.connections.select(request)
  expect(ctx.connections.preview(request).serviceId).toBe(second.serviceId)
  expect(ctx.connections.select({ ...request, selectedServiceId: preview.serviceId }).id).toBe(first.id)
  expect(ctx.connections.preview(request).serviceId).toBe(second.serviceId)
  const video = ctx.connections.list('video').find(item => item.serviceId === first.serviceId)!
  const image = ctx.connections.list('image').find(item => item.id === first.id)!
  expect(video.id).not.toBe(image.id)
  expect(video.secretRef).toBe(image.secretRef)
  expect(set).toHaveBeenCalledTimes(2)
  const rows = ctx.huaDb.read(db => db.all('SELECT record_json FROM hua_connections'))
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    expect(String(row.record_json).match(/"baseUrl"/gu)).toHaveLength(1)
    expect(String(row.record_json).match(/"secretRef"/gu)).toHaveLength(1)
    expect(row.record_json).not.toContain(official.secret)
  }
  await controller.removeConnection(first.id)
  expect(unset).not.toHaveBeenCalled()
  expect(ctx.connections.list('video')).toContainEqual(video)
  await controller.removeConnection(video.id)
  expect(unset).toHaveBeenCalledExactlyOnceWith(video.secretRef)
  expect(ctx.connections.list().map(item => item.serviceId)).toEqual([second.serviceId, second.serviceId])
  const database = ctx.huaDb
  const remaining = ctx.connections.list()
  await ctx.fiber.dispose()
  const restored = new Context()
  restored.provide('huaDb', database)
  await restored.plugin(connections)
  expect(restored.connections.list()).toEqual(remaining)
  await restored.fiber.dispose()
})

it('rejects malformed or conflicting changes before replacing either capability or its key', async () => {
  const { controller, ctx, set, unset } = await host()
  const { id } = await controller.upsert(both)
  const before = ctx.connections.list()
  for (const change of [{ secret: '  ' }, { companion: { ...both.companion, kind: 'image' as const } },
    { companion: { ...both.companion, format: 'other' } }, { companion: { ...both.companion, models: [seedream] } }]) {
    await expect(controller.upsert({ ...both, id, ...change })).rejects.toThrow()
  }
  expect(set).toHaveBeenCalledOnce()
  expect(ctx.connections.list()).toEqual(before)
  const pending = Promise.withResolvers<undefined>()
  const entered = Promise.withResolvers<undefined>()
  set.mockImplementationOnce(() => { entered.resolve(undefined); return pending.promise })
  const stale = controller.upsert({ ...official, id, secret: 'second-secret' })
  await entered.promise
  const video = ctx.connections.list('video')[0]!
  await controller.upsert({ ...official, id: video.id, kind: 'video', secret: 'latest-secret' })
  pending.resolve(undefined)
  await expect(stale).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  expect(unset).toHaveBeenCalledWith(set.mock.calls[1]![0])
  expect(ctx.connections.list().map(item => item.secretRef)).toEqual([set.mock.calls[2]![0], set.mock.calls[2]![0]])
})

it('lists vendors with addresses and models taken from the registries', async () => {
  const { controller } = await host()
  const vendors = controller.vendors()
  const image = vendors.find(vendor => vendor.id === 'volcengine')?.offers.find(offer => offer.kind === 'image')
  expect(image).toMatchObject({ format: 'volcengine-ark', baseUrl: official.baseUrl })
  expect(image?.models.map(model => model.id)).toEqual(VOLCENGINE_SEEDREAM_SPECS.map(spec => spec.key))
  const chat = vendors.find(vendor => vendor.id === 'deepseek')?.offers.find(offer => offer.kind === 'llm')
  expect(chat?.baseUrl).toMatch(/^https:/)
  expect(chat?.models.length).toBeGreaterThan(0)
  expect(vendors.find(vendor => vendor.id === 'compatible')?.offers.every(offer => offer.baseUrl === undefined)).toBe(true)
})

it('serves every model of the vendor when a connection lists none, and no model of another vendor', async () => {
  const { ctx, controller } = await host()
  const saved = await controller.upsert(official)
  expect(saved).toMatchObject({ vendor: 'volcengine', channel: 'official', models: [] })
  const candidates = (model: string) => ctx.connections.selector.candidates({ kind: 'image', source: 'byok', model }).map(item => item.id)
  expect(candidates(seedream)).toEqual([saved.id])
  expect(candidates(imagen)).toEqual([])
  await controller.upsert({ ...official, id: newConnectionId(), models: [seedream] })
  expect(candidates(seedream)).toHaveLength(2)
  expect(ctx.connections.selector.select({ kind: 'image', source: 'byok', model: seedream }).id).toBe(saved.id)
})

it('renames without a key or address and keeps the saved ones', async () => {
  const { ctx, set, controller } = await host()
  const { id } = await controller.upsert({ ...official, modelAliases: { [seedream]: 'relay-seedream' } })
  const before = ctx.connections.list()[0]
  const { baseUrl: _baseUrl, secret: _secret, ...rename } = official
  await controller.upsert({ ...rename, id, upstream: '我的方舟' })
  expect(ctx.connections.list()[0]).toMatchObject({ upstream: '我的方舟', baseUrl: before?.baseUrl, secretRef: before?.secretRef })
  expect(ctx.connections.list()[0]).not.toHaveProperty('modelAliases')
  expect(set).toHaveBeenCalledOnce()
  await expect(controller.upsert({ ...rename, id, baseUrl: 'https://relay.example.test/v1' }))
    .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  await expect(controller.upsert(rename)).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
})

it('requires a model list where the app cannot know the models, and no renaming for chat', () => {
  const input = { ...official, kind: 'llm', format: 'openai-compatible', baseUrl: 'https://relay.example.test/v1' }
  expect(ConnectionSettingsInputSchema.safeParse({ ...input, vendor: 'compatible' }).success).toBe(false)
  expect(ConnectionSettingsInputSchema.safeParse({ ...input, vendor: undefined }).success).toBe(false)
  expect(ConnectionSettingsInputSchema.safeParse({ ...input, vendor: 'compatible', models: ['qwen'] }).success).toBe(true)
  expect(ConnectionSettingsInputSchema.safeParse({ ...input, vendor: 'deepseek' }).success).toBe(true)
  expect(ConnectionSettingsInputSchema.safeParse({ ...input, vendor: 'deepseek', modelAliases: { a: 'b' } }).success).toBe(false)
})

it('binds the vendor by model key and identifies the channel for new connections', async () => {
  const { ctx, controller } = await host()
  const record: Omit<ConnectionInput, 'id' | 'format' | 'baseUrl'> = {
    kind: 'image', source: 'byok', upstream: 'old', models: [seedream], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }
  ctx.connections.upsert({ ...record, id: newConnectionId(), format: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })
  ctx.connections.upsert({ ...record, id: newConnectionId(), format: 'openai-images', baseUrl: 'https://relay.example.test/v1', models: ['image/openai/gpt-image-1'] })
  ctx.connections.upsert({
    ...record, id: newConnectionId(), kind: 'llm', format: 'openai-compatible', baseUrl: 'https://relay.example.test/v1', models: ['qwen'],
    secretRef: 'TEST_KEY',
  })
  const views = await controller.list()
  expect(views.map(view => [view.vendor, view.channel]).sort()).toEqual([
    ['compatible', 'relay'], ['openai', 'relay'], ['volcengine', 'official'],
  ])
})

const format = 'river-image'
const offer = { format, families: 'River', baseUrl: 'http://localhost:9234/v1' }
const key = ModelKeySchema.parse('image/river/draw')
const spec = {
  key, kind: 'image', displayName: 'GPT image 1', apiFormats: [format],
  capabilities: { outputKind: 'image' },
  paramsSchema: z => z.strictObject({ prompt: z.string() }),
  prepareConfig: ({ params }) => params, parseConfig: config => config,
  getTaskMode: () => 'sync', getPricingInput: () => ({}), collectInputResources: () => [],
} satisfies connections.GenerationVendor['models'][number]['spec']
const caller = { format, key, start: async () => ({ status: 'succeeded' as const }) }
const vendor: connections.GenerationVendor = {
  apiVersion: 1, id: 'river', name: 'River', icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  keyUrl: 'https://river.test/keys', offers: { image: offer }, models: [{ spec, callers: [caller] }],
}
const input = { ...official, vendor: vendor.id, format, baseUrl: offer.baseUrl }

it.each(['image', 'video'] as const)('edits %s and rotates the key without rebinding an unavailable sibling', async kind => {
  const { ctx, controller, set } = await host()
  const video = ModelKeySchema.parse('video/river/draw')
  const videoModel = {
    spec: { ...spec, key: video, kind: 'video' as const, capabilities: { outputKind: 'video' as const } },
    callers: [{ ...caller, key: video }],
  }
  const both = { ...vendor, offers: { image: offer, video: offer }, models: [...vendor.models, videoModel] }
  const other = kind === 'image' ? 'video' : 'image'
  const active = { ...input, kind, models: [kind === 'image' ? key : video] }
  const companion = { kind: other, format, models: [other === 'image' ? key : video], weight: 2 } satisfies NonNullable<typeof official.companion>
  for (const enabled of [true, false]) {
    const remove = ctx.connections.registerGenerationVendor(both)
    const { id, serviceId } = await controller.upsert({ ...active, companion: { ...companion, enabled } })
    const sibling = ctx.connections.list(other).find(item => item.serviceId === serviceId)!
    remove()
    const stop = ctx.connections.registerGenerationVendor(kind === 'image' ? vendor
      : { ...vendor, offers: { video: offer }, models: [videoModel] })
    const edit = { ...active, id, secret: undefined }
    await controller.upsert({ ...edit, enabled: false })
    expect(ctx.connections.list(other)).toContainEqual(sibling)
    set.mockClear()
    await expect(controller.upsert({ ...active, id, companion })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
    await expect(controller.upsert({ ...active, id, baseUrl: offer.baseUrl + '/top-secret-value' })).rejects.toThrow()
    expect(set).not.toHaveBeenCalled()
    await controller.upsert({ ...edit, secret: 'replacement-token', enabled: true })
    const current = ctx.connections.list(kind).find(item => item.id === id)!
    expect(current.secretRef).not.toBe(sibling.secretRef)
    expect(ctx.connections.list(other)).toContainEqual({ ...sibling, secretRef: current.secretRef })
    expect(ctx.connections.preview({ kind, model: active.models[0]!, source: 'byok', selectedServiceId: current.serviceId! }).connectionId).toBe(id)
    expect(() => ctx.connections.preview({ kind: other, model: companion.models[0]!, source: 'byok' })).toThrow()
    stop()
  }
})

it.each(['image', 'video'] as const)('binds %s by key across shared formats, edits and plugin reloads', async kind => {
  const { ctx, controller, set } = await host()
  const model = ModelKeySchema.parse(`${kind}/river/draw`)
  const format = 'volcengine-ark'
  const probe = vi.fn<connections.GenerationProbe>(async () => ({ outcome: 'ok' }))
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  vi.stubGlobal('fetch', vi.fn())
  onTestFinished(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const plugin: connections.GenerationVendor = {
    ...vendor, offers: { [kind]: { ...offer, format } }, probe,
    models: [{
      spec: { ...spec, key: model, kind, apiFormats: [format], capabilities: { outputKind: kind } },
      callers: [{ ...caller, key: model, format }],
    }],
  }
  const remove = ctx.connections.registerGenerationVendor(plugin)
  const route = { kind, source: 'byok' as const, format, upstream: 'relay', baseUrl: 'https://relay.test', models: [model] }
  const hostInput = { ...route, id: newConnectionId(), enabled: true, weight: 1, health: 'healthy' as const, healthScore: 1 }
  const invalid = { code: 'HUA_GEN_INVALID_CONFIG' }
  for (const change of [{ models: [model, seedream] }, { models: [`${kind}/river/unknown`] }, { format: 'other' }, { vendor: 'volcengine' }]) {
    await expect(controller.upsert({ ...route, ...change, secret: 'test-key' })).rejects.toMatchObject(invalid)
    expect(() => ctx.connections.upsert({ ...hostInput, ...change })).toThrow(expect.objectContaining(invalid))
  }
  expect(() => ctx.connections.upsert({ ...hostInput, models: [] })).toThrow(expect.objectContaining(invalid))
  await expect(controller.upsert({ ...route, models: [], secret: 'test-key' })).rejects.toThrow()
  expect(set).not.toHaveBeenCalled()
  expect(ctx.connections.list()).toEqual([])
  const { id } = await controller.upsert({ ...route, secret: 'test-key' })
  const candidates = () => ctx.connections.selector.candidates({ kind, source: 'byok', model })
  const [saved] = candidates()
  expect(saved).toMatchObject({ id, vendor: 'river', pluginVendor: true })
  await expect(controller.test(id)).resolves.toMatchObject({ outcome: 'ok' })
  expect(probe).toHaveBeenCalledOnce()
  remove()
  expect(candidates()).toEqual([])
  await expect(controller.test(id)).resolves.toMatchObject({ outcome: 'unsupported' })
  expect(probe).toHaveBeenCalledOnce()
  await expect(controller.upsert({ ...route, id, secret: 'new-key' })).rejects.toMatchObject(invalid)
  expect(() => ctx.connections.upsert({ ...hostInput, id })).toThrow(expect.objectContaining(invalid))
  expect(set).toHaveBeenCalledOnce()
  ctx.connections.registerGenerationVendor(plugin)
  expect(candidates()).toEqual([saved])
  await controller.upsert({ ...route, id, upstream: 'updated' })
  expect(candidates()).toEqual([{ ...saved, upstream: 'updated' }])
  await expect(controller.test(id)).resolves.toMatchObject({ outcome: 'ok' })
  expect(probe).toHaveBeenCalledTimes(2)
})

it.each(['image', 'video'] as const)('checks %s vendor and address before writing a credential or a connection', async kind => {
  const { ctx, controller, set } = await host()
  const model = ModelKeySchema.parse(`${kind}/river/draw`)
  const registration: connections.GenerationVendor = {
    ...vendor, offers: { [kind]: offer },
    models: [{
      spec: { ...spec, key: model, kind, capabilities: { outputKind: kind } },
      callers: [{ ...caller, key: model }],
    }],
  }
  const request = { ...input, kind }
  const invalid = { code: 'HUA_GEN_INVALID_CONFIG' }
  for (const models of [[], [model]]) await expect(controller.upsert({ ...request, models })).rejects.toMatchObject(invalid)
  const insecure = 'http://river.invalid/v1'
  expect(() => ctx.connections.registerGenerationVendor({
    ...registration, offers: { [kind]: { ...offer, baseUrl: insecure } },
  })).toThrow('baseUrl')
  const remove = ctx.connections.registerGenerationVendor(registration)
  for (const baseUrl of [insecure, 'http://localhost.invalid', 'http://127.0.0.1.example']) {
    await expect(controller.upsert({ ...request, baseUrl })).rejects.toMatchObject(invalid)
  }
  expect(set).not.toHaveBeenCalled()
  expect(ctx.connections.list()).toHaveLength(0)
  for (const baseUrl of [offer.baseUrl, 'http://127.0.0.1', 'http://[::1]:8000', 'https://river.invalid/v1']) {
    const saved = await controller.upsert({ ...request, baseUrl, models: [model] })
    expect(saved.pluginVendor).toBe(true)
    set.mockClear()
    await expect(controller.upsert({ ...request, id: saved.id, baseUrl: insecure })).rejects.toMatchObject(invalid)
    expect(set).not.toHaveBeenCalled()
    expect(ctx.connections.list().find(record => record.id === saved.id)?.baseUrl).toBe(baseUrl)
  }
  const candidates = () => ctx.connections.selector.candidates({ kind, source: 'byok', model })
  expect(candidates()).toHaveLength(4)
  remove()
  await expect(controller.upsert({ ...request, models: [model] })).rejects.toMatchObject(invalid)
  expect(candidates()).toHaveLength(0)
  expect(set).not.toHaveBeenCalled()
})

it('normalizes old plugin records and only routes registered keys through a matching vendor and format', async () => {
  const { ctx, controller } = await host()
  const legacy: ConnectionInput = {
    id: newConnectionId(), upstream: 'River', kind: 'image', source: 'byok', format, baseUrl: offer.baseUrl,
    models: [key], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }
  const { selector } = ctx.connections
  selector.register({ ...legacy, vendor: vendor.id })
  selector.register({ ...legacy, id: newConnectionId(), vendor: vendor.id, format: 'other' })
  selector.register({ ...legacy, id: newConnectionId(), vendor: vendor.id, baseUrl: 'http://river.test' })
  const candidates = () => selector.candidates({ kind: 'image', source: 'byok', model: key })
  expect(candidates()).toHaveLength(0)
  const abort = new AbortController()
  const stream = controller.followSources(abort.signal)[Symbol.asyncIterator]()
  for (let i = 0; i < 4; i++) await stream.next()
  const remove = ctx.connections.registerGenerationVendor(vendor)
  expect((await stream.next()).value).toEqual({ kind: 'vendors' })
  selector.register({ ...legacy, id: newConnectionId(), vendor: 'compatible' })
  selector.register({ ...legacy, id: newConnectionId() })
  expect(candidates()).toMatchObject([{ id: legacy.id, pluginVendor: true }])
  remove()
  expect((await stream.next()).value).toEqual({ kind: 'vendors' })
  abort.abort()
  expect((await stream.next()).done).toBe(true)
})

it('shares plugin models across settings and routing, retaining the saved connection when disabled', async () => {
  const { ctx, controller } = await host()
  const remove = ctx.connections.registerGenerationVendor(vendor)
  const candidates = () => ctx.connections.selector.candidates({ kind: 'image', source: 'byok', model: key })
  expect(controller.vendors().at(-1)).toMatchObject({
    id: 'river', icon: vendor.icon, keyUrl: vendor.keyUrl, canTest: false,
    offers: [{ ...offer, models: [{ id: key, name: 'GPT image 1 · River' }] }],
  })
  const saved = await controller.upsert(input)
  expect(saved.channel).toBe('official')
  expect(candidates()).toHaveLength(1)
  expect(await controller.test(saved.id)).toMatchObject({ outcome: 'unsupported', message: '此厂商不支持测试' })
  const task = ctx.generation.validate({ model: key, params: { prompt: 'river' } })
  expect(ctx.generation.estimate(task).currency).toBe('UNPRICED')
  expect(ctx.generation.callers.resolve(format, key)).toBe(caller)
  remove()
  expect(candidates()).toHaveLength(0)
  expect(controller.vendors().some(item => item.id === 'river')).toBe(false)
  expect(ctx.generation.models.has(key)).toBe(false)
  expect(ctx.connections.list()).toHaveLength(1)
  const unregister = ctx.connections.registerGenerationVendor(vendor)
  remove()
  expect(candidates()).toHaveLength(1)
  unregister()
})

it('reserves built-ins, rejects audio and invalid addresses, and rolls back the entire batch', async () => {
  const { ctx } = await host()
  const register = (change: Partial<connections.GenerationVendor>) => ctx.connections.registerGenerationVendor({ ...vendor, ...change })
  expect(() => register({ id: 'openai' })).toThrow('openai')
  expect(() => register({ name: ' OpenAI ' })).toThrow('OpenAI')
  expect(() => register({ models: [{ spec: { ...spec, key: seedream }, callers: [caller] }] })).toThrow(seedream)
  expect(() => register({ offers: { audio: offer } })).toThrow('当前版本尚不支持音频生成')
  expect(() => register({ offers: { image: { ...offer, baseUrl: 'http://river.test' } } })).toThrow('baseUrl')
  expect(() => register({ service: { label: { zh: '  ', en: 'River' } } })).toThrow('service.label.zh')
  expect(() => register({ service: Object.assign({ tone: 'info' as const }, { group: 'official' }) })).toThrow('service')
  expect(() => register({ models: [] })).toThrow('至少一个模型')
  expect(() => register({ probe: { field: 'data', path: '//other.test/models' } })).toThrow('连接测试声明')
  expect(() => register({ offers: { video: { ...offer, endpoints: { defaults: { videoCreate: '/tasks' } } } } })).toThrow('接口路径')
  expect(() => register({ offers: { image: { ...offer, endpoints: { defaults: { videoCreate: '/tasks' } } } } })).toThrow('接口路径')
  expect(() => register({ models: [...vendor.models, ...vendor.models] })).toThrow(key)
  expect(ctx.generation.models.has(seedream)).toBe(true)
  expect(ctx.generation.models.has(key)).toBe(false)
  expect(() => ctx.generation.callers.resolve(format, key)).toThrow()
  register({})()
})

it.each([
  [{ apiVersion: 2 }, '插件使用 2，当前 Hua 支持 1'],
  [{ apiVersion: '1' }, '插件使用 "1"，当前 Hua 支持 1'],
  [{ apiVersion: undefined }, '插件没有写明 apiVersion，当前 Hua 支持 1'],
])('explains an incompatible interface version %j before reading other fields', async (version, reason) => {
  const { ctx } = await host()
  // 插件是 JavaScript，版本和其他字段都可能不符合当前类型。
  const plugin: connections.GenerationVendor = Object.assign({ ...vendor }, version, { models: undefined })
  expect(() => ctx.connections.registerGenerationVendor(plugin)).toThrow(reason)
  expect(ctx.generation.models.has(key)).toBe(false)
  ctx.connections.registerGenerationVendor(vendor)()
})

it('limits the free probe to the saved origin and strips upstream text', async () => {
  const { ctx, controller } = await host()
  const send = vi.fn(async (_request: Request) => new Response('private'))
  vi.stubGlobal('fetch', send)
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const remove = ctx.connections.registerGenerationVendor({
    ...vendor,
    async probe({ transport, baseUrl }) {
      await expect(transport.request('https://other.test')).rejects.toThrow()
      const response = await transport.request(baseUrl + '/models')
      return { outcome: 'ok', status: response.status, message: await response.text() }
    },
  })
  const saved = await controller.upsert(input)
  const result = await controller.test(saved.id)
  expect(result).toMatchObject({ ok: true, outcome: 'ok', status: 200 })
  expect(JSON.stringify(result)).not.toContain('private')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]?.[0].headers.get('authorization')).toBe('Bearer demo-key')
  remove()
  const stop = ctx.connections.registerGenerationVendor({
    ...vendor, probe: async ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
    }),
  })
  const pending = controller.test(saved.id)
  stop()
  expect(await pending).toMatchObject({ outcome: 'cancelled' })
})

it('keeps a relay path on partial updates and a saved key on same-origin edits', async () => {
  const { controller, set } = await host()
  const baseUrl = 'https://relay.test/prefix'
  const endpoints = { imageGeneration: '/proxy/{model}' }
  await expect(controller.upsert({ ...official, endpoints })).rejects.toThrow()
  const { id } = await controller.upsert({ ...official, baseUrl, endpoints })
  const { secret: _secret, ...change } = official
  expect(await controller.list()).toMatchObject([{ id, baseUrl, endpoints, channel: 'relay' }])
  expect(await controller.upsert({ ...change, id, baseUrl: 'https://relay.test/new' })).toMatchObject({ endpoints })
  await expect(controller.upsert({ ...change, id, baseUrl: 'https://other.test', endpoints })).rejects.toThrow()
  expect(await controller.upsert({ ...change, id, baseUrl, endpoints: {} })).not.toHaveProperty('endpoints')
  expect(set).toHaveBeenCalledOnce()
})

it.each([
  { imageGeneration: '/proxy/top-secret-value/{model}' },
  { imageGeneration: '' }, { imageGeneration: 'images' }, { imageGeneration: '//other.test' },
  { imageGeneration: '/path?q' }, { imageGeneration: '/x#y' }, { imageGeneration: '/a b' },
  { imageGeneration: '/{id}' }, { imageGeneration: '/{bad}' }, { imageGeneration: '/{{model}' },
  { imageGeneration: '/%2e./x' }, { imageGeneration: '/' + 'x'.repeat(2000) },
  { imageEdit: '/edits' }, { videoCreate: '/submit' }, { videoQuery: '/poll/{id}' },
  { videoCreate: '/submit', videoQuery: '/poll' },
])('rejects invalid relay paths before writing the credential %j', async endpoints => {
  const { controller, set } = await host()
  await expect(controller.upsert({
    ...official, kind: 'videoCreate' in endpoints || 'videoQuery' in endpoints ? 'video' : 'image',
    baseUrl: 'https://relay.test', endpoints,
  })).rejects.toThrow()
  expect(set).not.toHaveBeenCalled()
})

it.each([['volcengine', 'volcengine-ark'], ['google', 'google-genai']])('rejects nested query tokens before saving a %s key', async (vendor, format) => {
  const { controller, set } = await host()
  await expect(controller.upsert({
    ...official, vendor, format, kind: 'video', baseUrl: 'https://relay.test',
    endpoints: { videoCreate: '/submit', videoQuery: '/foo/{i{model}d}/{id}' },
  })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  expect(set).not.toHaveBeenCalled()
  expect(await controller.list()).toEqual([])
})

it.each([
  ['volcengine', 'volcengine-ark', 'image', 'imageGeneration'],
  ['volcengine', 'volcengine-ark', 'video', 'videoCreate'],
  ['volcengine', 'volcengine-ark', 'video', 'videoQuery'],
  ['google', 'google-genai', 'image', 'imageGeneration'],
  ['google', 'google-genai', 'video', 'videoCreate'],
  ['google', 'google-genai', 'video', 'videoQuery'],
  ['openai', 'openai-images', 'image', 'imageGeneration'],
  ['openai', 'openai-images', 'image', 'imageEdit'],
] as const)('checks encoded keys before saving %s %s %s %s', async (vendor, format, kind, operation) => {
  const { controller, set, resolve } = await host()
  const input = { kind, source: 'byok' as const, upstream: 'Relay', vendor, format, baseUrl: 'https://relay.test', models: [] }
  const secret = 'demo/key+1'
  const paths = (part: string) => ({
    ...(kind === 'video' && { videoCreate: '/submit', videoQuery: '/poll/{id}' }),
    [operation]: `/proxy/${part}/${operation === 'videoQuery' ? '{id}' : '{model}'}`,
  })
  const endpoints = paths('demo%2fkey%2b1')
  await expect(controller.upsert({ ...input, secret, endpoints })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  expect(set).not.toHaveBeenCalled()
  const { id } = await controller.upsert({ ...input, secret: 'other', endpoints })
  await expect(controller.upsert({ ...input, id, secret })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  const safe = paths('Demo%2Fkey+1')
  await controller.upsert({ ...input, id, secret, endpoints: safe })
  resolve.mockResolvedValue({ source: 'keychain', value: secret })
  for (const part of ['demo%2Fkey+1', 'demo/key%2b1', '%64emo%2fkey+1', '%zz/%64emo%2Fkey+1']) {
    await expect(controller.upsert({ ...input, id, endpoints: paths(part) })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  }
  await expect(controller.upsert({ ...input, id, endpoints, secret: 'next' })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  expect(set).toHaveBeenCalledTimes(2)
  expect(await controller.list()).toMatchObject([{ id, endpoints: safe }])
})

it.each([
  ['volcengine', 'volcengine-ark', 'image'],
  ['volcengine', 'volcengine-ark', 'video'],
  ['google', 'google-genai', 'image'],
  ['google', 'google-genai', 'video'],
  ['openai', 'openai-images', 'image'],
] as const)('checks the effective %s %s %s prefix before writing either key', async (vendor, format, kind) => {
  const { controller, set, resolve } = await host()
  const input = { kind, source: 'byok' as const, upstream: 'Relay', vendor, format, models: [] }
  const secret = 'demo/key+1'
  const invalid = { code: 'HUA_CONNECTION_KEY_IN_PATH' }
  const prefixes = ['demo/key+1', 'demo%2fkey%2b1', '%64emo%2Fkey+1'].map(part => `https://relay.test/prefix/${part}`)
  for (const baseUrl of prefixes) {
    await expect(controller.upsert({ ...input, baseUrl, secret })).rejects.toMatchObject(invalid)
  }
  expect(set).not.toHaveBeenCalled()
  const baseUrl = 'https://relay.test/team'
  const endpoints = kind === 'video' ? { videoCreate: '/submit', videoQuery: '/poll/{id}' } : { imageGeneration: '/draw' }
  const { id } = await controller.upsert({ ...input, baseUrl, endpoints, secret })
  resolve.mockResolvedValue({ source: 'keychain', value: secret })
  const edit = { ...input, id }
  for (const prefix of prefixes) {
    await expect(controller.upsert({ ...edit, baseUrl: prefix })).rejects.toMatchObject(invalid)
    await expect(controller.upsert({ ...edit, baseUrl: prefix, secret: 'next', endpoints: {} })).rejects.toMatchObject(invalid)
  }
  expect(set).toHaveBeenCalledOnce()
  expect(await controller.list()).toMatchObject([{ id, baseUrl, endpoints }])
  const changed = 'https://relay.test/team/next%2fkey'
  await controller.upsert({ ...edit, baseUrl: changed })
  await expect(controller.upsert({ ...edit, secret: 'next/key' })).rejects.toMatchObject(invalid)
  await expect(controller.upsert({ ...edit, baseUrl: changed, secret: 'next/key', endpoints: {} })).rejects.toMatchObject(invalid)
  expect(set).toHaveBeenCalledOnce()
  const saved = await controller.upsert({ ...edit, endpoints: {}, secret: 'replacement' })
  expect(saved.baseUrl).toBe(changed)
  expect(saved).not.toHaveProperty('endpoints')
  expect(set).toHaveBeenCalledTimes(2)
})

it('checks retained paths when replacing the key and changed paths against the saved key', async () => {
  const { controller, set } = await host()
  const { secret: _secret, ...input } = { ...official, baseUrl: 'https://relay.test' }
  const endpoints = { imageGeneration: '/proxy/new%2Fkey/{model}' }
  const { id } = await controller.upsert({ ...input, endpoints, secret: 'demo-key' })
  await expect(controller.upsert({ ...input, id, secret: 'new/key' })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  await expect(controller.upsert({ ...input, id, endpoints: { imageGeneration: '/demo-key' } })).rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
  expect(set).toHaveBeenCalledOnce()
  expect(await controller.list()).toMatchObject([{ id, endpoints }])
})

it('does not overwrite a concurrent change while checking a path against a saved key', async () => {
  const { controller, resolve } = await host()
  const { secret: _secret, ...input } = { ...official, baseUrl: 'https://relay.test' }
  const { id } = await controller.upsert({ ...input, secret: 'demo-key' })
  const pending = Promise.withResolvers<{ source: string; value: string }>()
  resolve.mockReturnValueOnce(pending.promise)
  const edit = controller.upsert({ ...input, id, endpoints: { imageGeneration: '/draw' } })
  await controller.upsert({ ...input, id, baseUrl: 'https://other.test', secret: 'replacement' })
  pending.resolve({ source: 'keychain', value: 'demo-key' })
  await expect(edit).rejects.toThrow('连接已变更')
  expect(await controller.list()).toMatchObject([{ id, baseUrl: 'https://other.test' }])
})

const pluginFields = [
  { type: 'secret', key: 'client', label: { zh: '客户密钥', en: 'Client key' } },
  { type: 'secret', key: 'token', label: { zh: '令牌', en: 'Token' } },
  { type: 'text', key: 'team', label: { zh: '团队', en: 'Team' }, default: 'studio' },
  { type: 'select', key: 'zone', label: { zh: '区域', en: 'Zone' }, default: 'west',
    options: [{ value: 'west', label: { zh: '西区', en: 'West' } }] },
] satisfies connections.GenerationVendor['settings']
const credentials = { client: 'river-client-key', token: 'river-token-value' }
const authHeaders = { 'Client-ID': 'client', 'Api-Key': 'token', 'X-Team': 'team' }
const relayInput = { ...input, secret: undefined, settings: { team: 'editor' } }

it('stores the whole credential separately and sends custom headers for probes and requests', async () => {
  const { ctx, controller, set, resolve } = await host()
  ctx.connections.registerGenerationVendor({ ...vendor, settings: pluginFields, authHeaders, probe: { field: 'data', path: '/models' } })
  const view = await controller.upsert({ ...relayInput, secrets: credentials })
  const record = ctx.connections.list()[0]!
  expect(view.settings).toEqual({ zone: 'west', team: 'editor' })
  expect(view.maskedSecret).toBeUndefined()
  const saved = set.mock.calls[0]![1]
  resolve.mockResolvedValue({ source: 'keychain', value: saved })
  expect(JSON.parse(saved)).toEqual(credentials)
  const publicData = JSON.stringify([record, view, await controller.list(), controller.vendors()])
  for (const value of Object.values(credentials)) expect(publicData).not.toContain(value)
  await controller.upsert({ ...relayInput, id: view.id, settings: { team: 'updated' } })
  expect(set).toHaveBeenCalledOnce()
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Request(url, init).headers
    expect(headers.get('client-id')).toBe(credentials.client)
    expect(headers.get('api-key')).toBe(credentials.token)
    expect(headers.get('x-team')).toBe('updated')
    expect(headers.has('authorization')).toBe(false)
    return Response.json({ data: [] })
  })
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  vi.stubGlobal('fetch', fetcher)
  onTestFinished(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  expect(await controller.test(view.id)).toMatchObject({ outcome: 'ok' })
  const transport = connections.byokTransport(ctx.connections.list()[0]!, saved, new AbortController().signal,
    { request: fetcher }, () => {}, ctx.connections.selector.vendors)
  await transport.request(offer.baseUrl + '/images')
  expect(fetcher).toHaveBeenCalledTimes(2)
  await expect(controller.upsert({ ...relayInput, id: view.id, baseUrl: 'https://new.test' })).rejects.toThrow()
  await expect(controller.upsert({ ...relayInput, id: view.id, baseUrl: offer.baseUrl + '/' + credentials.token }))
    .rejects.toMatchObject({ code: 'HUA_CONNECTION_KEY_IN_PATH' })
})

it('rejects ambiguous declarations, partial secrets, secret fields in plain data and invalid settings before saving', async () => {
  const { ctx, controller, set } = await host()
  const register = (patch: Partial<connections.GenerationVendor>) =>
    ctx.connections.registerGenerationVendor({ ...vendor, settings: pluginFields, authHeaders, ...patch })
  expect(() => register({ settings: [...pluginFields, pluginFields[0]!] })).toThrow()
  expect(() => register({ authHeaders: { ...authHeaders, 'api-key': 'client' } })).toThrow()
  expect(() => register({ authHeaders: { ...authHeaders, Host: 'token' } })).toThrow()
  expect(() => register({ authHeaders: { 'X-Key': 'token' } })).toThrow()
  expect(() => register({ sign: () => ({}) })).toThrow()
  register({})
  for (const patch of [
    { secrets: { token: 'only' } }, { secrets: { ...credentials, client: '  ' } }, { secret: 'single' },
    { settings: { token: 'plain' } }, { settings: { zone: 'wrong' } }, { settings: { other: '1' } },
  ]) await expect(controller.upsert({ ...relayInput, ...patch })).rejects.toThrow()
  expect(set).not.toHaveBeenCalled()
})

it('signs a copy, rechecks the binding after signing and discards signer exceptions', async () => {
  const { ctx, controller, set } = await host()
  const sign = vi.fn<connections.GenerationSigner>(async ({ request, settings }) => ({
    Authorization: settings.client! + '-' + await request.text(),
  }))
  const remove = ctx.connections.registerGenerationVendor({ ...vendor, settings: pluginFields, sign })
  await controller.upsert({ ...relayInput, secrets: credentials })
  const send = vi.fn<typeof fetch>(async () => Response.json({}))
  const transport = connections.byokTransport(ctx.connections.list()[0]!, set.mock.calls[0]![1], new AbortController().signal,
    { request: send }, () => {}, ctx.connections.selector.vendors)
  const submit = () => transport.request(offer.baseUrl + '/create', { method: 'POST', body: 'payload' })
  await submit()
  const req = new Request(...send.mock.calls[0]!)
  expect(await req.text()).toBe('payload')
  expect(req.headers.get('authorization')).toBe(credentials.client + '-payload')
  sign.mockImplementationOnce(({ settings }) => { throw new Error(settings.token) })
  await expect(submit()).rejects.toThrow('请检查插件连接')
  await expect(transport.request('https://other.test')).rejects.toThrow()
  expect(sign).toHaveBeenCalledTimes(2)
  sign.mockImplementationOnce(() => { remove(); return { 'Api-Key': credentials.token } })
  await expect(submit()).rejects.toThrow('连接插件已变更')
  expect(send).toHaveBeenCalledOnce()
})

/** 以一个配置条目的身份挂载厂商插件，`fiber.entry` 在产品中由配置加载器写入。 */
async function mountVendor(ctx: Context, module: string, declarations: readonly connections.GenerationVendor[], id?: string) {
  return ctx.plugin({
    inject: ['connections'],
    apply(child: Context) {
      Object.assign(child.fiber, { entry: { options: { name: module, id } } })
      for (const declaration of declarations) {
        child.effect(() => child.connections.registerGenerationVendor(declaration), 'test.vendor')
      }
    },
  })
}

it('groups a service by its loaded entry and releases its display metadata when unloaded', async () => {
  const { ctx, controller } = await host()
  const service = { label: { zh: '河流', en: 'River studio' }, tone: 'success' as const }
  const view = () => controller.vendors().find(item => item.id === vendor.id)
  const bundled = await mountVendor(ctx, '@hua/river', [{ ...vendor, service }], 'hua-generation-vendor-river')
  expect(view()?.service).toEqual({ group: 'official', ...service })
  await bundled.dispose()
  expect(view()).toBeUndefined()
  await mountVendor(ctx, '@local/river', [vendor], 'user-river')
  expect(view()?.service).toEqual({ group: 'relay' })
})

it('keeps the declaration and connections of a vendor plugin after it is disabled', async () => {
  const { ctx, controller } = await host()
  const fiber = await mountVendor(ctx, '@local/river', [vendor])
  const view = { module: '@local/river', id: 'river', name: 'River', icon: vendor.icon, kinds: ['image'], families: ['River'] }
  expect(controller.vendorPlugins()).toEqual([{ ...view, active: true, connectionIds: [] }])
  const { id } = await controller.upsert({ ...input, models: [key], secret: 'test-key' })
  await fiber.dispose()
  expect(controller.vendors().some(item => item.id === 'river')).toBe(false)
  expect(controller.vendorPlugins()).toEqual([{ ...view, active: false, connectionIds: [id] }])
})

it('replaces what a plugin declared when it registers a different vendor', async () => {
  const database = openTestDatabase()
  onTestFinished(() => { database.cleanup() })
  const declared = async (declaration: connections.GenerationVendor) => {
    const ctx = new Context()
    ctx.provide('huaDb', database.database)
    ctx.provide('generation', new HuaGenerationService())
    ctx.provide('credentials', {} as never)
    await ctx.plugin(connections)
    await mountVendor(ctx, '@local/river', [declaration])
    await expect.poll(() => ctx.get('connectionsRemote') as unknown).toBeInstanceOf(ConnectionsRemoteController)
    const controller: unknown = ctx.get('connectionsRemote')
    if (!(controller instanceof ConnectionsRemoteController)) throw new Error('Connections controller was not installed')
    const ids = controller.vendorPlugins().map(item => item.id)
    await ctx.fiber.dispose()
    return ids
  }
  await expect(declared(vendor)).resolves.toEqual(['river'])
  const renamed = ModelKeySchema.parse('image/brook/draw')
  await expect(declared({
    ...vendor, id: 'brook', name: 'Brook',
    models: [{ spec: { ...spec, key: renamed }, callers: [{ ...caller, key: renamed }] }],
  })).resolves.toEqual(['brook'])
})

const splitRequest = { kind: 'image', source: 'byok', model: seedream } as const

function distribution(ctx: Context, count: number, model: string = seedream) {
  const result: Record<string, number> = {}
  for (let index = 0; index < count; index++) {
    const request = { ...splitRequest, model }
    const selectedServiceId = ctx.connections.preview(request).serviceId
    const selection = ctx.connections.select(index % 2 ? request : { ...request, selectedServiceId })
    expect(selection.serviceId).toBe(selectedServiceId)
    result[selection.id] = (result[selection.id] ?? 0) + 1
    ctx.connections.selector.reportSuccess(selection)
  }
  return result
}

const addedModel = ModelKeySchema.parse('image/river/paint')
const expandedVendor = {
  ...vendor,
  models: [...vendor.models, {
    spec: { ...spec, key: addedModel, displayName: 'Paint' },
    callers: [{ ...caller, key: addedModel }],
  }],
}

it.each(['add', 'rename', 'adjust first', 'adjust standby'])('keeps the first provider of a new plugin model on %s', async action => {
  const { ctx, controller } = await host()
  const unregister = ctx.connections.registerGenerationVendor(vendor)
  const a = await controller.upsert(input)
  const standby = action === 'add' ? undefined : await controller.upsert(input)
  unregister()
  ctx.connections.registerGenerationVendor(expandedVendor)
  const request = { ...splitRequest, model: addedModel }
  expect(ctx.connections.preview(request).connectionId).toBe(a.id)
  const before = (await controller.list('image')).map(item => item.modelShares?.[addedModel])
  expect(before).toEqual(standby ? [100, 0] : [100])
  const b = standby ?? await controller.upsert(input)
  if (action === 'rename') await controller.upsert({ ...input, id: b.id, upstream: 'Backup' })
  if (action === 'adjust first') controller.setModelShare(a.id, addedModel, 70)
  if (action === 'adjust standby') controller.setModelShare(b.id, addedModel, 30)
  const adjusted = action.startsWith('adjust')
  const expected = adjusted ? [70, 30] : [100, 0]
  const listed = await controller.list('image')
  expect(listed.map(item => item.modelShares?.[addedModel])).toEqual(expected)
  expect(listed.map(item => item.modelShares?.[key])).toEqual([100, 0])
  expect(ctx.connections.selector.candidates(request).map(item => item.modelShares?.[addedModel])).toEqual(expected)
  expect(distribution(ctx, 10, addedModel)).toEqual(adjusted ? { [a.id]: 7, [b.id]: 3 } : { [a.id]: 10 })
})

it.each(['remove', 'restrict models', 'change vendor'])('promotes the first remaining provider after losing the only positive share via %s', async action => {
  const { ctx, controller } = await host()
  ctx.connections.registerGenerationVendor(expandedVendor)
  const a = await controller.upsert(input)
  const b = await controller.upsert(input)
  if (action === 'remove') await controller.removeConnection(a.id)
  else if (action === 'change vendor') await controller.upsert({ ...official, id: a.id })
  else await controller.upsert({ ...input, id: a.id, models: [key] })
  expect(ctx.connections.list('image').find(item => item.id === a.id)?.modelShares?.[addedModel]).toBeUndefined()
  const shares = async () => (await controller.list('image')).filter(item => item.id !== a.id).map(item => item.modelShares?.[addedModel])
  expect(await shares()).toEqual([100])
  if (action === 'restrict models') {
    expect((await controller.upsert({ ...input, id: a.id })).modelShares?.[addedModel]).toBe(0)
    expect(distribution(ctx, 10, addedModel)).toEqual({ [b.id]: 10 })
    await controller.upsert({ ...input, id: a.id, models: [key] })
  }
  const c = await controller.upsert(input)
  expect(await shares()).toEqual([100, 0])
  expect(distribution(ctx, 10, addedModel)).toEqual({ [b.id]: 10 })
  expect(() => { controller.setModelShare(b.id, addedModel, 0) }).toThrow()
  controller.setModelShare(b.id, addedModel, 70)
  expect(await shares()).toEqual([70, 30])
  controller.setModelShare(c.id, addedModel, 40)
  expect(distribution(ctx, 10, addedModel)).toEqual({ [b.id]: 6, [c.id]: 4 })
})

async function restart(ctx: Context) {
  const database = ctx.huaDb
  await ctx.fiber.dispose()
  const restored = new Context()
  onTestFinished(async () => { await restored.fiber.dispose() })
  restored.provide('huaDb', database)
  restored.provide('generation', new HuaGenerationService())
  await restored.plugin(connections)
  return restored
}

// 同毫秒创建的能力 ID 故意与保存顺序相反。
const firstId = ConnectionIdSchema.parse('01a2cbb2-d48f-7000-8000-000000000003')
const secondId = ConnectionIdSchema.parse('01a2cbb2-d48f-7000-8000-000000000002')
const thirdId = ConnectionIdSchema.parse('01a2cbb2-d48f-7000-8000-000000000001')

it('restores a new model before registration and preserves its first provider across edits and restart', async () => {
  const { ctx, controller } = await host()
  const unregister = ctx.connections.registerGenerationVendor(vendor)
  // 时钟回拨使服务 ID 也按反序排列。
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  onTestFinished(() => { clock.mockRestore() })
  const a = await controller.upsert({ ...input, id: firstId })
  clock.mockReturnValue(Date.now() - 1)
  const b = await controller.upsert({ ...input, id: secondId })
  unregister()
  ctx.connections.registerGenerationVendor(expandedVendor)
  expect(ctx.connections.preview({ ...splitRequest, model: addedModel }).connectionId).toBe(a.id)
  await controller.upsert({ ...input, id: b.id, upstream: 'Backup' })
  const restored = await restart(ctx)
  expect(restored.connections.list('image').map(item => [item.id, item.modelShares?.[addedModel]])).toEqual([[a.id, 100], [b.id, 0]])
  restored.connections.registerGenerationVendor(expandedVendor)
  expect(distribution(restored, 10, addedModel)).toEqual({ [a.id]: 10 })
})

it('keeps the service position when adding a companion and removing the original capability', async () => {
  const { ctx, controller } = await host()
  const a = await controller.upsert({ ...official, id: firstId })
  const b = await controller.upsert({ ...both, id: secondId })
  await controller.upsert({ ...both, id: a.id })
  await controller.removeConnection(a.id)
  const videos = ctx.connections.list('video')
  const model = Object.keys(videos[0]!.modelShares!)[0]!
  expect(videos.map(item => [item.serviceId, item.modelShares?.[model]])).toEqual([[a.serviceId, 0], [b.serviceId, 100]])
  const restored = await restart(ctx)
  expect(restored.connections.list('video')).toEqual(videos)
})

it('splits 100 automatic and confirmed submissions per model and retains the split after restart', async () => {
  const { ctx, controller } = await host()
  const a = await controller.upsert(both)
  const b = await controller.upsert(both)
  const c = await controller.upsert({ ...official, models: [seedream] })
  const shares = async () => (await controller.list('image')).map(item => item.modelShares?.[seedream])
  expect(await shares()).toEqual([100, 0, 0])
  for (const value of [0, -1, 101, 0.5, NaN, Infinity]) expect(() => { controller.setModelShare(a.id, seedream, value) }).toThrow()
  expect(() => { controller.setModelShare(c.id, imagen, 30) }).toThrow()
  expect(() => { controller.setModelShare(newConnectionId(), seedream, 30) }).toThrow()
  expect(await shares()).toEqual([100, 0, 0])
  controller.setModelShare(b.id, seedream, 30)
  expect(await shares()).toEqual([70, 30, 0])
  expect(distribution(ctx, 100)).toEqual({ [a.id]: 70, [b.id]: 30 })
  expect(distribution(ctx, 10, VOLCENGINE_SEEDREAM_SPECS[1]!.key)).toEqual({ [a.id]: 10 })
  const videos = ctx.connections.list('video')
  const video = Object.keys(videos[0]!.modelShares!)[0]!
  expect(videos.map(item => item.modelShares?.[video])).toEqual([100, 0])
  controller.setModelShare(videos[1]!.id, video, 30)
  const videoRequest = { ...splitRequest, kind: 'video' as const, model: video }
  const reviewed = Array.from({ length: 10 }, () => {
    const prepared = ctx.connections.selector.candidates(videoRequest)[0]!
    const selected = ctx.connections.select({ ...videoRequest, allowedConnectionIds: [prepared.id] })
    expect(selected.id).toBe(prepared.id)
    ctx.connections.selector.reportSuccess(selected)
    return selected.id
  })
  expect(reviewed.filter(id => id === videos[1]!.id)).toHaveLength(3)
  controller.setModelShare(videos[1]!.id, video, 100)
  expect(ctx.connections.select({ ...splitRequest, kind: 'video', model: video }).id).toBe(videos[1]!.id)
  const restored = await restart(ctx)
  await restored.plugin(ark)
  expect(distribution(restored, 100)).toEqual({ [a.id]: 70, [b.id]: 30 })
  expect(restored.connections.list('video').map(item => item.modelShares?.[video])).toEqual([0, 100])
})

it('redistributes integer remainders, excludes disabled or removed services and preserves saved shares', async () => {
  const { ctx, controller } = await host()
  const a = await controller.upsert({ ...official, id: firstId })
  const b = await controller.upsert({ ...official, id: secondId })
  const c = await controller.upsert({ ...official, id: thirdId })
  controller.setModelShare(b.id, seedream, 50)
  controller.setModelShare(c.id, seedream, 33)
  expect(distribution(ctx, 100)).toEqual({ [a.id]: 34, [b.id]: 33, [c.id]: 33 })
  await controller.upsert({ ...official, id: a.id, enabled: false })
  expect(distribution(ctx, 10)).toEqual({ [b.id]: 5, [c.id]: 5 })
  await controller.upsert({ ...official, id: a.id })
  expect(distribution(ctx, 100)).toEqual({ [a.id]: 34, [b.id]: 33, [c.id]: 33 })
  await controller.removeConnection(a.id)
  expect(distribution(ctx, 10)).toEqual({ [b.id]: 5, [c.id]: 5 })
  expect(ctx.connections.list('image').map(item => item.modelShares?.[seedream])).toEqual([33, 33])
  controller.setModelShare(c.id, seedream, 25)
  expect(distribution(ctx, 100)).toEqual({ [b.id]: 75, [c.id]: 25 })
})

it('uses standby services in list order only while all positive routes are unavailable', async () => {
  const { ctx, controller } = await host()
  const { selector } = ctx.connections
  const a = await controller.upsert({ ...official, id: firstId })
  const b = await controller.upsert({ ...official, id: secondId })
  const c = await controller.upsert({ ...official, id: thirdId })
  const [first, second, third] = ctx.connections.list('image')
  const cloud = newConnectionId()
  ctx.connections.registerCloudConnection({ id: cloud, kind: 'image', gatewayBaseUrl: 'https://gw.hua.example.test', models: [seedream] })
  expect(() => { controller.setModelShare(cloud, seedream, 100) }).toThrow()
  expect(selector.select({ ...splitRequest, source: 'cloud' }).id).toBe(cloud)
  expect(selector.select({ ...splitRequest, excludedConnectionIds: [first!.id] }).id).toBe(b.id)
  expect(selector.select({ ...splitRequest, allowedConnectionIds: [third!.id] }).id).toBe(c.id)
  expect(() => selector.select({ ...splitRequest, excludedConnectionIds: [first!.id, second!.id, third!.id] })).toThrow()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  onTestFinished(() => { clock.mockRestore() })
  for (let index = 0; index < 3; index++) {
    const selection = selector.select(splitRequest)
    expect(selection.id).toBe(a.id)
    selector.reportFailure(selection, 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  expect(() => selector.select({ ...splitRequest, selectedServiceId: first!.serviceId! })).toThrow()
  expect(distribution(ctx, 5)).toEqual({ [b.id]: 5 })
  clock.mockReturnValue(Date.now() + 30_000)
  const probe = selector.select(splitRequest)
  expect(probe).toMatchObject({ id: a.id, health: 'half_open' })
  expect(selector.select(splitRequest).id).toBe(b.id)
  selector.reportSuccess(probe)
  expect(distribution(ctx, 5)).toEqual({ [a.id]: 5 })
  await controller.removeConnection(a.id)
  expect(distribution(ctx, 5)).toEqual({ [b.id]: 5 })
})

it('rolls back the entire split if saving a later service fails', async () => {
  const { controller, ctx } = await host()
  const a = await controller.upsert(official)
  const b = await controller.upsert(official)
  const rows = () => ctx.huaDb.read(db => db.all('SELECT * FROM hua_connections'))
  const before = rows()
  ctx.huaDb.transaction(db => { db.exec(`CREATE TRIGGER reject_split BEFORE UPDATE ON hua_connections
    WHEN NEW.id = 'service:${b.serviceId}' BEGIN SELECT RAISE(ABORT, 'rejected'); END`) })
  expect(() => { controller.setModelShare(b.id, seedream, 30) }).toThrow()
  await expect(controller.removeConnection(a.id)).rejects.toThrow()
  await expect(controller.upsert({ ...official, id: a.id, models: [VOLCENGINE_SEEDREAM_SPECS[1]!.key] })).rejects.toThrow()
  expect(rows()).toEqual(before)
  expect(distribution(ctx, 5)).toEqual({ [a.id]: 5 })
})

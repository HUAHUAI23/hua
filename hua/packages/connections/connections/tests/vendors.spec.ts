import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { HuaGenerationService } from '@hua/generation'
import { newConnectionId } from '@hua/ids'
import { GOOGLE_GENAI_MODEL_SPECS, VOLCENGINE_SEEDREAM_SPECS } from '@hua/model-catalog'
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
  for (const spec of [...GOOGLE_GENAI_MODEL_SPECS, ...VOLCENGINE_SEEDREAM_SPECS]) generation.models.register(spec)
  ctx.provide('generation', generation)
  const set = vi.fn(async (_ref: string, _value: string) => {})
  ctx.provide('credentials', {
    set, unset: vi.fn(async () => {}),
    describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••cret' })),
  } as never)
  await ctx.plugin(connections)
  const remote = (): unknown => ctx.get('connectionsRemote')
  await expect.poll(remote).toBeInstanceOf(ConnectionsRemoteController)
  const controller = remote()
  if (!(controller instanceof ConnectionsRemoteController)) throw new Error('Connections controller was not installed')
  return { ctx, set, controller }
}

const official: Parameters<ConnectionsRemoteController['upsert']>[0] = {
  kind: 'image', source: 'byok', upstream: 'Volcengine · 官方 · 图片', format: 'volcengine-ark', vendor: 'volcengine',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], secret: 'top-secret-value',
}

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

it('names the vendor and channel of connections saved before vendors were stored', async () => {
  const { ctx, controller } = await host()
  const record: Omit<ConnectionInput, 'id' | 'format' | 'baseUrl'> = {
    kind: 'image', source: 'byok', upstream: 'old', models: [seedream], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }
  ctx.connections.upsert({ ...record, id: newConnectionId(), format: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })
  ctx.connections.upsert({ ...record, id: newConnectionId(), format: 'openai-images', baseUrl: 'https://relay.example.test/v1' })
  ctx.connections.upsert({
    ...record, id: newConnectionId(), kind: 'llm', format: 'openai-compatible', baseUrl: 'https://relay.example.test/v1', models: ['qwen'],
    secretRef: 'TEST_KEY',
  })
  const views = await controller.list()
  expect(views.map(view => [view.vendor, view.channel]).sort()).toEqual([
    ['compatible', 'relay'], ['openai', 'relay'], ['volcengine', 'official'],
  ])
})

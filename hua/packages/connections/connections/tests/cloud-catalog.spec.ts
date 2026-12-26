import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase, type HuaDb } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import * as connections from '../src/index.ts'
import { CLOUD_SUPPORTED_KINDS, provideCloudConnections } from '../src/index.ts'

const gatewayBaseUrl = 'https://gw.example.test'
const errorCode = 'HUA_GEN_PROVIDER_RETRYABLE'
const missing = expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }) as Error
const readOnly = expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }) as Error

/** 只保留验签后的结果，每次发布都通知订阅者。 */
class Catalog {
  #state: ReturnType<connections.CloudCatalogSource['getState']> = { entries: {} }
  #changed = Promise.withResolvers<undefined>()

  getState() { return this.#state }

  async *watch(signal: AbortSignal) {
    signal.addEventListener('abort', () => { this.#changed.resolve(undefined) }, { once: true })
    while (!signal.aborted) {
      const { promise } = this.#changed
      yield this.#state
      await promise
    }
  }

  publish(data: unknown): void {
    this.#state = { entries: { models: { data } } }
    this.#changed.resolve(undefined)
    this.#changed = Promise.withResolvers()
  }
}

async function host(db: HuaDb) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', db)
  await ctx.plugin(connections)
  return ctx
}

function database() {
  const { database: db, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  return db
}

const model = (kind: string | undefined, id: string) => ({ id, name: id, ...(kind === undefined ? {} : { kind }) })

it('offers verified models per capability and keeps the same connection across updates and restarts', async () => {
  const db = database()
  const first = await host(db)
  const catalog = new Catalog()
  catalog.publish({ models: [
    model('llm', 'chat'), model('image', 'draw'), model('video', 'film'),
    model('audio', 'sing'), model('hologram', 'later'), model(undefined, 'untyped'),
  ] })
  provideCloudConnections(first, { catalog, gatewayBaseUrl })
  const list = (ctx: Context) => ctx.connections.list().map(({ id, kind, models }) => ({ id, kind, models }))
  const before = list(first)
  expect(Object.fromEntries(before.map(item => [item.kind, item.models]))).toEqual({
    llm: ['chat'], image: ['draw'], video: ['film'],
  })
  expect(first.connections.list().some(item => 'secretRef' in item || item.source !== 'cloud')).toBe(false)

  const running = first.connections.select({ kind: 'image', model: 'draw', source: 'cloud' })
  first.connections.selector.reportFailure(running, errorCode)
  catalog.publish({ models: [model('llm', 'chat'), model('image', 'draw-2')] })
  await expect.poll(() => first.connections.selector.candidates({ kind: 'image', model: 'draw-2', source: 'cloud' })).toHaveLength(1)
  expect(() => first.connections.select({ kind: 'image', model: 'draw', source: 'cloud' })).toThrow(missing)
  expect(() => first.connections.select({ kind: 'video', model: 'film', source: 'cloud' })).toThrow(missing)
  // 下架的模型不能新建调用，在途任务仍要按原 ID 找到连接。
  expect(first.connections.list('image')).toMatchObject([{ id: running.id, baseUrl: running.baseUrl, health: 'degraded' }])
  expect(first.connections.list('video')).toHaveLength(1)
  await first.fiber.dispose()

  const second = await host(db)
  expect(second.connections.list()).toEqual([])
  provideCloudConnections(second, { catalog: new Catalog(), gatewayBaseUrl })
  expect(list(second)).toEqual(before.map(item => ({ ...item, models: [] })))
  const other = await host(database())
  provideCloudConnections(other, { catalog, gatewayBaseUrl: 'https://gw.other.test' })
  expect(before.map(item => item.id)).not.toContain(other.connections.list()[0]?.id)
})

it('keeps the previous models when a catalog update is malformed and stops following after release', async () => {
  const ctx = await host(database())
  const catalog = new Catalog()
  catalog.publish({ models: [model('llm', 'chat')] })
  const release = provideCloudConnections(ctx, { catalog, gatewayBaseUrl })
  const models = () => ctx.connections.list('llm')[0]?.models
  catalog.publish({ models: [{ id: 'broken', kind: 'llm' }] })
  await new Promise(resolve => { setImmediate(resolve) })
  expect(models()).toEqual(['chat'])
  catalog.publish({ models: [model('llm', 'chat'), model('llm', 'chat-2')] })
  await expect.poll(models).toEqual(['chat', 'chat-2'])
  await release()
  expect(ctx.connections.list()).toEqual([])
  catalog.publish({ models: [model('llm', 'late')] })
  await new Promise(resolve => { setImmediate(resolve) })
  expect(ctx.connections.list()).toEqual([])
})

it('never lets the connection service edit, replace or remove a Host cloud connection', async () => {
  const db = database()
  const ctx = await host(db)
  const catalog = new Catalog()
  provideCloudConnections(ctx, { catalog, gatewayBaseUrl })
  expect(ctx.connections.list()).toHaveLength(CLOUD_SUPPORTED_KINDS.length)
  for (const record of ctx.connections.list()) {
    const input = {
      ...record,
      models: ['draw'],
      visionModels: record.visionModels?.slice(),
      baseUrl: 'https://evil.invalid',
    }
    expect(() => ctx.connections.upsert(input)).toThrow(readOnly)
    expect(() => ctx.connections.upsert({ ...input, source: 'byok', secretRef: 'KEY' })).toThrow(readOnly)
    expect(() => { ctx.connections.remove(record.id) }).toThrow(readOnly)
  }
  expect(ctx.connections.list().every(record => record.baseUrl === gatewayBaseUrl)).toBe(true)
  expect(db.read(tx => tx.all('SELECT id FROM hua_connections'))).toEqual([])
})

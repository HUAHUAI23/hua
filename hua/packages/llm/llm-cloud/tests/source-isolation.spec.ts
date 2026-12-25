import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import { newConnectionId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CloudLlmAdapter, createFakeCloudLlmSetup, HUA_CLOUD_LLM_PROVIDER } from '../src/index.ts'

const model = 'shared-model'
const missing = { type: 'finish', reason: { kind: 'error', failure: { code: 'HUA_GEN_CONNECTION_MISSING' } } }

/** 两个来源都提供同名模型，只有所选来源允许收到请求。 */
async function host() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const readKey = vi.fn(async () => ({ source: 'keychain' as const, value: 'byok-key' }))
  ctx.provide('huaDb', database)
  ctx.provide('credentials', { resolve: readKey } as never)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(connections)
  await ctx.plugin(PiAi, { providers: {} })

  const id = newConnectionId()
  ctx.connections.upsert({
    id, kind: 'llm', source: 'byok', upstream: 'Gateway', format: 'openai-compatible',
    baseUrl: 'https://byok.example.test/v1', secretRef: 'TEST_KEY', models: [model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  const byok = `hua-${id}`
  await expect.poll(() => ctx.llm.listProviders().map(route => route.id)).toContain(byok)

  const { account, gateway } = createFakeCloudLlmSetup()
  account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })
  connections.provideCloudConnections(ctx, {
    gatewayBaseUrl: 'https://gw.example.test',
    catalog: {
      getState: () => ({ entries: { models: { data: { models: [{ id: model, name: 'Shared', kind: 'llm' }] } } } }),
      async *watch() {},
    },
  })
  const cloud = new CloudLlmAdapter({ account, connections: ctx.connections })
  onTestFinished(() => cloud.dispose())
  ctx.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], cloud)

  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
    Response.json({ error: { message: 'invalid key' } }, { status: 401 })
  ))
  onTestFinished(() => { upstream.mockRestore() })
  const last = async (provider: string): Promise<StreamChunk | undefined> => {
    let chunk: StreamChunk | undefined
    for await (chunk of ctx.llm.stream({
      provider, model, messages: [{ role: 'user', content: [{ type: 'text', text: 'Ping' }] }],
    }));
    return chunk
  }
  return { ctx, account, byok, gateway, last, readKey, upstream }
}

it('never calls the gateway when BYOK fails or an old cloud session continues under BYOK', async () => {
  const { account, byok, gateway, last, upstream } = await host()
  const cloudRequest = vi.spyOn(account, 'request')
  expect(await last(byok)).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
  expect(upstream).toHaveBeenCalled()
  const calls = upstream.mock.calls.length
  expect(await last(HUA_CLOUD_LLM_PROVIDER)).toMatchObject(missing)
  expect(cloudRequest).not.toHaveBeenCalled()
  expect(gateway.reservationCount).toBe(0)
  expect(upstream).toHaveBeenCalledTimes(calls)
})

it('never reads a BYOK key or calls its provider when cloud fails or an old BYOK session continues under cloud', async () => {
  const { ctx, account, byok, gateway, last, readKey, upstream } = await host()
  // 底座自带的对话路由不经过连接服务发布，同样属于自备密钥。
  const builtIn = new class extends LlmAdapter {
    readonly stream = vi.fn(async function* (): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
  }()
  ctx.llm.registerAdapter(['built-in'], builtIn)
  expect(await last('built-in')).toMatchObject({ reason: { kind: 'stop' } })
  expect(builtIn.stream).toHaveBeenCalledOnce()

  ctx.connections.setSourceFor('llm', 'cloud')
  expect(await last(byok)).toMatchObject(missing)
  expect(await last('built-in')).toMatchObject(missing)
  expect(gateway.reservationCount).toBe(0)

  gateway.scenario = { kind: 'drop_before_first_frame', statusOnLookup: 'reconciling' }
  expect(await last(HUA_CLOUD_LLM_PROVIDER)).toMatchObject({ reason: { failure: { code: 'HUA_GW_OUTCOME_UNKNOWN' } } })
  expect(gateway.reservationCount).toBe(1)
  account.clear()
  expect(await last(HUA_CLOUD_LLM_PROVIDER)).toMatchObject({ reason: { failure: { code: 'HUA_ACCOUNT_NOT_SIGNED_IN' } } })

  expect(gateway.reservationCount).toBe(1)
  expect(ctx.connections.sourceFor('llm')).toBe('cloud')
  expect(builtIn.stream).toHaveBeenCalledOnce()
  expect(readKey).not.toHaveBeenCalled()
  expect(upstream).not.toHaveBeenCalled()
})

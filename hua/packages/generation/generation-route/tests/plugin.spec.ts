import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import { newConnectionId, newGenTaskId } from '@hua/ids'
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

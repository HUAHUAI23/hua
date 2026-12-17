import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { newConnectionId } from '@hua/ids'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import * as connections from '../src/index.ts'

function llm(): connections.ConnectionInput {
  return {
    id: newConnectionId(), kind: 'llm', source: 'byok', upstream: 'Gateway', format: 'openai-compatible',
    baseUrl: 'https://gateway.example.test/v1', secretRef: 'TEST_KEY', models: ['first'],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }
}

async function host() {
  const ctx = new Context()
  const database = openTestDatabase()
  ctx.provide('huaDb', database.database)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  onTestFinished(() => { database.cleanup() })
  ctx.provide('credentials', { resolve: async () => ({ source: 'keychain', value: 'mock-key' }) })
  await ctx.plugin(LlmRuntime)
  const plugin = ctx.plugin(connections)
  await plugin
  return { ctx, plugin, selector: ctx.connections.selector }
}

it('updates the live pi-ai route per BYOK account and removes it on disable, disposal or unload', async () => {
  const { ctx, selector, plugin } = await host()
  const record = llm()
  const provider = `hua-${record.id}`
  const remove = selector.register(record)
  await ctx.plugin(PiAi, { providers: {} })
  await expect.poll(() => ctx.llm.listProviders()).toEqual([{ id: provider, name: 'Gateway' }])
  expect((await ctx.llm.listModels(provider)).map(model => model.id)).toEqual(['first'])
  const other = llm()
  selector.register(other)
  selector.register({ ...llm(), source: 'cloud' })
  selector.register({ ...llm(), kind: 'image' })
  const ids = () => ctx.llm.listProviders().map(route => route.id)
  expect(ids()).toEqual([provider, `hua-${other.id}`])
  const edited = { ...record, format: 'anthropic', models: ['second'], secretRef: 'NEXT_KEY' }
  selector.replace(edited)
  expect((await ctx.llm.listModels(provider)).map(model => model.id)).toEqual(['second'])
  expect(() => { selector.replace({ ...edited, format: 'unknown' }) }).toThrow()
  expect(() => { selector.replace({ ...edited, secretRef: 'bad/ref' }) }).toThrow()
  expect(selector.list().find(item => item.id === record.id)).toEqual(edited)
  expect((await ctx.llm.listModels(provider)).map(model => model.id)).toEqual(['second'])
  selector.replace({ ...edited, enabled: false })
  expect(ids()).toEqual([`hua-${other.id}`])
  selector.replace({ ...record, format: 'google' })
  expect(ids()).toContain(provider)
  remove()
  expect(ids()).toEqual([`hua-${other.id}`])
  await plugin.dispose()
  expect(ids()).toEqual([])
  expect(selector.list()).toEqual([])
})

it('replays registered connections when pi-ai remounts and clears all handles', async () => {
  const { ctx, selector } = await host()
  const adapter = ctx.plugin(PiAi, { providers: {} })
  await adapter
  selector.register(llm())
  await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
  await adapter.dispose()
  expect(ctx.llm.listProviders()).toEqual([])
  await ctx.plugin(PiAi, { providers: {} })
  await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
  selector.clear()
  expect(ctx.llm.listProviders()).toEqual([])
})

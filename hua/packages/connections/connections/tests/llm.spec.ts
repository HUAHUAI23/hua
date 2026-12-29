import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { newConnectionId } from '@hua/ids'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'

function mockChatStream() {
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const chunk = {
      id: 'response', object: 'chat.completion.chunk', created: 0, model: 'first',
      choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  onTestFinished(() => { network.mockRestore() })
  return network
}

function llm(): connections.ConnectionInput {
  return {
    id: newConnectionId(), kind: 'llm', source: 'byok', upstream: 'Gateway', format: 'openai-compatible',
    baseUrl: 'https://gateway.example.test/v1', secretRef: 'TEST_KEY', models: ['first'],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }
}

async function host(credentials?: Pick<CredentialProvider, 'resolve' | 'set' | 'describe'>) {
  const ctx = new Context()
  const database = openTestDatabase()
  ctx.provide('huaDb', database.database)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  onTestFinished(() => { database.cleanup() })
  ctx.provide('credentials', credentials ?? { resolve: async () => ({ source: 'keychain', value: 'mock-key' }) })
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

it('blocks saved BYOK LLM streams while cloud is selected and restores the edited route on switch back', async () => {
  const secret = 'test-llm-key'
  const keys = new Map<string, string>()
  const resolve = vi.fn<CredentialProvider['resolve']>(async ref => {
    const value = keys.get(ref)
    return value === undefined ? undefined : { source: 'keychain', value }
  })
  const { ctx, plugin } = await host({
    resolve,
    async set(ref, value) { keys.set(ref, value) },
    async describe(ref) { return { configured: keys.has(ref), writable: true } },
  })
  await ctx.plugin(PiAi, { providers: {} })
  const { kind, source, upstream, format, baseUrl, models } = llm()
  const input = { kind, source, upstream, format, baseUrl, models }
  const remote: unknown = ctx.get('connectionsRemote')
  if (!(remote instanceof connections.ConnectionsRemoteController)) throw new Error('Missing connections controller')
  const { id } = await remote.upsert({ ...input, secret })
  const provider = `hua-${id}`
  const updatedUrl = new URL('edited/v1', baseUrl).href
  const network = mockChatStream()

  async function finishStream(): Promise<StreamChunk | undefined> {
    let last: StreamChunk | undefined
    for await (const chunk of ctx.llm.stream({
      provider, model: 'first', messages: [{ role: 'user', content: [{ type: 'text', text: 'Ping' }] }],
    })) last = chunk
    return last
  }
  async function expectBlocked() {
    const finish = await finishStream()
    expect(resolve).not.toHaveBeenCalled()
    expect(network).not.toHaveBeenCalled()
    expect(finish).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'HUA_GEN_CONNECTION_MISSING' } } })
    expect(ctx.llm.listProviders()).toEqual([])
  }
  expect(ctx.llm.listProviders()).toEqual([{ id: provider, name: upstream }])
  remote.setSourceFor('llm', 'cloud')
  await expectBlocked()

  await remote.upsert({ ...input, id, baseUrl: updatedUrl })
  await expectBlocked()

  await plugin.dispose()
  await ctx.plugin(connections)
  expect(ctx.connections.sourceFor('llm')).toBe('cloud')
  await expectBlocked()

  ctx.connections.setSourceFor('llm', 'byok')
  const finish = await finishStream()
  expect(finish).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(network).toHaveBeenCalledExactlyOnceWith(
    `${updatedUrl}/chat/completions`, expect.objectContaining({ method: 'POST' }),
  )
  expect(new Headers(network.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(`Bearer ${secret}`)
})

it('publishes every catalog model of the vendor when the connection lists none', async () => {
  const { ctx, selector } = await host()
  const record = { ...llm(), vendor: 'deepseek', baseUrl: 'https://api.deepseek.com', models: [] }
  selector.register(record)
  await ctx.plugin(PiAi, { providers: {} })
  const provider = `hua-${record.id}`
  await expect.poll(() => ctx.llm.listProviders().map(route => route.id)).toEqual([provider])
  expect((await ctx.llm.listModels(provider)).length).toBeGreaterThan(0)
  expect(() => { selector.register({ ...llm(), vendor: 'compatible', models: [] }) }).toThrow()
})

it('sends an image through an opted-in custom chat route and restores text input on removal', async () => {
  const { ctx, plugin } = await host({
    resolve: async () => ({ source: 'keychain', value: 'test-key' }),
    async set() {},
    async describe() { return { configured: true, writable: true } },
  })
  const dshHome = await mkdtemp(join(tmpdir(), 'hua-custom-chat-'))
  onTestFinished(() => rm(dshHome, { recursive: true, force: true }))
  const attachments = new LocalAttachmentStore(ctx, { dshHome })
  await ctx.plugin(PiAi, { providers: {} })
  const remote: unknown = ctx.get('connectionsRemote')
  if (!(remote instanceof connections.ConnectionsRemoteController)) throw new Error('Missing connections controller')
  const { kind, source, format } = llm()
  const input = {
    kind, source, format, upstream: 'Gateway', baseUrl: 'https://api.deepseek.com/v1',
    models: ['first', 'second', 'deepseek-v4-pro'],
  }
  const { id } = await remote.upsert({ ...input, secret: 'test-key' })
  const provider = `hua-${id}`
  const vision = () => connections.listVisionChatModels(ctx)
  expect(vision()).toEqual([])
  expect(remote.customChatModels({ id, upstream: input.upstream, models: input.models })).toEqual(['first', 'second'])
  const saved = await remote.upsert({ ...input, id, visionModels: ['first', 'deepseek-v4-pro', 'removed'] })
  expect(saved.visionModels).toEqual(['first'])
  await plugin.dispose()
  await ctx.plugin(connections)
  expect(vision()).toEqual([`${provider}/first`])
  const attachment = await attachments.saveImage({
    mediaType: 'image/png',
    data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  })
  const network = mockChatStream()
  const messages = [{ role: 'user' as const, content: [{ type: 'image' as const, attachment }] }]
  for await (const chunk of ctx.llm.stream({ provider, model: 'first', messages })) {
    if (chunk.type === 'finish') expect(chunk.reason).toMatchObject({ kind: 'stop' })
  }
  const body = network.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected a JSON chat request')
  expect(body).toContain('"type":"image_url"')
  expect(body).toMatch(/"url":"data:image\/[^;]+;base64,[A-Za-z0-9+/]+/u)
  const restored: unknown = ctx.get('connectionsRemote')
  if (!(restored instanceof connections.ConnectionsRemoteController)) throw new Error('Missing connections controller')
  await restored.upsert({ ...input, id })
  expect(vision()).toEqual([])
  expect((await ctx.llm.listModels(provider)).find(model => model.id === 'first')?.inputModalities).toEqual(['text'])
})

it('keeps the live vendor catalog and explicit model names on one route after restart', async () => {
  const { ctx, plugin } = await host()
  await ctx.plugin(PiAi, { providers: {} })
  const input = {
    ...llm(), vendor: 'deepseek', includeCatalog: true, chatModelNames: { first: 'Personal' },
    models: ['first', 'deepseek-v4-pro'], visionModels: ['first'],
  }
  ctx.connections.upsert(input)
  await plugin.dispose()
  await ctx.plugin(connections)
  const provider = `hua-${input.id}`
  const models = await ctx.llm.listModels(provider)
  expect(models.filter(model => model.id === 'deepseek-v4-pro')).toHaveLength(1)
  expect(models.length).toBeGreaterThan(input.models.length)
  expect(models.find(model => model.id === 'first')).toMatchObject({ name: 'Personal' })
  expect(connections.listVisionChatModels(ctx)).toContain(`${provider}/first`)
  expect(ctx.connections.list('llm')[0]).toMatchObject({ includeCatalog: true, models: input.models })
})

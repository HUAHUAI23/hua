import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import { newConnectionId } from '@hua/ids'
import { expect, it } from 'vitest'
import { FakeEntitlements } from '../src/index.ts'

it('keeps each paid source explicit even when only the other source supports the model', async () => {
  const ctx = new Context()
  const database = openTestDatabase()
  try {
    ctx.provide('huaDb', database.database)
    ctx.provide('entitlements', new FakeEntitlements())
    await ctx.plugin(connections)
    const service = ctx.connections
    const kinds = ['llm', 'image', 'video', 'audio'] as const
    const sources = () => kinds.map(kind => service.sourceFor(kind))
    const expectMissing = (select: () => void): void => {
      expect(select).toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))
    }
    expect(sources()).toEqual(['byok', 'byok', 'byok', 'byok'])
    for (const kind of kinds) {
      const model = kind + '-model'
      const connection = {
        id: newConnectionId(), kind, upstream: 'test', format: 'openai-compatible',
        baseUrl: 'https://example.test', models: [model], weight: 1, enabled: true,
        health: 'healthy', healthScore: 1,
      } satisfies Omit<connections.ConnectionInput, 'source'>
      const remove = service.selector.register({ ...connection, source: 'byok', secretRef: 'TEST_KEY' })
      expect(service.resolveSource(kind, model)).toBe('byok')
      service.setSourceFor(kind, 'cloud')
      service.setSourceFor(kind, 'cloud')
      expect(sources()).toEqual(kinds.map(other => other === kind ? 'cloud' : 'byok'))
      expectMissing(() => service.resolveSource(kind, model))
      expectMissing(() => service.select({ kind, model, source: 'cloud' }))
      expect(service.sourceFor(kind)).toBe('cloud')
      remove()
      service.setSourceFor(kind, 'byok')
      if (kind !== 'audio') {
        service.selector.register({ ...connection, source: 'cloud' })
        expect(service.select({ kind, model, source: 'cloud' }).id).toBe(connection.id)
        expectMissing(() => service.resolveSource(kind, model))
        expectMissing(() => service.select({ kind, model, source: 'byok' }))
        expect(service.sourceFor(kind)).toBe('byok')
      }
    }
  } finally {
    await ctx.fiber.dispose()
    database.cleanup()
  }
})

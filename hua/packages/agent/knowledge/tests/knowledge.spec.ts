import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { isUuidV7 } from '@hua/ids'
import * as plugin from '@hua/knowledge'
import { expect, it, onTestFinished } from 'vitest'

async function mount(database: HuaDatabase, maxEntriesPerCollection = 128) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(plugin, { maxEntriesPerCollection })
  return ctx
}

async function fixture(limit?: number) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = await mount(database, limit)
  const collection = ctx.knowledge.createCollection(' 场景 ')
  return { ctx, database, path, service: ctx.knowledge, collection, collectionId: collection.id }
}

it('deduplicates normalized files and snippets and persists same-source revisions across restart', async () => {
  const { ctx, database, path, service, collection, collectionId } = await fixture()
  expect(isUuidV7(collectionId)).toBe(true)
  expect(service.createCollection('场景')).toEqual(collection)
  const input = { collectionId, kind: 'file', name: '山.MD', text: '\uFEFF# 山\r\n薄雾' } as const
  const { entryId, status } = service.importEntry(input)
  expect(status).toBe('created')
  expect(isUuidV7(entryId)).toBe(true)
  expect(service.importEntry({ ...input, kind: 'text', name: '山景', text: '# 山\n薄雾' })).toEqual({ entryId, status: 'unchanged' })
  expect(service.importEntry({ ...input, text: '雪山' })).toEqual({ entryId, status: 'updated' })
  await ctx.fiber.dispose()
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
  onTestFinished(() => { reopened.close() })
  const next = await mount(reopened)
  expect(next.knowledge.listCollections()).toEqual([collection])
  expect(next.knowledge.importEntry({ ...input, text: '雪山' })).toEqual({ entryId, status: 'unchanged' })
  expect(reopened.read(db => db.all('SELECT entity_type, entity_id, rev FROM cloud_outbox ORDER BY rowid'))).toEqual([
    { entity_type: 'knowledge_collection', entity_id: collectionId, rev: 1 },
    { entity_type: 'knowledge_entry', entity_id: entryId, rev: 1 },
    { entity_type: 'knowledge_entry', entity_id: entryId, rev: 2 },
  ])
})

it('rejects conflicting updates and new sources beyond capacity without losing existing entries', async () => {
  const { service, collectionId, database } = await fixture(2)
  const first = { collectionId, kind: 'text', name: '甲', text: '松树' } as const
  service.importEntry(first)
  service.importEntry({ ...first, name: '乙.txt', kind: 'file', text: '柏树' })
  expect(() => service.importEntry({ ...first, text: '柏树' })).toThrow(expect.objectContaining({ code: 'HUA_KNOWLEDGE_CONFLICT' }))
  expect(() => service.importEntry({ ...first, name: '丙', text: '竹林' })).toThrow(expect.objectContaining({ code: 'HUA_KNOWLEDGE_LIMIT' }))
  expect(service.importEntry(first).status).toBe('unchanged')
  expect(service.importEntry({ ...first, text: '竹林' }).status).toBe('updated')
  expect(database.read(db => db.all('SELECT id FROM cloud_outbox'))).toHaveLength(4)
})

it('rejects paths, binary data, blank and oversized text before writing', async () => {
  const { service, collectionId, database } = await fixture()
  for (const [name, text] of [['../a.md', 'a'], ['a.pdf', '正文'], ['a.txt', '\0'], ['b.md', '  '], ['c.txt', '云'.repeat(22000)]] as const) {
    expect(() => service.importEntry({ collectionId, kind: 'file', name, text })).toThrow(plugin.KnowledgeError)
  }
  expect(database.read(db => db.all('SELECT id FROM knowledge_entries'))).toEqual([])
})

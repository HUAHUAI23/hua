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

it('ranks distinct body and title matches within the requested collection', async () => {
  const { service, collectionId } = await fixture()
  const other = service.createCollection('其他').id
  const add = (name: string, text: string, id = collectionId) =>
    service.importEntry({ collectionId: id, kind: 'text', name, text }).entryId
  const weaker = add('草稿', 'snow')
  const stronger = add('Snow 山谷', '前文 '.repeat(400) + 'SNOW 山谷 夜景')
  add('snow 山谷', 'snow 山谷', other)
  add('无关', '柏树')
  const request = { collectionId, query: 'snow 山谷 snow', topK: 2, maxTokens: 100 }
  const hits = service.search(request)
  expect(hits.map(hit => hit.entryId)).toEqual([stronger, weaker])
  expect(hits[0]?.text).toBe('SNOW 山谷 夜景')
  expect(service.search({ ...request, topK: 1 })).toEqual(hits.slice(0, 1))
  expect(service.search({ ...request, query: '"*()' })).toEqual([])
})

it('shares one byte-based token budget across ranked excerpts and clips at Unicode boundaries', async () => {
  const { service, collectionId } = await fixture()
  const add = (name: string, text: string) => service.importEntry({ collectionId, kind: 'text', name, text })
  add('主景 雪', '雪景')
  add('远景', '雪🌨天气')
  const request = { collectionId, query: '雪', topK: 2, maxTokens: 12 }
  const hits = service.search(request)
  expect(hits.map(hit => [hit.text, hit.tokenCount])).toEqual([['雪景', 6], ['雪', 3]])
  expect(hits.reduce((sum, hit) => sum + hit.tokenCount, 0)).toBeLessThanOrEqual(request.maxTokens)
  expect(service.search({ ...request, maxTokens: 2 })).toEqual([])
  expect(service.search({ ...request, maxTokens: 0 })).toEqual([])
  expect(() => service.search({ ...request, maxTokens: -1 })).toThrow(plugin.KnowledgeError)
})

it('returns updated text and skips entries tombstoned by a syncable write', async () => {
  const { service, collectionId, database } = await fixture()
  const input = { collectionId, kind: 'text', name: '片段', text: '旧稿' } as const
  const { entryId } = service.importEntry(input)
  service.importEntry({ ...input, text: '新稿' })
  const request = { collectionId, query: '新稿', topK: 1, maxTokens: 24 }
  expect(service.search({ ...request, query: '旧稿' })).toEqual([])
  expect(service.search(request)[0]?.entryId).toBe(entryId)
  database.transaction(db => {
    db.writeSyncable('knowledge_entries', { id: entryId, deleted: true })
  })
  expect(service.search(request)).toEqual([])
})

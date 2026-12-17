import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase, type HuaDb, type SqliteSession, type SyncableRow } from '@hua/db'
import * as documents from '@hua/documents'
import { newDocumentId, newDocumentVersionId } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { documentsContract } from './contract.ts'

describe('persistent Documents service contract', () => {
  documentsContract(async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', database)
    await ctx.plugin(documents)
    return ctx.documents
  })
})

async function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const plugin = ctx.plugin(documents)
  await plugin
  const document = {
    id: newDocumentId(), scope_kind: 'project', scope_id: newProjectId(),
    kind: 'script', title: '初稿', current_version: 1,
  }
  const first = {
    id: newDocumentVersionId(), document_id: document.id, version: 1,
    content: '开场', author: 'person', basis_refs_json: '[]',
  }
  database.transaction(db => {
    db.writeSyncable('documents', document)
    db.writeSyncable('document_versions', first)
  })
  const write = (table: string, row: SyncableRow) => () => {
    database.transaction(db => { db.writeSyncable(table, row) })
  }
  return { database, path, plugin, ctx, document, first, write }
}

function outbox(database: HuaDb) {
  return database.read(db => db.all('SELECT entity_type, entity_id, rev, op FROM cloud_outbox ORDER BY rowid'))
}

it('backs up each version separately from the document pointer and retains both across reopen', async () => {
  const { database, path, plugin, document, first } = await fixture()
  const second = {
    ...first, id: newDocumentVersionId(), version: 2, author: 'agent', content: '第二幕',
    basis_refs_json: JSON.stringify([{ documentId: newDocumentId(), version: 3 }]),
  }
  database.transaction(db => {
    db.writeSyncable('documents', { id: document.id, current_version: 2 })
    db.writeSyncable('document_versions', second)
  })
  const device = database.deviceId
  await plugin.dispose()
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('documents', documents.DOCUMENT_MIGRATIONS)
  const common = { deleted_at: null, origin_device_id: device }
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'documents'")).toEqual([{ version: 1 }])
    const current = db.get('SELECT * FROM documents')
    const versions = db.all('SELECT * FROM document_versions ORDER BY version')
    for (const row of [current, ...versions]) {
      expect(row?.created_at).toBeTypeOf('number')
      expect(row?.updated_at).toBeTypeOf('number')
    }
    expect(current).toMatchObject({ ...document, ...common, rev: 2, current_version: 2 })
    expect(versions).toMatchObject([
      { ...first, ...common, rev: 1 }, { ...second, ...common, rev: 1 },
    ])
  })
  expect(outbox(reopened)).toEqual([
    { entity_type: 'document', entity_id: document.id, rev: 1, op: 'upsert' },
    { entity_type: 'document_version', entity_id: first.id, rev: 1, op: 'upsert' },
    { entity_type: 'document', entity_id: document.id, rev: 2, op: 'upsert' },
    { entity_type: 'document_version', entity_id: second.id, rev: 1, op: 'upsert' },
  ])
})

it('records tombstones and releases both backup registrations and the migration on unload', async () => {
  const { database, plugin, document, first, write } = await fixture()
  database.transaction(db => {
    db.writeSyncable('document_versions', { id: first.id, deleted: true })
    db.writeSyncable('documents', { id: document.id, deleted: true })
  })
  expect(outbox(database).slice(2)).toEqual([
    { entity_type: 'document_version', entity_id: first.id, rev: 2, op: 'delete' },
    { entity_type: 'document', entity_id: document.id, rev: 2, op: 'delete' },
  ])
  await plugin.dispose()
  database.registerMigrations('documents', documents.DOCUMENT_MIGRATIONS)()
  for (const table of ['documents', 'document_versions']) {
    const row = database.read(db => db.get(`SELECT deleted_at, rev FROM ${table}`))
    expect(row?.deleted_at).toBeTypeOf('number')
    expect(row?.rev).toBe(2)
    expect(write(table, { id: newDocumentId() }))
      .toThrow(expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' }))
  }
})

it('rolls back the pointer, new version and outbox together on an incomplete or rejected save', async () => {
  const { database, document, first, write } = await fixture()
  const before = outbox(database)
  const pointer = { id: document.id, current_version: 2 }
  expect(write('documents', pointer)).toThrow(/FOREIGN KEY/)
  expect(() => {
    database.transaction(db => {
      db.writeSyncable('documents', pointer)
      db.writeSyncable('document_versions', { ...first, id: newDocumentVersionId(), version: 2 })
      db.writeSyncable('document_versions', { ...first, id: newDocumentVersionId(), version: 2 })
    })
  }).toThrow(/UNIQUE/)
  expect(database.read(db => db.get('SELECT current_version, rev FROM documents'))).toEqual({ current_version: 1, rev: 1 })
  expect(database.read(db => db.all('SELECT id FROM document_versions'))).toEqual([{ id: first.id }])
  expect(outbox(database)).toEqual(before)
})

it('rejects invalid identities, kinds, authors, version numbers, basis arrays and orphan versions', async () => {
  const { document, first, write } = await fixture()
  for (const patch of [{ id: 'bad' }, { kind: 'other' }, { scope_kind: 'other' }, { current_version: 0 }]) {
    expect(write('documents', { ...document, ...patch })).toThrow(/CHECK/)
  }
  const next = { ...first, id: newDocumentVersionId(), version: 2 }
  for (const patch of [{ id: 'bad' }, { author: 'other' }, { version: 0 }, { basis_refs_json: '{}' }, { basis_refs_json: '[' }]) {
    expect(write('document_versions', { ...next, ...patch })).toThrow(/CHECK/)
  }
  expect(write('document_versions', { ...next, document_id: newDocumentId() }))
    .toThrow(/FOREIGN KEY/)
})

it('provides a persistent Documents service with atomic updates and domain events', async () => {
  const { plugin, ctx, document, first } = await fixture()
  const events: unknown[] = []
  ctx.on('hua/documents/updated', version => { events.push(version) })
  const service = ctx.documents
  const id = document.id as import('@hua/documents').DocumentId
  expect(service.read(id)).toMatchObject({ documentId: id, version: 1, content: first.content })
  const saved = service.save(id, '持久化第二版', { expectedVersion: 1, author: 'agent' })
  expect(saved).toMatchObject({ documentId: id, version: 2, content: '持久化第二版' })
  expect(() => service.save(id, '冲突', { expectedVersion: 1, author: 'agent' }))
    .toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 2 }))
  const restored = service.restoreVersion(id, 1, { expectedVersion: 2, author: 'system' })
  expect(restored).toMatchObject({ documentId: id, version: 3, content: first.content })
  expect(service.history(id).map(item => item.version)).toEqual([3, 2, 1])
  expect(events.map(event => (event as { version: number }).version)).toEqual([2, 3])
  await plugin.dispose()
})


it('returns committed results when document update listeners throw', async () => {
  const { plugin, ctx } = await fixture()
  let notifications = 0
  ctx.on('hua/documents/updated', () => {
    notifications++
    throw new Error('listener failed')
  })
  const service = ctx.documents
  const created = service.create(
    { kind: 'project', id: newProjectId() },
    { kind: 'script', title: '草稿', content: '第一版', author: 'person' },
  )
  expect(service.read(created.id)).toMatchObject({ version: 1, content: '第一版' })
  const saved = service.save(created.id, '第二版', { expectedVersion: 1, author: 'agent' })
  expect(saved).toMatchObject({ version: 2, content: '第二版' })
  expect(service.read(created.id)).toMatchObject(saved)
  expect(service.restoreVersion(created.id, 1, { expectedVersion: 2, author: 'system' }))
    .toMatchObject({ version: 3, content: '第一版' })
  expect(service.read(created.id)).toMatchObject({ version: 3, content: '第一版' })
  expect(service.history(created.id).map(item => item.version)).toEqual([3, 2, 1])
  expect(() => service.save(created.id, '冲突', { expectedVersion: 2, author: 'agent' }))
    .toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 3 }))
  expect(notifications).toBe(3)
  await plugin.dispose()
})

it('reads document history metadata without selecting version content', async () => {
  const { database, plugin, ctx } = await fixture()
  const created = ctx.documents.create(
    { kind: 'project', id: newProjectId() },
    { kind: 'script', title: '草稿', content: '正文第一版', author: 'person' },
  )
  ctx.documents.save(created.id, '正文第二版', { expectedVersion: 1, author: 'agent' })
  ctx.documents.save(created.id, '正文第三版', { expectedVersion: 2, author: 'agent' })
  let historyQuery = ''
  let selectedRows: Record<string, unknown>[] = []
  const originalRead = database.read.bind(database)
  database.read = <T>(callback: (session: SqliteSession) => T): T => originalRead(session => callback({
    ...session,
    all(sql, parameters) {
      const rows = session.all(sql, parameters)
      if (sql.includes('FROM document_versions')) {
        historyQuery = sql
        selectedRows = rows
      }
      return rows
    },
  }))
  expect(ctx.documents.history(created.id)).toHaveLength(3)
  expect(historyQuery).toContain('SELECT id, document_id, version, author, basis_refs_json, created_at')
  expect(historyQuery).not.toMatch(/SELECT\s+\*/i)
  expect(selectedRows).toHaveLength(3)
  expect(selectedRows.every(row => !Object.hasOwn(row, 'content'))).toBe(true)
  await plugin.dispose()
})

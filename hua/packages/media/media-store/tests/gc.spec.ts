import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import * as Media from '../src/index.ts'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HuaDatabase } from '@hua/db'
import { createTestEnvironment } from '@hua/test-support'
import fc from 'fast-check'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../src/index.ts'
import { MediaGc } from '../src/gc.ts'
import { Store } from '../src/store.ts'

const day = 86400000
const upload = { purpose: 'upload' } as const
const canvas = { kind: 'canvas', id: 'node', role: 'source' }
const task = { kind: 'task', id: 'job', role: 'source' }

async function fixture(config = Config({})) {
  const env = await createTestEnvironment()
  const { home, database, databasePath } = env
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(async () => {
    clock.mockRestore()
    await env.cleanup()
  })
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  const restored = vi.fn()
  const events = { trashed: vi.fn(), purged: vi.fn(), failed: vi.fn() }
  const connect = (db: HuaDatabase) => {
    db.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
    db.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
    const store = new Store(db, home, config, undefined, undefined, restored)
    store.registerOwnerKind('canvas', 'backup')
    store.registerOwnerKind('task', 'local')
    return store
  }
  const store = connect(database)
  const gc = new MediaGc(store, events)
  const file = join(home, 'input.png')
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  await writeFile(file, bytes)
  const { id, sha256 } = await store.importFile(file, upload)
  const path = store.pathFor(id)
  const row = () => database.read(db => db.get('SELECT status,deleted_at,rev FROM media_objects WHERE id=?', [id]))
  const advance = (ms: number) => { now += ms; return now }
  const acknowledge = () => database.transaction(db => db.run(
    "DELETE FROM cloud_outbox WHERE entity_type='media_object' AND entity_id=? AND op='delete'", [id]))
  return { id, sha256, home, file, bytes, path, database, databasePath, connect, store, gc, events, restored, row, advance, acknowledge }
}

it('starts the grace window at last release and restores the tombstone and owner together', async () => {
  const { id, store, database, gc, events, restored, row, advance, path, bytes, file } = await fixture()
  store.ref(id, task)
  store.ref(id, canvas)
  store.unref(id, canvas)
  advance(9 * day)
  store.unref(id, task)
  advance(7 * day - 1)
  await gc.batch()
  expect(row()?.status).toBe('ready')
  const deletedAt = advance(1)
  await gc.batch()
  expect(row()).toEqual({ status: 'trashed', deleted_at: deletedAt, rev: 2 })
  expect(events.trashed).toHaveBeenCalledExactlyOnceWith(id, deletedAt)
  expect(store.get(id)).toBeUndefined()
  expect(() => { store.ref(id, canvas) }).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  expect(await readFile(path)).toEqual(bytes)
  advance(30 * day - 1)
  expect(store.restore(id, canvas).status).toBe('ready')
  expect(row()).toEqual({ status: 'ready', deleted_at: null, rev: 3 })
  expect(restored).toHaveBeenCalledExactlyOnceWith(id)
  expect(database.read(db => db.all('SELECT deleted_at FROM media_refs'))).toEqual([{ deleted_at: null }])
  expect(database.read(db => db.all('SELECT op FROM cloud_outbox WHERE entity_id=? ORDER BY rev', [id])))
    .toEqual([{ op: 'upsert' }, { op: 'delete' }, { op: 'upsert' }])
  store.unref(id, canvas)
  advance(7 * day)
  await gc.batch()
  expect((await store.importFile(file, upload)).id).toBe(id)
  expect(restored).toHaveBeenCalledTimes(2)
  await gc.batch()
  expect(row()?.status).toBe('ready')
})

it.each(['database', 'notifications'])('skips pending restore events after closing %s', async target => {
  const { id, store, database, gc, restored, advance } = await fixture()
  advance(7 * day)
  await gc.batch()
  database.transaction(db => store.restore(id, canvas, db))
  if (target === 'database') database.close()
  else store.stopNotifications()
  await Promise.resolve()
  expect(restored).not.toHaveBeenCalled()
})

it('waits for the delete revision to leave the outbox, then releases the digest after unlink', async () => {
  const { id, sha256, store, file, path, gc, events, row, advance, acknowledge } = await fixture()
  const deletedAt = advance(7 * day)
  await gc.batch()
  advance(30 * day)
  expect(() => store.restore(id, task)).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  await gc.batch()
  expect(row()?.status).toBe('trashed')
  expect(existsSync(path)).toBe(true)
  expect(acknowledge().changes).toBe(1)
  await Promise.all([gc.batch(), gc.batch()])
  expect(row()).toEqual({ status: 'purged', deleted_at: deletedAt, rev: 2 })
  expect(events.purged).toHaveBeenCalledExactlyOnceWith(id, sha256)
  expect(existsSync(path)).toBe(false)
  const fresh = await store.importFile(file, { ...upload, owner: task })
  expect(fresh.id).not.toBe(id)
  await gc.recover()
  expect(store.get(fresh.id)).toEqual(fresh)
})

it('leaves a failed unlink in purging, rejects owners and resumes after a restart', async () => {
  const { id, store, path, file, gc, events, row, advance, acknowledge, bytes } = await fixture(Config({ gcBatchSize: 1 }))
  advance(7 * day)
  await gc.batch()
  advance(30 * day)
  acknowledge()
  await unlink(path)
  await mkdir(path)
  await gc.batch()
  expect(events.failed).toHaveBeenCalledExactlyOnceWith(id)
  expect(events.purged).not.toHaveBeenCalled()
  expect(row()?.status).toBe('purging')
  expect(() => { store.ref(id, task) }).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  expect(() => store.restore(id, canvas)).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  await expect(store.importFile(file, upload)).rejects.toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  await writeFile(file, await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer())
  const other = await store.importFile(file, upload)
  advance(7 * day)
  await gc.batch()
  expect(events.trashed).toHaveBeenLastCalledWith(other.id, Date.now())
  await rmdir(path)
  await writeFile(path, bytes)
  await new MediaGc(store, events).recover()
  expect(existsSync(path)).toBe(false)
  expect(row()?.status).toBe('purged')
  expect(events.purged).toHaveBeenCalledOnce()
})

it('retries a committed purge under a single write lock', async () => {
  const { database, gc, id, sha256, events, path } = await fixture()
  database.transaction(db => db.run("UPDATE media_objects SET status='purging' WHERE id=?", [id]))
  const writes = vi.spyOn(database, 'transaction')
  await gc.batch()
  expect(writes).toHaveBeenCalledOnce()
  expect(events.purged).toHaveBeenCalledExactlyOnceWith(id, sha256)
  expect(existsSync(path)).toBe(false)
})

it('resumes a crash after unlink and limits both transitions to the configured batch size', async () => {
  const { database, store, file, gc, events, advance } = await fixture(Config({
    gcBatchSize: 1, unreferencedRetentionMs: 10, trashRetentionMs: 20,
  }))
  await writeFile(file, await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer())
  await store.importFile(file, upload)
  advance(10)
  await gc.batch()
  expect(events.trashed).toHaveBeenCalledOnce()
  await gc.batch()
  expect(events.trashed).toHaveBeenCalledTimes(2)
  database.transaction(db => db.run("DELETE FROM cloud_outbox WHERE op='delete'"))
  advance(19)
  await gc.batch()
  expect(events.purged).not.toHaveBeenCalled()
  advance(1)
  await gc.batch()
  expect(events.purged).toHaveBeenCalledOnce()
  const remaining = database.transaction(db => db.get(
    "UPDATE media_objects SET status='purging' WHERE status='trashed' RETURNING sha256"))
  const hash = String(remaining?.sha256)
  await unlink(join(store.home, 'media', hash.slice(0, 2), hash.slice(2, 4), hash + '.png'))
  await gc.recover()
  await gc.recover()
  expect(events.purged).toHaveBeenCalledTimes(2)
  expect(events.failed).not.toHaveBeenCalled()
})

it.each([canvas, task])('rechecks a $kind owner committed through another SQLite connection after selection', async owner => {
  const { id, gc, home, databasePath, connect, events, row, advance, path } = await fixture()
  const writer = HuaDatabase.open({ path: databasePath, backupDirectory: join(home, 'backup'),
    busyTimeoutMs: 5000, backupCheckIntervalMs: 60000, backupRetention: 1 })
  try {
    const peer = connect(writer)
    advance(7 * day)
    const collecting = gc.batch()
    peer.ref(id, owner)
    await collecting
    expect(row()?.status).toBe('ready')
    expect(events.trashed).not.toHaveBeenCalled()
    expect(existsSync(path)).toBe(true)
    peer.unref(id, owner)
    advance(7 * day)
    await gc.batch()
    expect(row()?.status).toBe('trashed')
    expect(() => { peer.ref(id, owner) }).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  } finally {
    writer.close()
  }
})

it('protects any live owner across arbitrary reference histories, stale timers and interrupted purges', async () => {
  const { id, store, database, gc, events, row, path, bytes } = await fixture()
  const owners = [canvas, task, { ...canvas, id: 'two' }, { ...task, role: 'output' }]
  const operation = fc.record({ owner: fc.constantFrom(...owners), add: fc.boolean() })
  await fc.assert(fc.asyncProperty(fc.array(operation, { maxLength: 30 }), fc.constantFrom(...owners), async (ops, last) => {
    const live = new Set()
    for (const { owner, add } of ops) {
      if (add) {
        store.ref(id, owner)
        live.add(owner)
      } else {
        store.unref(id, owner)
        live.delete(owner)
      }
    }
    if (!live.size) store.ref(id, last)
    database.transaction(db => db.run('UPDATE media_local_state SET unreferenced_since=0'))
    await gc.batch()
    expect(row()?.status).toBe('ready')
    database.transaction(db => db.run("UPDATE media_objects SET status='trashed',deleted_at=0"))
    await gc.batch()
    expect(row()?.status).toBe('trashed')
    database.transaction(db => db.run("UPDATE media_objects SET status='purging'"))
    await gc.recover()
    expect(row()?.status).toBe('purging')
    expect(await readFile(path)).toEqual(bytes)
    database.transaction(db => db.run("UPDATE media_objects SET status='ready',deleted_at=NULL"))
    for (const owner of owners) store.unref(id, owner)
  }), { numRuns: 100 })
  expect(events.trashed).not.toHaveBeenCalled()
  expect(events.purged).not.toHaveBeenCalled()
  expect(events.failed).not.toHaveBeenCalled()
})

it('runs only while idle, emits committed lifecycle events and stops with the plugin', async () => {
  const env = await createTestEnvironment()
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', env.home)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  const trashed = vi.fn()
  const restored = vi.fn()
  const purged = vi.fn()
  const thumbnail = Promise.withResolvers<Media.DerivedEvent>()
  ctx.on('hua/media/derived', thumbnail.resolve)
  ctx.on('hua/media/trashed', trashed)
  ctx.on('hua/media/restored', restored)
  ctx.on('hua/media/purged', purged)
  ctx.provide('huaDb', env.database)
  // Startup recovery also reads thumbnails and would reset the idle clock during a GC tick.
  ctx.provide('appReady', { onReady: () => vi.fn() })
  const plugin = ctx.plugin(Media, { gcIdleMs: 100, unreferencedRetentionMs: 50, trashRetentionMs: 100 })
  await plugin.await()
  const store = ctx.mediaStore
  store.registerOwnerKind('task', 'local')
  const file = join(env.home, 'upload')
  await writeFile(file, await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer())
  const { id, sha256 } = await store.importFile(file, upload)
  await expect(thumbnail.promise).resolves.toMatchObject({ mediaId: id, kind: 'thumb', status: 'ready' })
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms)
    return setImmediate()
  }
  await advance(75)
  await ctx.mediaDerive.derive(id, { kind: 'thumb' })
  await advance(25)
  expect(trashed).not.toHaveBeenCalled()
  await advance(100)
  expect(trashed).toHaveBeenCalledExactlyOnceWith(id, Date.now())
  store.restore(id, task)
  expect(restored).toHaveBeenCalledExactlyOnceWith(id)
  store.unref(id, task)
  // Read the original between GC selecting the candidate and rechecking idle time.
  const collecting = advance(100)
  expect(store.get(id)).toBeDefined()
  await collecting
  expect(trashed).toHaveBeenCalledTimes(1)
  await advance(100)
  expect(trashed).toHaveBeenCalledTimes(2)
  expect(trashed).toHaveBeenNthCalledWith(2, id, Date.now())
  env.database.transaction(db => db.run("DELETE FROM cloud_outbox WHERE op='delete'"))
  await advance(100)
  expect(purged).toHaveBeenCalledExactlyOnceWith(id, sha256)
  await store.importFile(file, upload)
  await plugin.dispose()
  await advance(200)
  expect(trashed).toHaveBeenCalledTimes(2)
})

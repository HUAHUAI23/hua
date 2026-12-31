import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DATA_VERSION } from '../src/data-version.ts'
import { compileQuery, HuaDatabase, type ModuleMigration } from '../src/index.js'

interface TestSchema {
  assets: {
    id: string
    title: string
    created_at: number
    updated_at: number
    deleted_at: number | null
    rev: number
    origin_device_id: string
  }
}

describe('@hua/db', () => {
  let directory: string
  let database: HuaDatabase

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hua-db-test-'))
    database = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    database.registerMigrations('media', migrations)
  })

  afterEach(async () => {
    database.close()
    await rm(directory, { recursive: true, force: true })
  })

  it('stores the development version separately from module migrations and reopens the same data', () => {
    const id = database.deviceId
    database.close()
    database = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    expect(database.deviceId).toBe(id)
    expect(database.read(db => db.get("SELECT value FROM hua_meta WHERE key='data_version'")?.value)).toBe(String(DATA_VERSION))
  })

  it.each(['', 'bad', '0', String(DATA_VERSION + 1)])('refuses a mismatched version %j without updating it', value => {
    database.transaction(db => { db.run("UPDATE hua_meta SET value=? WHERE key='data_version'", [value]) })
    expect(() => HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups'))))
      .toThrow(expect.objectContaining({ code: Number(value) > DATA_VERSION ? 'HUA_DB_MODULE_TOO_NEW' : 'HUA_DB_DATA_INCOMPATIBLE' }))
    expect(database.read(db => db.get("SELECT value FROM hua_meta WHERE key='data_version'")?.value)).toBe(value)
  })

  it('compiles Kysely builders using SQLite syntax without executing them', () => {
    const compiled = compileQuery<TestSchema, { id: string }>((query) =>
      query.selectFrom('assets').select('id').where('rev', '=', 3),
    )

    expect(compiled.sql).toBe('select "id" from "assets" where "rev" = ?')
    expect(compiled.parameters).toEqual([3])
  })

  it('applies module migrations and reads with the dedicated read-only connection', () => {
    const rows = database.read((session) => session.all('SELECT name FROM sqlite_master WHERE name = ?', ['assets']))
    expect(rows[0]?.name).toBe('assets')
    expect(() => database.read((session) => session.run('INSERT INTO assets (id, title) VALUES (?, ?)', ['a', 'x'])))
      .toThrow()
  })

  it('persists the generated device identity across reopen', () => {
    const firstDeviceId = database.deviceId
    expect(firstDeviceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(firstDeviceId[14]).toBe('7')
    database.close()
    database = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    expect(database.deviceId).toBe(firstDeviceId)
  })

  it('keeps inactive module data and migration records while applying a registered module', () => {
    database.registerMigrations('plugin_beta', [{
      version: 1,
      up(session) { session.exec('CREATE TABLE beta_data (id TEXT PRIMARY KEY)') },
    }])
    database.close()

    const reopened = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    database = reopened
    try {
      reopened.registerMigrations('media', migrations)
      expect(reopened.read((session) => session.get('SELECT name FROM sqlite_master WHERE name = ?', ['beta_data'])?.name))
        .toBe('beta_data')
      expect(reopened.read((session) => session.get('SELECT version FROM hua_migrations WHERE module = ?', ['plugin_beta'])?.version))
        .toBe(1)
    } finally {
      reopened.close()
    }
  })

  it('applies registered backup writes with metadata and an atomic outbox row', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'first' }) })
    database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'changed' }) })

    const asset = database.read((session) => session.get('SELECT * FROM assets WHERE id = ?', ['asset-1']))
    expect(asset).toMatchObject({ title: 'changed', rev: 2, origin_device_id: database.deviceId })
    expect(asset?.created_at).toEqual(expect.any(Number))
    expect(asset?.updated_at).toEqual(expect.any(Number))
    const outbox = database.read((session) => session.all('SELECT id, rev, op FROM cloud_outbox ORDER BY rev'))
    expect(outbox).toHaveLength(2)
    expect(outbox.every((entry) => typeof entry.id === 'string' && /^[0-9a-f-]{36}$/.test(entry.id) && entry.id[14] === '7')).toBe(true)
  })

  it('writes a tombstone and delete outbox entry', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'first' }) })
    database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', deleted: true }) })

    const tombstone = database.read((session) => session.get('SELECT deleted_at, rev FROM assets WHERE id = ?', ['asset-1']))
    expect(tombstone?.rev).toBe(2)
    expect(typeof tombstone?.deleted_at).toBe('number')
    expect(database.read((session) => session.get('SELECT op FROM cloud_outbox ORDER BY rev DESC LIMIT 1'))?.op)
      .toBe('delete')
  })

  it('rejects writes to an unregistered backup table', () => {
    const error = capture(() => { database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'first' }) }) })
    expect(error).toMatchObject({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' })
  })

  it('rejects managed sync fields with a stable error code', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    const error = capture(() => {
      database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'first', updated_at: 1 }) })
    })
    expect(error).toMatchObject({ code: 'HUA_DB_SYNCABLE_FIELD_MANAGED' })
  })

  it('rejects a tombstone for a missing row with a stable error code', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    const error = capture(() => {
      database.transaction((session) => { session.writeSyncable('assets', { id: 'missing', deleted: true }) })
    })
    expect(error).toMatchObject({ code: 'HUA_DB_ROW_NOT_FOUND' })
  })

  it('supports null, blobs, RETURNING, empty results, and safe integer enforcement', () => {
    const payload = Uint8Array.from([1, 2, 3])
    database.transaction((session) => {
      session.run('INSERT INTO assets (id, title, created_at, updated_at, rev, origin_device_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id', ['blob-1', 'blob', 1, 1, 1, database.deviceId])
      expect(session.get('SELECT ? AS value', [null])?.value).toBe(null)
      expect(session.get('SELECT ? AS value', [payload])?.value).toEqual(payload)
      expect(session.all('SELECT id FROM assets WHERE id = ?', ['missing'])).toEqual([])
      expect(() => session.get('SELECT 9007199254740992 AS value')).toThrow()
    })
  })

  it('rejects nested transactions with a stable code', () => {
    expect(() => { database.transaction(() => { database.transaction(() => {}) }) })
      .toThrow(expect.objectContaining({ code: 'HUA_DB_NESTED_TRANSACTION' }))
  })

  it('rejects async callbacks and closes their transaction synchronously', () => {
    expect(() => database.transaction(async () => undefined))
      .toThrow(expect.objectContaining({ code: 'HUA_DB_ASYNC_CALLBACK' }))
    expect(database.read((session) => session.get('PRAGMA integrity_check')?.integrity_check)).toBe('ok')
  })

  it('rolls back a callback error without writing an outbox row', () => {
    expect(() => database.transaction((session) => {
      session.run('INSERT INTO assets (id, title, created_at, updated_at, rev, origin_device_id) VALUES (?, ?, ?, ?, ?, ?)', ['asset-1', 'first', 1, 1, 1, database.deviceId])
      throw new Error('abort')
    })).toThrow('abort')

    expect(database.read((session) => session.get('SELECT COUNT(*) AS count FROM assets')?.count)).toBe(0)
    expect(database.read((session) => session.get('SELECT COUNT(*) AS count FROM cloud_outbox')?.count)).toBe(0)
  })

  it('preserves the COMMIT error when SQLite has already ended the transaction', () => {
    expect(() => { database.transaction((session) => { session.exec('ROLLBACK') }) })
      .toThrow(/cannot commit/i)
  })

  it('rejects every session call after SQLite has ended the transaction', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    const count = () => database.read((session) => session.get('SELECT COUNT(*) AS count FROM assets')?.count)
    const ended: Error = expect.objectContaining({ code: 'HUA_DB_TRANSACTION_ENDED' }) as Error
    expect(() => {
      database.transaction((session) => {
        session.exec('ROLLBACK')
        expect(() => session.run('DELETE FROM assets')).toThrow(ended)
        expect(() => session.all('SELECT 1')).toThrow(ended)
        expect(() => session.get('SELECT 1')).toThrow(ended)
        expect(() => { session.exec('BEGIN') }).toThrow(ended)
        session.writeSyncable('assets', { id: 'asset-1', title: 'first' })
      })
    }).toThrow(ended)
    expect(count()).toBe(0)

    database.transaction((session) => { session.writeSyncable('assets', { id: 'asset-1', title: 'first' }) })
    expect(count()).toBe(1)
  })

  it('creates a checked VACUUM INTO backup', () => {
    const filename = database.backup()
    expect(filename).toMatch(/\.db$/)
    expect(database.read((session) => session.get('PRAGMA journal_mode')?.journal_mode)).toBe('wal')
  })

  it('rejects a registered module whose stored version is newer', () => {
    database.registerMigrations('versioned', [{ version: 1, up: () => undefined }, { version: 2, up: () => undefined }])
    database.close()
    database = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    const error = capture(() => database.registerMigrations('versioned', [{ version: 1, up: () => undefined }]))
    expect(error).toMatchObject({ code: 'HUA_DB_MODULE_TOO_NEW' })
  })

  it('takes one migration backup and keeps the previous backup for later modules', async () => {
    database.registerMigrations('plugin_beta', [{
      version: 1,
      up: (session) => { session.exec('CREATE TABLE beta_data (id TEXT PRIMARY KEY)') },
    }])
    const previousBackup = database.backup()
    database.close()
    database = HuaDatabase.open(config(join(directory, 'hua.db'), join(directory, 'backups')))
    database.registerMigrations('plugin_beta', [{
      version: 1,
      up: (session) => { session.exec('CREATE TABLE beta_data (id TEXT PRIMARY KEY)') },
    }, { version: 2, up: (session) => { session.exec('ALTER TABLE beta_data ADD COLUMN note TEXT') } }])
    database.registerMigrations('media', [
      migrations[0]!,
      { version: 2, up: (session) => { session.exec('ALTER TABLE assets ADD COLUMN note TEXT') } },
    ])

    const backups = await readdir(join(directory, 'backups'))
    expect(backups).toContain(basename(previousBackup))
    expect(backups).toHaveLength(2)
  })

  it('rolls back schema changes when a migration fails', async () => {
    database.close()
    const filename = join(directory, 'failed-migration.db')
    const failed = HuaDatabase.open(config(filename, join(directory, 'failed-migration-backups')))
    database = failed
    try {
      expect(() => failed.registerMigrations('broken', [{
        version: 1,
        up(session) {
          session.exec('CREATE TABLE incomplete (id TEXT PRIMARY KEY)')
          throw new Error('migration failed')
        },
      }])).toThrow('migration failed')
    } finally {
      failed.close()
    }

    const connection = new DatabaseSync(filename, { readOnly: true })
    try {
      expect(connection.prepare('SELECT name FROM sqlite_master WHERE name = ?').get('incomplete')).toBeUndefined()
      expect(connection.prepare('SELECT COUNT(*) AS count FROM hua_migrations WHERE module = ?').get('broken')?.count).toBe(0)
    } finally {
      connection.close()
    }
  })
})

const migrations: readonly ModuleMigration[] = [{
  version: 1,
  up(session) {
    session.exec(`CREATE TABLE assets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER,
      rev INTEGER NOT NULL,
      origin_device_id TEXT NOT NULL
    )`)
  },
}]

function config(path: string, backupDirectory: string) {
  return {
    path,
    backupDirectory,
    backupRetention: 7,
    busyTimeoutMs: 5_000,
    backupCheckIntervalMs: 60_000,
  }
}

function capture(operation: () => void): unknown {
  try {
    operation()
  } catch (error) {
    return error
  }
  return undefined
}

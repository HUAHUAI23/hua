import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compileQuery, HuaDatabase, type ModuleMigration } from '../src/index.js'

interface TestSchema {
  assets: {
    id: string
    rev: number
  }
}

describe('@hua/db', () => {
  let directory: string
  let database: HuaDatabase

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hua-db-test-'))
    database = await HuaDatabase.open({
      filename: join(directory, 'hua.db'),
      backupDirectory: join(directory, 'backups'),
    }, migrations)
  })

  afterEach(async () => {
    database.close()
    await rm(directory, { recursive: true, force: true })
  })

  it('compiles Kysely builders using SQLite syntax without executing them', () => {
    const compiled = compileQuery<TestSchema, { id: string }>((query) =>
      query.selectFrom('assets').select('id').where('rev', '=', 3),
    )

    expect(compiled.sql).toBe('select "id" from "assets" where "rev" = ?')
    expect(compiled.parameters).toEqual([3])
  })

  it('applies migrations and reads with the dedicated read-only connection', () => {
    const rows = database.read<{ name: string }>({
      sql: 'SELECT name FROM sqlite_master WHERE name = ?',
      parameters: ['assets'],
    })
    expect(rows[0]?.name).toBe('assets')
    expect(() => database.read({
      sql: 'INSERT INTO assets (id, rev) VALUES (?, ?)',
      parameters: ['a', 1],
    })).toThrow()
  })

  it('commits syncable writes and outbox entries atomically', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    database.writeSyncable({
      table: 'assets',
      entityId: 'asset-1',
      rev: 1,
      operation: 'upsert',
      write: (session) => session.run('INSERT INTO assets (id, rev) VALUES (?, ?)', ['asset-1', 1]),
    })

    expect(database.read<{ count: number }>({ sql: 'SELECT COUNT(*) AS count FROM cloud_outbox', parameters: [] })[0]?.count).toBe(1)
  })

  it('supports null, blobs, RETURNING, empty results, and safe integer enforcement', () => {
    const payload = Uint8Array.from([1, 2, 3])
    database.transaction((session) => {
      session.run('INSERT INTO assets (id, rev) VALUES (?, ?) RETURNING id', ['blob-1', 1])
      expect(session.get('SELECT ? AS value', [null])?.value).toBe(null)
      expect(session.get('SELECT ? AS value', [payload])?.value).toEqual(payload)
      expect(session.all('SELECT id FROM assets WHERE id = ?', ['missing'])).toEqual([])
      expect(() => session.get('SELECT 9007199254740992 AS value')).toThrow()
    })
  })

  it('rejects nested transactions', () => {
    expect(() => database.transaction(() => database.transaction(() => undefined)))
      .toThrow('Nested database transactions are not supported')
  })

  it('rolls back the row and outbox when a syncable write fails', () => {
    database.registerBackupTable({ table: 'assets', entityType: 'asset' })
    expect(() => database.writeSyncable({
      table: 'assets',
      entityId: 'asset-1',
      rev: 1,
      operation: 'upsert',
      write: (session) => {
        session.run('INSERT INTO assets (id, rev) VALUES (?, ?)', ['asset-1', 1])
        throw new Error('abort')
      },
    })).toThrow('abort')

    expect(database.read<{ count: number }>({ sql: 'SELECT COUNT(*) AS count FROM assets', parameters: [] })[0]?.count).toBe(0)
    expect(database.read<{ count: number }>({ sql: 'SELECT COUNT(*) AS count FROM cloud_outbox', parameters: [] })[0]?.count).toBe(0)
  })

  it('creates a checked VACUUM INTO backup', async () => {
    const filename = await database.backup()
    const result = database.read<{ journal_mode: string }>({ sql: 'PRAGMA journal_mode', parameters: [] })
    expect(filename).toMatch(/\.db$/)
    expect(result[0]?.journal_mode).toBe('wal')
  })

  it('rejects a database whose module version is newer than the supplied migrations', async () => {
    const filename = join(directory, 'newer.db')
    const newer = await HuaDatabase.open({ filename, backupDirectory: join(directory, 'newer-backups') }, [
      ...migrations,
      { module: 'media', version: 2, up: () => undefined },
    ])
    newer.close()

    await expect(HuaDatabase.open({ filename, backupDirectory: join(directory, 'newer-backups') }, migrations))
      .rejects.toThrow('newer than supported')
  })

  it('rolls back schema changes when a migration fails', async () => {
    const filename = join(directory, 'failed-migration.db')
    await expect(HuaDatabase.open({
      filename,
      backupDirectory: join(directory, 'failed-migration-backups'),
    }, [{
      module: 'broken',
      version: 1,
      up(session) {
        session.exec('CREATE TABLE incomplete (id TEXT PRIMARY KEY)')
        throw new Error('migration failed')
      },
    }])).rejects.toThrow('migration failed')

    const connection = new DatabaseSync(filename, { readOnly: true })
    try {
      const table = connection.prepare('SELECT name FROM sqlite_master WHERE name = ?').get('incomplete')
      const applied = connection.prepare('SELECT COUNT(*) AS count FROM hua_migrations WHERE module = ?').get('broken')
      expect(table).toBeUndefined()
      expect(applied?.count).toBe(0)
    } finally {
      connection.close()
    }
  })
})

const migrations: readonly ModuleMigration[] = [
  {
    module: 'media',
    version: 1,
    up(session) {
      session.exec('CREATE TABLE assets (id TEXT PRIMARY KEY, rev INTEGER NOT NULL)')
    },
  },
]

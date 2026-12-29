import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HuaDatabase, HuaDbError, migrateAll, needsUpgrade, upgradeDatabase, type ModuleMigrations } from '../src/index.js'

const DAY = 24 * 60 * 60 * 1_000
const RETENTION = { count: 2, maxAgeMs: 30 * DAY }
const MODULES = ['alpha', 'beta', 'gamma'] as const

/** Modules at version 1, as shipped by the previous application version. */
const previous: readonly ModuleMigrations[] = MODULES.map((module) => ({
  module,
  migrations: [{
    version: 1,
    up(session) {
      session.exec(`CREATE TABLE ${module}_data (id TEXT PRIMARY KEY)`)
      session.run(`INSERT INTO ${module}_data (id) VALUES (?)`, [`${module}-1`])
    },
  }],
}))

/** The next application version: every module gains versions 2 and 3; `failing` throws in version 3. */
function next(failing?: string): readonly ModuleMigrations[] {
  return previous.map(({ module, migrations }) => ({
    module,
    migrations: [...migrations, {
      version: 2,
      up(session) { session.exec(`ALTER TABLE ${module}_data ADD COLUMN note TEXT`) },
    }, {
      version: 3,
      up(session) {
        session.run(`UPDATE ${module}_data SET note = 'migrated'`)
        if (module === failing) throw new Error('injected failure')
      },
    }],
  }))
}

/** A module that catches an `OR ROLLBACK` conflict on `alpha_data`, which has already ended the transaction. */
function conflicting(writesAfterwards: boolean): ModuleMigrations {
  return { module: 'bad', migrations: [{
    version: 1,
    up(session) {
      session.exec('CREATE TABLE bad_data (id TEXT)')
      expect(() => session.run("INSERT OR ROLLBACK INTO alpha_data (id) VALUES ('alpha-1')")).toThrow(/UNIQUE constraint/)
      if (writesAfterwards) session.run("INSERT INTO alpha_data (id) VALUES ('alpha-2')")
    },
  }] }
}

describe('database upgrade', () => {
  let directory: string
  let backups: string
  let database: HuaDatabase

  const open = () => HuaDatabase.open({
    path: join(directory, 'hua.db'), backupDirectory: backups,
    backupRetention: 2, busyTimeoutMs: 5_000, backupCheckIntervalMs: 60_000,
  })
  const reopen = () => {
    database.close()
    database = open()
  }
  const updateBackups = async () => (await readdir(backups)).filter((file) => file.startsWith('pre-update-')).sort()

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hua-db-upgrade-'))
    backups = join(directory, 'backups')
    database = open()
  })

  afterEach(async () => {
    database.close()
    await rm(directory, { recursive: true, force: true })
  })

  describe('needsUpgrade', () => {
    it('counts only existing data with unapplied migrations and rejects a newer database', () => {
      expect(needsUpgrade(database, previous)).toBe(false)
      migrateAll(database, previous)
      const before = dump(database)
      expect(needsUpgrade(database, previous)).toBe(false)
      expect(needsUpgrade(database, next())).toBe(true)
      expect(dump(database)).toEqual(before)
      migrateAll(database, next())
      expect(capture(() => needsUpgrade(database, previous))).toMatchObject({ code: 'HUA_DB_MODULE_TOO_NEW' })
    })
  })

  describe('migrateAll', () => {
    it('applies every module in list order and does nothing when repeated', () => {
      expect(migrateAll(database, next()).applied).toEqual(MODULES.flatMap((module) =>
        [1, 2, 3].map((version) => ({ module, version }))))
      const migrated = dump(database)
      expect(migrateAll(database, next()).applied).toEqual([])
      expect(dump(database)).toEqual(migrated)
    })

    it('leaves nothing for registerMigrations to apply', async () => {
      migrateAll(database, previous)
      migrateAll(database, next())
      const migrated = dump(database)
      for (const { module, migrations } of next()) database.registerMigrations(module, migrations)
      expect(dump(database)).toEqual(migrated)
      expect(await readdir(backups)).toEqual([])
    })

    it.each(MODULES)('undoes every module when %s fails, and the previous version still opens', (failing) => {
      migrateAll(database, previous)
      const before = dump(database)

      const error = capture(() => migrateAll(database, next(failing)))
      expect(error).toBeInstanceOf(HuaDbError)
      expect(error).toMatchObject({
        code: 'HUA_DB_MIGRATION_FAILED',
        migration: { module: failing, version: 3 },
        cause: { message: 'injected failure' },
      })
      expect(dump(database)).toEqual(before)

      reopen()
      for (const { module, migrations } of previous) database.registerMigrations(module, migrations)
      expect(dump(database)).toEqual(before)
    })

    it('changes nothing when one module is newer than supported', () => {
      migrateAll(database, next())
      const before = dump(database)
      const added: ModuleMigrations = { module: 'added', migrations: [{ version: 1, up: (session) => { session.exec('CREATE TABLE added (id TEXT)') } }] }
      expect(capture(() => migrateAll(database, [added, ...previous]))).toMatchObject({
        code: 'HUA_DB_MODULE_TOO_NEW', migration: { module: 'alpha', version: 3 },
      })
      expect(dump(database)).toEqual(before)
    })

    it('rejects invalid lists before running any migration', () => {
      const before = dump(database)
      expect(capture(() => migrateAll(database, [...previous, previous[0]!]))).toMatchObject({ code: 'HUA_DB_MIGRATION_INVALID' })
      expect(capture(() => migrateAll(database, [previous[0]!, { module: 'gap', migrations: [{ version: 2, up: () => undefined }] }])))
        .toMatchObject({ code: 'HUA_DB_MIGRATION_INVALID' })
      expect(dump(database)).toEqual(before)
    })

    it('undoes earlier modules when a migration is asynchronous or ends the transaction', () => {
      const before = dump(database)
      const bad = (up: ModuleMigrations['migrations'][number]['up']) => [previous[0]!, { module: 'bad', migrations: [{ version: 1, up }] }, previous[1]!]
      expect(capture(() => migrateAll(database, bad(async () => { throw new Error('late') })))).toMatchObject({
        code: 'HUA_DB_MIGRATION_FAILED', migration: { module: 'bad', version: 1 }, cause: { code: 'HUA_DB_ASYNC_CALLBACK' },
      })
      expect(dump(database)).toEqual(before)
      expect(capture(() => migrateAll(database, bad((session) => { session.exec('ROLLBACK') }))))
        .toMatchObject({ code: 'HUA_DB_MIGRATION_FAILED', migration: { module: 'bad', version: 1 }, cause: { code: 'HUA_DB_TRANSACTION_ENDED' } })
      expect(dump(database)).toEqual(before)
    })

    it.each([true, false])('undoes every module when a migration hides an OR ROLLBACK conflict (writes afterwards: %s)', (writesAfterwards) => {
      migrateAll(database, previous)
      const before = dump(database)
      expect(capture(() => migrateAll(database, [...next(), conflicting(writesAfterwards)]))).toMatchObject({
        code: 'HUA_DB_MIGRATION_FAILED', migration: { module: 'bad', version: 1 }, cause: { code: 'HUA_DB_TRANSACTION_ENDED' },
      })
      expect(dump(database)).toEqual(before)
    })

    it('reports a commit failure as a migration failure', () => {
      const modules: ModuleMigrations[] = [previous[0]!, { module: 'links', migrations: [{
        version: 1,
        up(session) {
          session.exec('CREATE TABLE links (id TEXT REFERENCES alpha_data (id) DEFERRABLE INITIALLY DEFERRED)')
          session.run('INSERT INTO links (id) VALUES (?)', ['missing'])
        },
      }] }]
      const before = dump(database)
      expect(capture(() => migrateAll(database, modules))).toMatchObject({ code: 'HUA_DB_MIGRATION_FAILED', migration: undefined })
      expect(dump(database)).toEqual(before)
    })
  })

  describe('upgradeDatabase', () => {
    it('creates no backup for a new database or when nothing is pending', async () => {
      expect(upgradeDatabase(database, previous, '1.0.0').backupFile).toBeUndefined()
      expect(upgradeDatabase(database, previous, '1.0.1')).toEqual({ applied: [] })
      expect(await readdir(backups)).toEqual([])
    })

    it('backs up the content from before the update under both version numbers', async () => {
      upgradeDatabase(database, previous, '1.0.0')
      database.confirmAppVersion('1.0.0', RETENTION)
      const before = dump(database)
      reopen()

      const report = upgradeDatabase(database, next(), '1.1.0-beta.1')
      expect(basename(report.backupFile!)).toBe('pre-update-1.0.0-1.1.0-beta.1.db')
      expect(report.applied).toHaveLength(6)
      expect(await readdir(backups)).toEqual(['pre-update-1.0.0-1.1.0-beta.1.db'])
      expect(dumpFile(report.backupFile!)).toEqual(before)
    })

    it('uses "unknown" when no earlier version was confirmed', () => {
      migrateAll(database, previous)
      expect(basename(upgradeDatabase(database, next(), '1.1.0').backupFile!)).toBe('pre-update-unknown-1.1.0.db')
    })

    it('keeps one pre-update backup through ten failed starts and daily backup pruning', async () => {
      upgradeDatabase(database, previous, '1.0.0')
      database.confirmAppVersion('1.0.0', RETENTION)
      const before = dump(database)
      for (let start = 0; start < 10; start++) {
        reopen()
        expect(capture(() => upgradeDatabase(database, next('gamma'), '1.1.0'))).toMatchObject({ code: 'HUA_DB_MIGRATION_FAILED' })
        database.backup()
      }
      expect(dump(database)).toEqual(before)
      expect(await updateBackups()).toEqual(['pre-update-1.0.0-1.1.0.db'])
      expect((await readdir(backups)).filter((file) => file.startsWith('hua-'))).toHaveLength(2)

      expect(upgradeDatabase(database, next(), '1.1.1').applied).toHaveLength(6)
      expect(await updateBackups()).toEqual(['pre-update-1.0.0-1.1.0.db', 'pre-update-1.0.0-1.1.1.db'])
    })

    it('runs a module again after SQLite rolled it back, and keeps the original data in the backup', () => {
      upgradeDatabase(database, previous, '1.0.0')
      database.confirmAppVersion('1.0.0', RETENTION)
      const before = dump(database)
      const backupFile = join(backups, 'pre-update-1.0.0-1.1.0.db')
      for (let start = 0; start < 2; start++) {
        reopen()
        expect(capture(() => upgradeDatabase(database, [...next(), conflicting(true)], '1.1.0')))
          .toMatchObject({ code: 'HUA_DB_MIGRATION_FAILED', migration: { module: 'bad', version: 1 } })
        expect(dump(database)).toEqual(before)
        expect(dumpFile(backupFile)).toEqual(before)
      }

      const fixed: ModuleMigrations = { module: 'bad', migrations: [{ version: 1, up: (session) => { session.exec('CREATE TABLE bad_data (id TEXT)') } }] }
      const report = upgradeDatabase(database, [...next(), fixed], '1.1.0')
      expect(report.applied).toContainEqual({ module: 'bad', version: 1 })
      expect(dump(database).rows).toHaveProperty('bad_data', [])
      expect(dumpFile(report.backupFile!)).toEqual(before)
    })

    it('does not migrate when the backup fails', async () => {
      migrateAll(database, previous)
      const before = dump(database)
      // A directory at the target path makes the final rename fail on every platform.
      mkdirSync(join(backups, 'pre-update-unknown-1.1.0.db', 'occupied'), { recursive: true })
      const error = capture(() => upgradeDatabase(database, next(), '1.1.0'))
      const requiredBytes = database.read(session =>
        Number(session.get('PRAGMA page_count')?.page_count) * Number(session.get('PRAGMA page_size')?.page_size))
      expect(requiredBytes).toBeGreaterThan(0)
      expect(error).toMatchObject({ code: 'HUA_DB_BACKUP_FAILED', requiredBytes })
      expect((error as HuaDbError).cause).toBeInstanceOf(Error)
      expect(dump(database)).toEqual(before)
    })

    it('replaces a temporary file left by an interrupted backup', async () => {
      migrateAll(database, previous)
      await writeFile(join(backups, 'pre-update-unknown-1.1.0.db.tmp'), 'partial')
      upgradeDatabase(database, next(), '1.1.0')
      expect(await readdir(backups)).toEqual(['pre-update-unknown-1.1.0.db'])
    })

    it.each(['', '../1.0.0', '1.0.0/x', 'a b'])('rejects the version %j', (version) => {
      expect(() => upgradeDatabase(database, previous, version)).toThrow(TypeError)
      expect(() => { database.confirmAppVersion(version, RETENTION) }).toThrow(TypeError)
    })
  })

  describe('confirmAppVersion', () => {
    it('keeps the newest backups within the age limit and leaves daily backups alone', async () => {
      const daily = basename(database.backup())
      const ages = { 'pre-update-1-2.db': 3, 'pre-update-2-3.db': 2, 'pre-update-3-4.db': 1, 'pre-update-0-1.db': 40, 'pre-update-4-5.db.tmp': 0 }
      for (const [file, days] of Object.entries(ages)) await writeAged(join(backups, file), days)
      database.confirmAppVersion('5', RETENTION)
      expect((await readdir(backups)).sort()).toEqual([daily, 'pre-update-2-3.db', 'pre-update-3-4.db'].sort())
    })

    it('removes backups past the age limit even below the count limit', async () => {
      await writeAged(join(backups, 'pre-update-1-2.db'), 31)
      await writeAged(join(backups, 'pre-update-2-3.db'), 29)
      database.confirmAppVersion('3', RETENTION)
      expect(await updateBackups()).toEqual(['pre-update-2-3.db'])
    })

    it('rejects invalid retention limits', () => {
      expect(() => { database.confirmAppVersion('1', { count: 0, maxAgeMs: DAY }) }).toThrow(RangeError)
      expect(() => { database.confirmAppVersion('1', { count: 1, maxAgeMs: -1 }) }).toThrow(RangeError)
    })
  })
})

async function writeAged(path: string, days: number): Promise<void> {
  const time = new Date(Date.now() - days * DAY)
  await writeFile(path, '')
  await utimes(path, time, time)
}

/** Schema and rows of every table, for comparing the database before and after an operation. */
function dump(database: HuaDatabase) {
  return database.read((session) => dumpWith((sql) => session.all(sql)))
}

function dumpFile(path: string) {
  const file = new DatabaseSync(path, { readOnly: true })
  try {
    return dumpWith((sql) => file.prepare(sql).all())
  } finally {
    file.close()
  }
}

function dumpWith(all: (sql: string) => Record<string, unknown>[]) {
  const schema = all('SELECT type, name, sql FROM sqlite_master ORDER BY type, name')
  const tables = schema.filter((entry) => entry.type === 'table').map((entry) => String(entry.name))
  return { schema, rows: Object.fromEntries(tables.map((table) => [table, all(`SELECT * FROM "${table}"`)])) }
}

function capture(operation: () => unknown): unknown {
  try {
    operation()
  } catch (error) {
    return error
  }
  return undefined
}

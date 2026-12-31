import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Config, HuaDatabase, consumeTaskRestore, openTestDatabase, resolveConfig, restoreDatabase } from '../src/index.ts'

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const home = dirname(path)
  const config = resolveConfig(Config({ path }), { HUA_HOME: home })
  const deviceId = database.deviceId
  database.transaction(db => { db.exec('CREATE TABLE snapshot (id INTEGER PRIMARY KEY); INSERT INTO snapshot VALUES (1)') })
  const daily = database.backup()
  const update = database.backupBeforeUpdate('1.0.0')
  database.transaction(db => db.run('INSERT INTO snapshot VALUES (2)'))
  database.close()
  return { config, daily, update, deviceId, path, home }
}

describe('restoreDatabase', () => {
  it('leaves the current database in place when a backup predates the development version', () => {
    const { config, daily, path } = fixture()
    const db = new DatabaseSync(daily)
    db.exec("DELETE FROM hua_meta WHERE key='data_version'")
    db.close()
    const original = readFileSync(path)
    expect(() => restoreDatabase(config, daily)).toThrow(expect.objectContaining({ code: 'HUA_DB_RESTORE_FAILED' }))
    expect(readFileSync(path)).toEqual(original)
  })

  it.each(['daily', 'update'] as const)('restores a %s backup and retains the damaged database and sidecars', kind => {
    const data = fixture()
    const { config, deviceId, path } = data
    const backup = data[kind]
    const bytes = readFileSync(backup)
    for (const suffix of ['', '-wal', '-shm']) writeFileSync(path + suffix, 'damaged' + suffix)
    const replaced = restoreDatabase(config, backup)
    expect(dirname(replaced)).toBe(config.backupDirectory)
    expect(replaced).toMatch(/replaced-/)
    expect(readFileSync(backup).equals(bytes)).toBe(true)
    const database = HuaDatabase.open(config)
    try {
      expect(database.deviceId).toBe(deviceId)
      expect(database.read(db => db.all('SELECT id FROM snapshot'))).toEqual([{ id: 1 }])
      for (const owner of ['gen-tasks', 'flows'] as const) {
        expect(() => database.transaction(db => {
          expect(consumeTaskRestore(db, owner)).toBe(true)
          throw new Error('interrupted')
        })).toThrow('interrupted')
        expect(database.transaction(db => consumeTaskRestore(db, owner))).toBe(true)
        expect(database.transaction(db => consumeTaskRestore(db, owner))).toBe(false)
      }
      database.backup()
      database.confirmAppVersion('1.0.0', { count: 1, maxAgeMs: 1 })
      for (const suffix of ['', '-wal', '-shm']) {
        expect(readFileSync(join(replaced, 'hua.db' + suffix), 'utf8')).toBe('damaged' + suffix)
      }
    } finally {
      database.close()
    }
  })

  it('keeps the live database when the selection is invalid, empty, corrupt or unrelated', () => {
    const { config, daily, home, path } = fixture()
    const original = readFileSync(path)
    const outside = join(home, 'hua-other.db')
    copyFileSync(daily, outside)
    const empty = join(config.backupDirectory, 'hua-empty.db')
    writeFileSync(empty, '')
    const unrelated = join(config.backupDirectory, 'hua-other.db')
    const other = new DatabaseSync(unrelated)
    other.exec('CREATE TABLE other(id INTEGER)')
    other.close()
    writeFileSync(daily, 'not a database')
    for (const file of [outside, daily, empty, unrelated, path]) {
      expect(() => restoreDatabase(config, file)).toThrow()
    }
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readdirSync(home).sort()).toEqual(['backups', 'hua-other.db', 'hua.db'])
    expect(readdirSync(config.backupDirectory).some(file => file.startsWith('replaced-'))).toBe(false)
  })

  it('undoes partial moves if a sidecar cannot be archived', () => {
    const { config, daily, path } = fixture()
    const original = readFileSync(path)
    writeFileSync(path + '-wal', 'original WAL')
    mkdirSync(path + '-shm')
    expect(() => restoreDatabase(config, daily)).toThrow(expect.objectContaining({ code: 'HUA_DB_RESTORE_FAILED' }))
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readFileSync(path + '-wal', 'utf8')).toBe('original WAL')
  })
})

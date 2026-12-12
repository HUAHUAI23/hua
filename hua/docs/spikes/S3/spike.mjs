import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

// 参数为临时依赖目录，固定安装 drizzle-orm@0.45.4、kysely@0.29.9。
const dependencyDirectory = resolve(process.argv[2] ?? '.')
const dependencies = createRequire(join(dependencyDirectory, 'package.json'))
const { Kysely, SqliteDialect } = await import(pathToFileURL(dependencies.resolve('kysely')).href)
const { drizzle } = await import(pathToFileURL(dependencies.resolve('drizzle-orm/sqlite-proxy')).href)
for (const [name, version] of [['drizzle-orm', '0.45.4'], ['kysely', '0.29.9']]) {
  const manifest = JSON.parse(readFileSync(join(dependencyDirectory, 'node_modules', name, 'package.json'), 'utf8'))
  assert.equal(manifest.version, version)
}

const directory = mkdtempSync(join(tmpdir(), 'hua-e2-sqlite-'))
const file = join(directory, 'hua.db')
const writer = new DatabaseSync(file)
const timings = {}
let reader

// 用于验证 Kysely 的 better-sqlite3 接口；写连接由脚本统一关闭。
const database = {
  close() {},
  prepare(query) {
    const statement = writer.prepare(query)
    return {
      reader: statement.columns().length > 0,
      all(parameters) { return statement.all(...parameters) },
      run(parameters) { return statement.run(...parameters) },
      iterate(parameters) { return statement.iterate(...parameters) },
    }
  },
}
const queries = new Kysely({ dialect: new SqliteDialect({ database }) })

try {
  assert.equal(writer.prepare('PRAGMA journal_mode = WAL').get().journal_mode, 'wal')
  writer.exec('PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 100')
  assert.equal(writer.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
  assert.equal(writer.prepare('PRAGMA synchronous').get().synchronous, 1)

  // 固定版本导出检查，错误码防止把其他导入错误误判为驱动缺失。
  assert.throws(() => dependencies.resolve('drizzle-orm/node-sqlite'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
  const direct = new Kysely({ dialect: new SqliteDialect({ database: writer }) })
  await assert.rejects(direct.selectNoFrom(eb => eb.val(1).as('value')).execute())

  await queries.schema.createTable('entities')
    .addColumn('id', 'text', column => column.primaryKey())
    .addColumn('title', 'text', column => column.notNull())
    .addColumn('created_at', 'integer', column => column.notNull())
    .addColumn('updated_at', 'integer', column => column.notNull())
    .addColumn('deleted_at', 'integer')
    .addColumn('rev', 'integer', column => column.notNull())
    .addColumn('origin_device_id', 'text', column => column.notNull())
    .execute()
  writer.exec('CREATE TABLE cloud_outbox (entity_type TEXT, entity_id TEXT, rev INTEGER, op TEXT, created_at INTEGER, UNIQUE(entity_type, entity_id, rev))')
  writer.exec('CREATE TABLE _migrations (module TEXT, version INTEGER, PRIMARY KEY(module, version))')

  const initial = { id: '019b1224-0000-7000-8000-000000000001', title: 'first', created_at: 1797076800000, updated_at: 1797076800000, deleted_at: null, rev: 1, origin_device_id: 'test-device' }
  const insertion = queries.insertInto('entities').values(initial).compile()
  writer.exec('BEGIN IMMEDIATE')
  writer.prepare(insertion.sql).run(...insertion.parameters)
  writer.prepare('INSERT INTO cloud_outbox VALUES (?, ?, ?, ?, ?)').run('entity', initial.id, 1, 'upsert', initial.updated_at)
  writer.exec('COMMIT')
  assert.equal((await queries.selectFrom('entities').selectAll().executeTakeFirstOrThrow()).title, 'first')
  assert.equal(writer.prepare('SELECT count(*) AS count FROM cloud_outbox').get().count, 1)

  // SQL execution stays synchronous when using Kysely only to compile queries.
  const update = queries.updateTable('entities').set({ title: 'second', rev: 2 }).where('id', '=', initial.id).where('rev', '=', 1).compile()
  writer.exec('BEGIN IMMEDIATE')
  assert.equal(writer.prepare(update.sql).run(...update.parameters).changes, 1)
  assert.equal(writer.prepare(update.sql).run(...update.parameters).changes, 0)
  writer.exec('ROLLBACK')
  assert.equal(writer.prepare('SELECT rev FROM entities').get().rev, 1)

  // A failed outbox insert rolls the entity edit back too.
  writer.exec('BEGIN IMMEDIATE')
  writer.prepare(update.sql).run(...update.parameters)
  assert.throws(() => writer.prepare('INSERT INTO cloud_outbox VALUES (?, ?, ?, ?, ?)').run('entity', initial.id, 1, 'upsert', initial.updated_at))
  writer.exec('ROLLBACK')
  assert.equal(writer.prepare('SELECT rev FROM entities').get().rev, 1)

  reader = new DatabaseSync(file, { readOnly: true })
  reader.exec('PRAGMA foreign_keys = ON')
  reader.exec('BEGIN')
  assert.equal(reader.prepare('SELECT rev FROM entities').get().rev, 1)
  writer.exec('BEGIN IMMEDIATE')
  writer.prepare(update.sql).run(...update.parameters)
  writer.exec('COMMIT')
  assert.equal(reader.prepare('SELECT rev FROM entities').get().rev, 1)
  reader.exec('COMMIT')
  assert.equal(reader.prepare('SELECT rev FROM entities').get().rev, 2)
  assert.throws(() => reader.exec('DELETE FROM entities'))

  // DDL and the migration record commit or roll back together.
  writer.exec('BEGIN IMMEDIATE')
  writer.exec('CREATE TABLE migration_failure (id TEXT)')
  assert.throws(() => writer.exec('INSERT INTO no_such_table VALUES (1)'))
  writer.exec('ROLLBACK')
  assert.equal(writer.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'migration_failure'").get().count, 0)
  writer.exec('BEGIN IMMEDIATE')
  writer.exec("CREATE TABLE module_data (id TEXT PRIMARY KEY); INSERT INTO _migrations VALUES ('module', 1)")
  writer.exec('COMMIT')
  assert.equal(writer.prepare('SELECT count(*) AS count FROM _migrations').get().count, 1)

  const backupFile = join(directory, "backup'quoted.db")
  writer.prepare('VACUUM INTO ?').run(backupFile)
  const backup = new DatabaseSync(backupFile, { readOnly: true })
  try {
    assert.equal(backup.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    assert.equal(backup.prepare('SELECT rev FROM entities').get().rev, 2)
    assert.equal(backup.prepare('SELECT count(*) AS count FROM _migrations').get().count, 1)
    assert.equal(backup.prepare('SELECT count(*) AS count FROM cloud_outbox').get().count, 1)
  } finally {
    backup.close()
  }

  const proxy = drizzle(async (query, parameters, method) => {
    const statement = writer.prepare(query)
    if (method === 'run') { statement.run(...parameters); return { rows: [] } }
    statement.setReturnArrays(true)
    if (method === 'get') return { rows: statement.get(...parameters) }
    return { rows: statement.all(...parameters) }
  })
  const proxyTransaction = proxy.transaction(() => {})
  assert.equal(typeof proxyTransaction.then, 'function')
  await proxyTransaction
  await proxy.transaction(async transaction => {
    await transaction.run('UPDATE entities SET rev = 3')
  })
  assert.equal(writer.prepare('SELECT rev FROM entities').get().rev, 3)

  writer.exec('CREATE TABLE perf_data (id INTEGER PRIMARY KEY, value TEXT)')
  const insert = writer.prepare('INSERT INTO perf_data VALUES (?, ?)')
  let started = performance.now()
  writer.exec('BEGIN IMMEDIATE')
  for (let index = 0; index < 10000; index++) insert.run(index, 'sample')
  writer.exec('COMMIT')
  timings.insert10000Ms = Math.round((performance.now() - started) * 100) / 100
  const select = reader.prepare('SELECT value FROM perf_data WHERE id = ?')
  started = performance.now()
  for (let index = 0; index < 10000; index++) assert.equal(select.get(index).value, 'sample')
  timings.read10000Ms = Math.round((performance.now() - started) * 100) / 100

  console.log(JSON.stringify({ node: process.versions.node, electron: process.versions.electron ?? null, sqlite: process.versions.sqlite, checks: ['stable-driver-exports', 'kysely-adapter', 'sync-compiled-query', 'cas', 'outbox-rollback', 'wal-snapshot', 'read-only', 'migration-rollback', 'vacuum-restore', 'drizzle-proxy-async'], timings }, null, 2))
} finally {
  await queries.destroy()
  reader?.close()
  writer.close()
  rmSync(directory, { recursive: true, force: true })
}

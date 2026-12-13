import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementResultingChanges } from 'node:sqlite'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { DummyDriver, Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler, type CompiledQuery, type QueryCreator } from 'kysely'

/** Stable failures raised by `@hua/db`. */
export const HUA_DB_ERROR_CODES = [
  'HUA_DB_CORRUPT',
  'HUA_DB_MODULE_TOO_NEW',
  'HUA_DB_MIGRATION_INVALID',
  'HUA_DB_NESTED_TRANSACTION',
  'HUA_DB_ASYNC_CALLBACK',
  'HUA_DB_TABLE_NOT_SYNCABLE',
  'HUA_DB_SYNCABLE_FIELD_MANAGED',
  'HUA_DB_ROW_NOT_FOUND',
  'HUA_DB_READ_ONLY',
  'HUA_DB_ROLLBACK_FAILED',
] as const

/** Stable database failure code. */
export type HuaDbErrorCode = typeof HUA_DB_ERROR_CODES[number]

/** Failure with a stable code and optional backup paths for recovery UI. */
export class HuaDbError extends HarnessError {
  override readonly code: HuaDbErrorCode

  constructor(message: string, code: HuaDbErrorCode, options?: ErrorOptions, readonly backupFiles?: readonly string[]) {
    super(message, code, options)
    this.name = 'HuaDbError'
    this.code = code
  }
}

/** Values accepted by a synchronous SQLite statement. */
export type SqliteParameters = readonly SQLInputValue[] | Readonly<Record<string, SQLInputValue>>

/** Row returned by a synchronous SQLite query. */
export type SqliteRow = Record<string, SQLOutputValue>

/** SQLite write result, including the affected-row count. */
export type SqliteRunResult = StatementResultingChanges

/** A syncable entity row or a soft-delete request. */
export type SyncableRow = Readonly<Record<string, SQLInputValue | true | undefined>> & {
  readonly id: string
  readonly deleted?: true
}

/** A synchronous SQLite session used by reads, writes, and migrations. */
export interface SqliteSession {
  /** Executes a statement and returns its affected-row metadata. */
  run(sql: string, parameters?: SqliteParameters): SqliteRunResult
  /** Returns every row produced by a query. */
  all(sql: string, parameters?: SqliteParameters): SqliteRow[]
  /** Returns the first row produced by a query, or `undefined`. */
  get(sql: string, parameters?: SqliteParameters): SqliteRow | undefined
  /** Executes DDL or multiple SQL statements without parameters. */
  exec(sql: string): void
  /** Writes a registered backup entity and its outbox row in the current transaction. */
  writeSyncable(table: string, row: SyncableRow): void
}

/** One forward-only migration owned by a module. */
export interface ModuleMigration {
  readonly version: number
  readonly up: (session: SqliteSession) => unknown
}

/** A table registered for cloud-space backup and outbox tracking. */
export interface BackupTable {
  readonly table: string
  readonly entityType: string
}

/** User-configurable SQLite and backup settings. */
export interface Config {
  readonly path: string
  readonly backupDirectory: string
  readonly backupRetention: number
  readonly busyTimeoutMs: number
  readonly backupCheckIntervalMs: number
}

/** Schemastery validator for the `hua-db` plugin. */
export const Config = Schema.object({
  path: Schema.string().default(''),
  backupDirectory: Schema.string().default(''),
  backupRetention: Schema.natural().min(1).default(7),
  busyTimeoutMs: Schema.natural().default(5_000),
  backupCheckIntervalMs: Schema.natural().min(1_000).default(60 * 60 * 1_000),
})

/** Resolved filesystem paths and defaults used to open the database. */
export interface ResolvedConfig {
  readonly path: string
  readonly backupDirectory: string
  readonly backupRetention: number
  readonly busyTimeoutMs: number
  readonly backupCheckIntervalMs: number
}

/** The `ctx.huaDb` service definition provided by the `hua-db` plugin. */
export interface HuaDb {
  /** Stable per-database device identifier generated on first open. */
  readonly deviceId: string
  /** Runs a synchronous read callback on the read-only SQLite connection. */
  read<T>(query: (session: SqliteSession) => T): T
  /** Runs a synchronous write callback inside `BEGIN IMMEDIATE`. */
  transaction<T>(callback: (session: SqliteSession) => T): T
  /** Registers and immediately applies the module's pending migrations. */
  registerMigrations(module: string, migrations: readonly ModuleMigration[]): () => void
  /** Registers a table eligible for cloud-space backup writes. */
  registerBackupTable(table: BackupTable): () => void
  /** Creates a checked `VACUUM INTO` backup. */
  backup(): string
  /** Creates a daily backup when no backup exists for the current date. */
  backupIfDue(): string | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local SQLite connection, migrations, atomic writes and backups. */
    huaDb: HuaDb
  }
}

interface CompiledSqlQuery<O = unknown> {
  readonly sql: string
  readonly parameters: readonly SQLInputValue[]
  readonly result?: O
}

const queryBuilder = new Kysely<Record<string, never>>({
  dialect: {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (database) => new SqliteIntrospector(database),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  },
})

/** Compiles a Kysely query with SQLite syntax without exposing an execution driver. */
export function compileQuery<DB, O>(build: (creator: QueryCreator<DB>) => { compile(): CompiledQuery<O> }): CompiledSqlQuery<O> {
  const compiled = build(queryBuilder as QueryCreator<DB>).compile()
  return { sql: compiled.sql, parameters: toSqliteParameters(compiled.parameters) }
}

/** Stable plugin entry name. */
export const name = 'hua-db'

/** Resolve the database and backup paths beneath the configured Hua data directory. */
export function resolveConfig(config: Config, env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const home = resolve(env.HUA_HOME ?? join(homedir(), '.hua'))
  return {
    path: resolve(config.path || join(home, 'hua.db')),
    backupDirectory: resolve(config.backupDirectory || join(home, 'backups')),
    backupRetention: config.backupRetention,
    busyTimeoutMs: config.busyTimeoutMs,
    backupCheckIntervalMs: config.backupCheckIntervalMs,
  }
}

/** Opens the database and registers the provider with Cordis. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const database = HuaDatabase.open(resolved)
  const logger = ctx.logger('hua-db')
  new HuaDbService(ctx, database)
  ctx.effect(() => {
    try {
      database.backupIfDue()
    } catch (error) {
      logger.warn('Daily SQLite backup failed', { error })
    }
    const timer = setInterval(() => {
      try {
        database.backupIfDue()
      } catch (error) {
        logger.warn('Daily SQLite backup failed', { error })
      }
    }, resolved.backupCheckIntervalMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      database.close()
    }
  }, 'hua-db.backups')
}

/** SQLite host database and its synchronous query/migration services. */
export class HuaDatabase implements HuaDb {
  readonly #writer: DatabaseSync
  readonly #reader: DatabaseSync
  readonly #config: ResolvedConfig
  readonly #backupTables = new Map<string, string>()
  readonly #registeredMigrations = new Set<string>()
  #deviceId = ''
  #migrationBackupCreated = false
  #inTransaction = false
  #closed = false

  private constructor(writer: DatabaseSync, reader: DatabaseSync, config: ResolvedConfig) {
    this.#writer = writer
    this.#reader = reader
    this.#config = config
  }

  /** Opens SQLite, creates internal tables and checks database integrity. */
  static open(config: ResolvedConfig): HuaDatabase {
    validateConfig(config)
    mkdirSync(dirname(config.path), { recursive: true })
    mkdirSync(config.backupDirectory, { recursive: true })

    const writer = new DatabaseSync(config.path)
    try {
      writer.exec(`PRAGMA busy_timeout = ${config.busyTimeoutMs}`)
      writer.exec('PRAGMA journal_mode = WAL')
      writer.exec('PRAGMA foreign_keys = ON')
      writer.exec('PRAGMA synchronous = NORMAL')
      const reader = new DatabaseSync(config.path, { readOnly: true })
      try {
        reader.exec(`PRAGMA busy_timeout = ${config.busyTimeoutMs}`)
        reader.exec('PRAGMA query_only = ON')
        assertIntegrity(reader, config)
        const database = new HuaDatabase(writer, reader, config)
        database.#createMetadataTables()
        return database
      } catch (error) {
        reader.close()
        throw error
      }
    } catch (error) {
      writer.close()
      throw error
    }
  }

  /** Runs a synchronous read callback on the read-only connection. */
  read<T>(query: (session: SqliteSession) => T): T {
    return query(createSession(this.#reader, false, () => true, this.#backupTables, this.#deviceId))
  }

  /** Stable per-database device identifier generated on first open. */
  get deviceId(): string { return this.#deviceId }

  /** Runs a synchronous write callback inside an immediate transaction. */
  transaction<T>(callback: (session: SqliteSession) => T): T {
    if (this.#inTransaction) throw new HuaDbError('Nested database transactions are not supported', 'HUA_DB_NESTED_TRANSACTION')
    this.#writer.exec('BEGIN IMMEDIATE')
    this.#inTransaction = true
    let active = true
    try {
      const result = callback(createSession(this.#writer, true, () => active, this.#backupTables, this.#deviceId))
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch((callbackError: unknown) => { void callbackError })
        throw new HuaDbError('Database transaction callbacks must be synchronous', 'HUA_DB_ASYNC_CALLBACK')
      }
      this.#writer.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#writer.isTransaction) {
        try {
          this.#writer.exec('ROLLBACK')
        } catch (rollbackError) {
          throw new HuaDbError('SQLite rollback failed after a transaction error', 'HUA_DB_ROLLBACK_FAILED', {
            cause: new AggregateError([error, rollbackError]),
          })
        }
      }
      throw error
    } finally {
      active = false
      this.#inTransaction = false
    }
  }

  /** Registers and immediately applies one module's pending migrations. */
  registerMigrations(module: string, migrations: readonly ModuleMigration[]): () => void {
    validateMigrations(module, migrations)
    if (this.#registeredMigrations.has(module)) {
      throw migrationError(`Migrations for ${module} are already registered`)
    }
    const appliedVersion = Number(this.#writer.prepare('SELECT MAX(version) AS version FROM hua_migrations WHERE module = ?').get(module)?.version ?? 0)
    const latestVersion = migrations.at(-1)?.version ?? 0
    if (appliedVersion > latestVersion) {
      throw new HuaDbError(`Database module ${module} version ${appliedVersion} is newer than supported`, 'HUA_DB_MODULE_TOO_NEW')
    }
    const pending = migrations.filter((migration) => migration.version > appliedVersion)
    if (pending.length && appliedVersion > 0 && !this.#migrationBackupCreated) {
      this.backup()
      this.#migrationBackupCreated = true
    }
    for (const migration of pending) {
      this.transaction((session) => {
        const result = migration.up(session)
        if (isPromiseLike(result)) {
          void Promise.resolve(result).catch((migrationError: unknown) => { void migrationError })
          throw new HuaDbError('Database migration callbacks must be synchronous', 'HUA_DB_ASYNC_CALLBACK')
        }
        session.run('INSERT INTO hua_migrations (module, version, applied_at) VALUES (?, ?, ?)', [module, migration.version, Date.now()])
      })
    }
    this.#registeredMigrations.add(module)
    return () => { this.#registeredMigrations.delete(module) }
  }

  /** Registers a table and its entity type for atomic outbox writes. */
  registerBackupTable(table: BackupTable): () => void {
    validateIdentifier(table.table, 'table')
    validateIdentifier(table.entityType, 'entity type')
    const existing = this.#backupTables.get(table.table)
    if (existing !== undefined && existing !== table.entityType) {
      throw new HuaDbError(`Backup table ${table.table} is already registered as ${existing}`, 'HUA_DB_TABLE_NOT_SYNCABLE')
    }
    this.#backupTables.set(table.table, table.entityType)
    return () => {
      if (this.#backupTables.get(table.table) === table.entityType) this.#backupTables.delete(table.table)
    }
  }

  /** Creates a consistent `VACUUM INTO` backup, checks it and applies retention. */
  backup(): string {
    const filename = join(this.#config.backupDirectory, `hua-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}.db`)
    this.#writer.prepare('VACUUM INTO ?').run(filename)
    const backup = new DatabaseSync(filename, { readOnly: true })
    try {
      const result = backup.prepare('PRAGMA quick_check').get()
      if (result?.quick_check !== 'ok') {
        throw new HuaDbError(`SQLite backup quick_check failed: ${String(result?.quick_check)}`, 'HUA_DB_CORRUPT', undefined,
          listRecentBackups(this.#config.backupDirectory, this.#config.backupRetention))
      }
    } catch (error) {
      backup.close()
      rmSync(filename, { force: true })
      throw error
    }
    backup.close()
    pruneBackups(this.#config.backupDirectory, this.#config.backupRetention, filename)
    return filename
  }

  /** Creates a daily backup when the database has data and no backup exists today. */
  backupIfDue(): string | undefined {
    const today = new Date().toISOString().slice(0, 10)
    if (listBackupNames(this.#config.backupDirectory).some((file) => file.startsWith(`hua-${today}`))) return undefined
    if (Number(this.#writer.prepare('PRAGMA page_count').get()?.page_count ?? 0) <= 1) return undefined
    return this.backup()
  }

  /** Closes both SQLite connections. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#reader.close()
    this.#writer.close()
  }

  #createMetadataTables(): void {
    this.#writer.exec(`
      CREATE TABLE IF NOT EXISTS hua_migrations (
        module TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        applied_at INTEGER NOT NULL,
        PRIMARY KEY (module, version)
      );
      CREATE TABLE IF NOT EXISTS hua_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cloud_outbox (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        rev INTEGER NOT NULL CHECK (rev > 0),
        op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
        created_at INTEGER NOT NULL,
        UNIQUE (entity_type, entity_id, rev)
      );
    `)
    const existing = this.#writer.prepare('SELECT value FROM hua_meta WHERE key = ?').get('device_id') as { value: string } | undefined
    if (existing?.value) {
      this.#deviceId = existing.value
    } else {
      this.#deviceId = uuidV7(Date.now())
      this.#writer.prepare('INSERT INTO hua_meta (key, value) VALUES (?, ?)').run('device_id', this.#deviceId)
    }
  }
}

/** Cordis service implementation over the host database. */
export class HuaDbService extends Service implements HuaDb {
  constructor(ctx: Context, private readonly database: HuaDatabase) {
    super(ctx, 'huaDb')
  }

  /** Stable per-database device identifier. */
  get deviceId(): string { return this.database.deviceId }

  /** Runs a synchronous read callback on the read-only connection. */
  read<T>(query: (session: SqliteSession) => T): T { return this.database.read(query) }
  /** Runs a synchronous write callback inside an immediate transaction. */
  transaction<T>(callback: (session: SqliteSession) => T): T { return this.database.transaction(callback) }
  /** Registers and applies one module's migrations. */
  registerMigrations(module: string, migrations: readonly ModuleMigration[]): () => void { return this.database.registerMigrations(module, migrations) }
  /** Registers one table for cloud-space backup writes. */
  registerBackupTable(table: BackupTable): () => void { return this.database.registerBackupTable(table) }
  /** Creates a checked SQLite backup. */
  backup(): string { return this.database.backup() }
  /** Creates a daily backup when due. */
  backupIfDue(): string | undefined { return this.database.backupIfDue() }
}

/** Opens an isolated temporary database for package and integration tests. */
export function openTestDatabase(options: { readonly backupRetention?: number } = {}): {
  readonly database: HuaDatabase
  readonly path: string
  readonly cleanup: () => void
} {
  const directory = join(tmpdir(), `hua-db-test-${randomUUID()}`)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'hua.db')
  const config: ResolvedConfig = {
    path,
    backupDirectory: join(directory, 'backups'),
    backupRetention: options.backupRetention ?? 7,
    busyTimeoutMs: 5_000,
    backupCheckIntervalMs: 60_000,
  }
  const database = HuaDatabase.open(config)
  return {
    database,
    path,
    cleanup() {
      database.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

function createSession(
  database: DatabaseSync,
  writable: boolean,
  isActive: () => boolean,
  backupTables: ReadonlyMap<string, string>,
  deviceId: string,
): SqliteSession {
  return {
    run(sql, parameters = []) {
      assertActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.run(...parameters) : statement.run({ ...parameters })
    },
    all(sql, parameters = []) {
      assertActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.all(...parameters) : statement.all({ ...parameters })
    },
    get(sql, parameters = []) {
      assertActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.get(...parameters) : statement.get({ ...parameters })
    },
    exec(sql) {
      assertActive(isActive)
      database.exec(sql)
    },
    writeSyncable(table, row) {
      assertActive(isActive)
      if (!writable) throw new HuaDbError('Syncable writes require a write transaction', 'HUA_DB_READ_ONLY')
      const entityType = backupTables.get(table)
      if (!entityType) throw new HuaDbError(`Table ${table} is not registered for backup writes`, 'HUA_DB_TABLE_NOT_SYNCABLE')
      writeSyncable(database, table, entityType, row, deviceId)
    },
  }
}

function writeSyncable(database: DatabaseSync, table: string, entityType: string, row: SyncableRow, deviceId: string): void {
  validateIdentifier(table, 'table')
  const current = database.prepare(`SELECT rev FROM "${table}" WHERE id = ?`).get(row.id) as { rev: number } | undefined
  const timestamp = Date.now()
  const isDeleted = row.deleted === true
  const columns = Object.keys(row).filter((column) => column !== 'deleted')
  for (const column of columns) {
    validateIdentifier(column, 'column')
    if (['id', 'created_at', 'updated_at', 'deleted_at', 'rev', 'origin_device_id'].includes(column) && column !== 'id') {
      throw new HuaDbError(`Syncable field ${column} is managed by @hua/db`, 'HUA_DB_SYNCABLE_FIELD_MANAGED')
    }
    if (typeof row[column] === 'boolean') throw new TypeError(`Syncable field ${column} must be a SQLite value`)
  }
  let revision: number

  if (isDeleted) {
    if (!current) throw new HuaDbError(`Cannot tombstone missing ${table} row ${row.id}`, 'HUA_DB_ROW_NOT_FOUND')
    revision = current.rev + 1
    database.prepare(`UPDATE "${table}" SET deleted_at = ?, updated_at = ?, rev = ?, origin_device_id = ? WHERE id = ?`)
      .run(timestamp, timestamp, revision, deviceId, row.id)
  } else if (current) {
    revision = current.rev + 1
    const updateColumns = columns.filter((column) => column !== 'id' && row[column] !== undefined)
    const assignments = updateColumns.map((column) => `"${column}" = ?`)
    const values = updateColumns.map((column) => row[column])
    assignments.push('deleted_at = NULL', 'updated_at = ?', 'rev = ?', 'origin_device_id = ?')
    values.push(timestamp, revision, deviceId, row.id)
    database.prepare(`UPDATE "${table}" SET ${assignments.join(', ')} WHERE id = ?`).run(...values as SQLInputValue[])
  } else {
    revision = 1
    const insertableColumns = columns.filter((column) => row[column] !== undefined)
    const insertColumns = [...insertableColumns, 'created_at', 'updated_at', 'deleted_at', 'rev', 'origin_device_id']
    const values = [...insertableColumns.map((column) => row[column]), timestamp, timestamp, null, revision, deviceId]
    const placeholders = insertColumns.map(() => '?').join(', ')
    database.prepare(`INSERT INTO "${table}" (${insertColumns.map((column) => `"${column}"`).join(', ')}) VALUES (${placeholders})`)
      .run(...values as SQLInputValue[])
  }

  database.prepare('INSERT INTO cloud_outbox (id, entity_type, entity_id, rev, op, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uuidV7(timestamp), entityType, row.id, revision, isDeleted ? 'delete' : 'upsert', timestamp)
}

function uuidV7(timestamp: number): string {
  const bytes = randomBytes(16)
  let milliseconds = BigInt(timestamp)
  for (let index = 5; index >= 0; index--) {
    bytes[index] = Number(milliseconds & 0xffn)
    milliseconds >>= 8n
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function validateConfig(config: ResolvedConfig): void {
  if (!config.path || config.path === ':memory:') throw new TypeError('path must be a persistent SQLite path')
  if (!config.backupDirectory) throw new TypeError('backupDirectory must not be empty')
  if (!Number.isSafeInteger(config.backupRetention) || config.backupRetention < 1) throw new RangeError('backupRetention must be a positive integer')
  if (!Number.isSafeInteger(config.busyTimeoutMs) || config.busyTimeoutMs < 0) throw new RangeError('busyTimeoutMs must be a non-negative integer')
  if (!Number.isSafeInteger(config.backupCheckIntervalMs) || config.backupCheckIntervalMs < 1_000) throw new RangeError('backupCheckIntervalMs must be at least 1000')
}

function validateMigrations(module: string, migrations: readonly ModuleMigration[]): void {
  validateIdentifier(module, 'migration module')
  let previousVersion = 0
  for (const migration of migrations) {
    if (!Number.isSafeInteger(migration.version) || migration.version !== previousVersion + 1 || typeof migration.up !== 'function') {
      throw migrationError(`Migrations for ${module} must be contiguous, start at version 1 and provide an up callback`)
    }
    previousVersion = migration.version
  }
}

function migrationError(message: string): HuaDbError {
  return new HuaDbError(message, 'HUA_DB_MIGRATION_INVALID')
}

function validateIdentifier(value: string, label: string): void {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw migrationError(`${label} must be a lowercase SQL identifier`)
}

function listBackupNames(directory: string): string[] {
  return readdirSync(directory).filter((file) => file.startsWith('hua-') && file.endsWith('.db')).sort().reverse()
}

function listRecentBackups(directory: string, retention: number): string[] {
  return listBackupNames(directory).slice(0, retention).map((file) => join(directory, file))
}

function assertIntegrity(database: DatabaseSync, config: ResolvedConfig): void {
  const backups = listRecentBackups(config.backupDirectory, config.backupRetention)
  try {
    const integrity = database.prepare('PRAGMA quick_check').get()
    if (integrity?.quick_check === 'ok') return
    throw new HuaDbError(`SQLite quick_check failed: ${String(integrity?.quick_check)}`, 'HUA_DB_CORRUPT', undefined, backups)
  } catch (error) {
    if (error instanceof HuaDbError) throw error
    throw new HuaDbError('SQLite quick_check failed', 'HUA_DB_CORRUPT', { cause: error }, backups)
  }
}

function pruneBackups(directory: string, retention: number, newest: string): void {
  const files = listBackupNames(directory).map((file) => join(directory, file))
  const keep = new Set([newest, ...files.filter((file) => file !== newest).slice(0, retention - 1)])
  for (const file of files) if (!keep.has(file)) rmSync(file, { force: true })
}

function assertActive(isActive: () => boolean): void {
  if (!isActive()) throw new HuaDbError('Database transaction session is no longer active', 'HUA_DB_ASYNC_CALLBACK')
}

function isParameterList(parameters: SqliteParameters): parameters is readonly SQLInputValue[] {
  return Array.isArray(parameters)
}

function toSqliteParameters(parameters: readonly unknown[]): readonly SQLInputValue[] {
  return parameters.map((parameter) => {
    if (parameter === null || typeof parameter === 'string' || typeof parameter === 'number' || typeof parameter === 'bigint') return parameter
    if (ArrayBuffer.isView(parameter)) return Uint8Array.from(new Uint8Array(parameter.buffer, parameter.byteOffset, parameter.byteLength))
    throw new TypeError(`Unsupported SQLite parameter type: ${typeof parameter}`)
  })
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function'
}

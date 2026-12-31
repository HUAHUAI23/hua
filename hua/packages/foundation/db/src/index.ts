import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, copyFileSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementResultingChanges } from 'node:sqlite'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { DummyDriver, Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler, type CompiledQuery, type QueryCreator } from 'kysely'
import { DATA_VERSION, dataVersionStatus } from './data-version.ts'
import { tryDataLock, type DataHolder, type DataProgram } from './data-lock.ts'

export { DATA_PROGRAMS, type DataHolder, type DataProgram } from './data-lock.ts'

/** Stable failures raised by `@hua/db`. */
export const HUA_DB_ERROR_CODES = [
  'HUA_DB_CORRUPT',
  'HUA_DB_DATA_INCOMPATIBLE',
  'HUA_DB_MODULE_TOO_NEW',
  'HUA_DB_MIGRATION_INVALID',
  'HUA_DB_MIGRATION_FAILED',
  'HUA_DB_BACKUP_FAILED',
  'HUA_DB_RESTORE_FAILED',
  'HUA_DB_NESTED_TRANSACTION',
  'HUA_DB_TRANSACTION_ENDED',
  'HUA_DB_ASYNC_CALLBACK',
  'HUA_DB_TABLE_NOT_SYNCABLE',
  'HUA_DB_SYNCABLE_FIELD_MANAGED',
  'HUA_DB_ROW_NOT_FOUND',
  'HUA_DB_READ_ONLY',
  'HUA_DB_ROLLBACK_FAILED',
  'HUA_DB_IN_USE',
] as const

/** Stable database failure code. */
export type HuaDbErrorCode = typeof HUA_DB_ERROR_CODES[number]

/** One module version, identifying an applied migration or the migration that failed. */
export interface MigrationRef {
  readonly module: string
  readonly version: number
}

/** Failure with a stable code, plus backup paths and the affected module version when known. */
export class HuaDbError extends HarnessError {
  override readonly code: HuaDbErrorCode

  constructor(
    message: string,
    code: HuaDbErrorCode,
    options?: ErrorOptions,
    readonly backupFiles?: readonly string[],
    readonly migration?: MigrationRef,
    /** Estimated free space for the temporary pre-update backup, including pages still in WAL. */
    readonly requiredBytes?: number,
  ) {
    super(message, code, options)
    this.name = 'HuaDbError'
    this.code = code
  }
}

/** 另一个进程正在使用同一数据目录，本进程没有打开数据库。 */
export class HuaDataInUseError extends HuaDbError {
  /**
   * @param path - 被占用的数据库路径。
   * @param holder - 占用者登记的信息，读不到时为空。
   */
  constructor(path: string, readonly holder: DataHolder | undefined) {
    super(`Hua data is in use by ${holder === undefined ? 'another process' : `${holder.program} (pid ${String(holder.pid)})`}: ${path}`, 'HUA_DB_IN_USE')
    this.name = 'HuaDataInUseError'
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

/** Every migration of one module, as listed for `migrateAll`. */
export interface ModuleMigrations {
  readonly module: string
  readonly migrations: readonly ModuleMigration[]
}

/** Migrations committed by one `migrateAll` call, in execution order. */
export interface MigrationReport {
  readonly applied: readonly MigrationRef[]
}

/** Result of `upgradeDatabase`; `backupFile` is absent when no backup was needed. */
export interface UpgradeReport extends MigrationReport {
  readonly backupFile?: string
}

/** Limits applied to pre-update backups once a version is confirmed; a backup must satisfy both to be kept. */
export interface UpdateBackupRetention {
  readonly count: number
  readonly maxAgeMs: number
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

/**
 * 在独占目录后检查开发期数据版本，不创建数据库，不执行迁移。
 * @param path - 数据库文件。
 * @returns 是否需要初始化新库。
 * @throws HuaDbError 旧测试数据或来自新版的数据不能由当前程序打开。
 */
export function checkDataVersion(path: string): boolean {
  const status = dataVersionStatus(path)
  if (status === 'newer') throw new HuaDbError('这份数据来自更新的版本，请先更新应用。', 'HUA_DB_MODULE_TOO_NEW')
  if (status === 'incompatible') {
    throw new HuaDbError(`这份测试数据来自旧版本，无法继续使用。请先退出所有使用这份数据的程序，将整个数据目录「${dirname(path)}」改名保留，再重新启动。需要重新填写模型连接和密钥。工作区文件夹中的用户文件不受影响。`, 'HUA_DB_DATA_INCOMPATIBLE')
  }
  return status === 'new'
}

const LOCK_RETRY_MS = 200

/**
 * 在打开或升级数据库之前独占数据目录，持有到调用释放函数或进程退出。
 * 同一进程内可以重复取得，随后启动的 `hua-db` 插件共用这把锁。
 * @param path - `resolveConfig` 得到的数据库路径。
 * @param program - 当前程序，供被拒绝的一方显示。
 * @param waitMs - 占用者不是命令行时最多等待的毫秒数，用于等上一个桌面 Host 退出。命令行任务可能运行很久，始终立即报告。
 * @param signal - 提供时，取消会中断等待并阻止再次取锁。省略时等待到超时。
 * @returns 可重复调用的释放函数。
 * @throws HuaDataInUseError 仍被其他进程占用。
 */
export async function claimDataDirectory(path: string, program: DataProgram, waitMs = 0, signal?: AbortSignal): Promise<() => void> {
  const deadline = Date.now() + waitMs
  for (;;) {
    signal?.throwIfAborted()
    const lock = tryDataLock(path, program)
    if (lock.release !== undefined) return lock.release
    if (lock.holder?.program === 'cli' || Date.now() >= deadline) throw new HuaDataInUseError(path, lock.holder)
    await sleep(LOCK_RETRY_MS, undefined, { signal })
  }
}

/**
 * Opens the database and registers the provider with Cordis.
 * @throws HuaDataInUseError before touching the database while another process uses the data directory.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  // 桌面版和命令行在启动插件之前已经取得锁并登记自己，单独取得时只会是浏览器界面。
  const lock = tryDataLock(resolved.path, 'web')
  if (lock.release === undefined) throw new HuaDataInUseError(resolved.path, lock.holder)
  const { release } = lock
  let database: HuaDatabase | undefined
  let timer: NodeJS.Timeout | undefined
  const dispose = () => {
    clearInterval(timer)
    try {
      database?.close()
    } finally {
      release()
    }
  }
  try {
    database = HuaDatabase.open(resolved)
    const logger = ctx.logger('hua-db')
    new HuaDbService(ctx, database)
    const connection = database
    ctx.effect(() => {
      const backup = () => {
        try {
          connection.backupIfDue()
        } catch (error) {
          logger.warn('Daily SQLite backup failed', { error })
        }
      }
      backup()
      timer = setInterval(backup, resolved.backupCheckIntervalMs)
      timer.unref()
      return dispose
    }, 'hua-db.backups')
  } catch (error) {
    dispose()
    throw error
  }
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
    const fresh = checkDataVersion(config.path)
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
        writer.exec('BEGIN IMMEDIATE')
        database.#createMetadataTables()
        if (fresh) writer.prepare("INSERT INTO hua_meta (key, value) VALUES ('data_version', ?)").run(String(DATA_VERSION))
        writer.exec('COMMIT')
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
    return query(createSession(this.#reader, false, () => undefined, this.#backupTables, this.#deviceId))
  }

  /** Stable per-database device identifier generated on first open. */
  get deviceId(): string { return this.#deviceId }

  /**
   * Runs a synchronous write callback inside an immediate transaction.
   * SQLite can end the transaction early, for example on an `OR ROLLBACK` conflict. Every later session
   * call then throws `HUA_DB_TRANSACTION_ENDED`, because its write would commit on its own.
   */
  transaction<T>(callback: (session: SqliteSession) => T): T {
    if (this.#inTransaction) throw new HuaDbError('Nested database transactions are not supported', 'HUA_DB_NESTED_TRANSACTION')
    this.#writer.exec('BEGIN IMMEDIATE')
    this.#inTransaction = true
    let active = true
    const assertUsable = () => {
      if (!active) throw new HuaDbError('Database transaction session is no longer active', 'HUA_DB_ASYNC_CALLBACK')
      if (!this.#writer.isTransaction) throw new HuaDbError('SQLite has already ended this transaction', 'HUA_DB_TRANSACTION_ENDED')
    }
    try {
      const result = callback(createSession(this.#writer, true, assertUsable, this.#backupTables, this.#deviceId))
      assertSynchronous(result, 'Database transaction callbacks must be synchronous')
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
    const { appliedVersion, pending } = this.read((session) => planModule(session, module, migrations))
    if (pending.length && appliedVersion > 0 && !this.#migrationBackupCreated) {
      this.backup()
      this.#migrationBackupCreated = true
    }
    for (const migration of pending) {
      this.transaction((session) => {
        applyMigration(session, module, migration)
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
    this.#writeCheckedBackup(filename)
    pruneBackups(this.#config.backupDirectory, this.#config.backupRetention, filename)
    return filename
  }

  /**
   * Writes `pre-update-{from}-{to}.db`, replacing a backup of the same name from an earlier attempt.
   * `from` is the last confirmed version, or `unknown`. Daily retention never removes this file.
   * @param toVersion - application version about to migrate the database.
   * @returns path of the checked backup.
   * @throws HuaDbError `HUA_DB_BACKUP_FAILED`; an existing backup of the same name is left untouched.
   */
  backupBeforeUpdate(toVersion: string): string {
    assertAppVersion(toVersion)
    const stored = this.read((session) => session.get('SELECT value FROM hua_meta WHERE key = ?', [APP_VERSION_KEY])?.value)
    const fromVersion = typeof stored === 'string' && APP_VERSION_PATTERN.test(stored) ? stored : 'unknown'
    const filename = join(this.#config.backupDirectory, `${UPDATE_BACKUP_PREFIX}${fromVersion}-${toVersion}.db`)
    const temporary = `${filename}.tmp`
    let requiredBytes: number | undefined
    try {
      const size = this.#writer.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()').get()
      if (typeof size?.bytes === 'number') requiredBytes = size.bytes
      rmSync(temporary, { force: true })
      this.#writeCheckedBackup(temporary)
      renameSync(temporary, filename)
    } catch (error) {
      throw new HuaDbError('Pre-update SQLite backup failed', 'HUA_DB_BACKUP_FAILED', { cause: error }, undefined, undefined, requiredBytes)
    }
    return filename
  }

  /**
   * Records the version that started successfully, then prunes pre-update backups. Call it only after
   * a successful start: failed updates must keep their backups.
   * @param version - running application version, used as `from` in the next pre-update backup.
   * @param retention - limits applied to the existing pre-update backups.
   */
  confirmAppVersion(version: string, retention: UpdateBackupRetention): void {
    assertAppVersion(version)
    if (!Number.isSafeInteger(retention.count) || retention.count < 1) throw new RangeError('retention.count must be a positive integer')
    if (!Number.isSafeInteger(retention.maxAgeMs) || retention.maxAgeMs < 0) throw new RangeError('retention.maxAgeMs must be a non-negative integer')
    this.transaction((session) => {
      session.run('INSERT INTO hua_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [APP_VERSION_KEY, version])
    })
    pruneUpdateBackups(this.#config.backupDirectory, retention)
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

  /** Writes and checks a backup at an unused path; removes the partial file on failure. */
  #writeCheckedBackup(filename: string): void {
    try {
      this.#writer.prepare('VACUUM INTO ?').run(filename)
      const backup = new DatabaseSync(filename, { readOnly: true })
      try {
        const result = backup.prepare('PRAGMA quick_check').get()
        if (result?.quick_check !== 'ok') {
          throw new HuaDbError(`SQLite backup quick_check failed: ${String(result?.quick_check)}`, 'HUA_DB_CORRUPT', undefined,
            listRecentBackups(this.#config.backupDirectory, this.#config.backupRetention))
        }
      } finally {
        backup.close()
      }
      syncFile(filename)
    } catch (error) {
      rmSync(filename, { force: true })
      throw error
    }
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

/**
 * Applies the pending migrations of every listed module in one transaction, in list order.
 * Modules that are stored in the database but not listed are left alone. Repeated calls have no effect.
 * It does not create a backup; `upgradeDatabase` does.
 * @param database - open host database without an active transaction.
 * @param modules - complete migration list of every module, each module once.
 * @returns the committed migrations, empty when nothing was pending.
 * @throws HuaDbError with the database unchanged. `HUA_DB_MIGRATION_FAILED` carries the failing
 * `migration`, except when SQLite fails outside a migration, for example while committing.
 */
export function migrateAll(database: HuaDatabase, modules: readonly ModuleMigrations[]): MigrationReport {
  try {
    return database.transaction((session) => {
      const applied: MigrationRef[] = []
      for (const { module, migration } of planMigrations(session, modules)) {
        const reference: MigrationRef = { module, version: migration.version }
        try {
          applyMigration(session, module, migration)
        } catch (error) {
          throw new HuaDbError(`Migration ${module}@${migration.version} failed`, 'HUA_DB_MIGRATION_FAILED', { cause: error }, undefined, reference)
        }
        applied.push(reference)
      }
      return { applied }
    })
  } catch (error) {
    if (error instanceof HuaDbError) throw error
    throw new HuaDbError('Database migration failed', 'HUA_DB_MIGRATION_FAILED', { cause: error })
  }
}

/**
 * Backs up and migrates the database before plugins start. The backup is skipped when nothing is
 * pending and for a new database without migration history. A failed backup prevents migration.
 * @param database - open host database without an active transaction.
 * @param modules - complete migration list of every module, each module once.
 * @param appVersion - running application version, used in the backup file name.
 * @returns the committed migrations and the backup path, if one was written.
 * @throws HuaDbError with the database unchanged.
 */
export function upgradeDatabase(database: HuaDatabase, modules: readonly ModuleMigrations[], appVersion: string): UpgradeReport {
  assertAppVersion(appVersion)
  if (!needsUpgrade(database, modules)) return migrateAll(database, modules)
  const backupFile = database.backupBeforeUpdate(appVersion)
  return { ...migrateAll(database, modules), backupFile }
}

/**
 * Whether existing data must be backed up and migrated before plugins start. A new database without migration
 * history only needs its tables created, so it does not count.
 * @param database - open host database without an active transaction.
 * @param modules - complete migration list of every module, each module once.
 * @returns true while an existing database has unapplied migrations.
 * @throws HuaDbError when a newer release wrote the database.
 */
export function needsUpgrade(database: HuaDatabase, modules: readonly ModuleMigrations[]): boolean {
  return database.read(session => planMigrations(session, modules).length > 0
    && session.get('SELECT 1 AS found FROM hua_migrations LIMIT 1') !== undefined)
}

const TASK_RESTORE_KEYS = {
  'gen-tasks': 'pending_task_restore',
  flows: 'pending_flow_restore',
}

/**
 * 在任务启动事务中领取恢复标记。事务回滚时标记也会恢复。
 * @param session - 重新调度前的写会话。
 * @param owner - 独立恢复其持久队列的服务。
 * @returns 本次启动是否需要先处理备份中的任务。
 */
export function consumeTaskRestore(session: SqliteSession, owner: keyof typeof TASK_RESTORE_KEYS): boolean {
  return Number(session.run('DELETE FROM hua_meta WHERE key = ?', [TASK_RESTORE_KEYS[owner]]).changes) === 1
}

/**
 * 仅在 Host 已停止且用户确认后调用。备份和被替换的文件均保留。
 * @param config - Host 使用的数据库和备份路径。
 * @param backupFile - 备份目录中的每日或更新前备份的完整路径。
 * @returns 保存原数据库及其附属文件的目录。
 * @throws HuaDbError 恢复失败时禁止启动 Host。回滚失败时保留已移走的文件供人工恢复。
 */
export function restoreDatabase(config: ResolvedConfig, backupFile: string): string {
  validateConfig(config)
  try {
    const selected = readdirSync(config.backupDirectory, { withFileTypes: true }).find(entry =>
      entry.isFile() && (entry.name.startsWith('hua-') || entry.name.startsWith(UPDATE_BACKUP_PREFIX))
      && entry.name.endsWith('.db') && join(config.backupDirectory, entry.name) === backupFile)
    if (!selected || backupFile === config.path) throw new Error('Invalid Hua backup selection')

    const staging = mkdtempSync(join(dirname(config.path), '.hua-restore-'))
    try {
      const candidate = join(staging, basename(config.path))
      copyFileSync(backupFile, candidate)
      prepareRestore(candidate, config)
      const timestamp = new Date().toISOString().replaceAll(':', '-')
      const replaced = mkdtempSync(join(config.backupDirectory, `replaced-${timestamp}-`))
      replaceDatabase(config.path, candidate, replaced)
      return replaced
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  } catch (error) {
    if (error instanceof HuaDbError) throw error
    throw new HuaDbError('SQLite backup restore failed', 'HUA_DB_RESTORE_FAILED', { cause: error })
  }
}

function prepareRestore(candidate: string, config: ResolvedConfig): void {
  const copy = new DatabaseSync(candidate)
  try {
    assertIntegrity(copy, config)
    // 空文件和其他 SQLite 数据库也可能通过 quick_check。
    if (!copy.prepare("SELECT value FROM hua_meta WHERE key = 'device_id'").get()?.value) {
      throw new Error('Missing Hua database identity')
    }
    copy.prepare('SELECT module, version FROM hua_migrations LIMIT 1').get()
    if (dataVersionStatus(candidate) !== 'current') throw new Error('Incompatible Hua backup')
    // 标记必须随主文件一起换名，不能留在临时目录中的 WAL 里。
    copy.exec('PRAGMA journal_mode = DELETE')
    const mark = copy.prepare("INSERT OR REPLACE INTO hua_meta(key, value) VALUES (?, '1')")
    for (const key of Object.values(TASK_RESTORE_KEYS)) mark.run(key)
  } finally {
    copy.close()
  }
  syncFile(candidate)
}

function replaceDatabase(path: string, candidate: string, replaced: string): void {
  const moved: string[] = []
  try {
    for (const file of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (!info) continue
      if (!info.isFile()) throw new Error('Expected a regular SQLite file')
      renameSync(file, join(replaced, basename(file)))
      moved.push(file)
    }
    renameSync(candidate, path)
  } catch (error) {
    try {
      for (const file of moved.reverse()) renameSync(join(replaced, basename(file)), file)
    } catch (rollbackError) {
      throw new HuaDbError(`Original SQLite files remain in ${replaced}`, 'HUA_DB_ROLLBACK_FAILED', {
        cause: new AggregateError([error, rollbackError]),
      })
    }
    throw error
  }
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
  assertUsable: () => void,
  backupTables: ReadonlyMap<string, string>,
  deviceId: string,
): SqliteSession {
  return {
    run(sql, parameters = []) {
      assertUsable()
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.run(...parameters) : statement.run({ ...parameters })
    },
    all(sql, parameters = []) {
      assertUsable()
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.all(...parameters) : statement.all({ ...parameters })
    },
    get(sql, parameters = []) {
      assertUsable()
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.get(...parameters) : statement.get({ ...parameters })
    },
    exec(sql) {
      assertUsable()
      database.exec(sql)
    },
    writeSyncable(table, row) {
      assertUsable()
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

/** Compares one module with its stored version; throws `HUA_DB_MODULE_TOO_NEW` when the database is ahead. */
function planModule(session: SqliteSession, module: string, migrations: readonly ModuleMigration[]): {
  readonly appliedVersion: number
  readonly pending: readonly ModuleMigration[]
} {
  const appliedVersion = Number(session.get('SELECT MAX(version) AS version FROM hua_migrations WHERE module = ?', [module])?.version ?? 0)
  if (appliedVersion > (migrations.at(-1)?.version ?? 0)) {
    throw new HuaDbError(`Database module ${module} version ${appliedVersion} is newer than supported`, 'HUA_DB_MODULE_TOO_NEW',
      undefined, undefined, { module, version: appliedVersion })
  }
  return { appliedVersion, pending: migrations.filter((migration) => migration.version > appliedVersion) }
}

function planMigrations(session: SqliteSession, modules: readonly ModuleMigrations[]): { module: string; migration: ModuleMigration }[] {
  const seen = new Set<string>()
  for (const { module, migrations } of modules) {
    validateMigrations(module, migrations)
    if (seen.has(module)) throw migrationError(`Migrations for ${module} are listed more than once`)
    seen.add(module)
  }
  return modules.flatMap(({ module, migrations }) =>
    planModule(session, module, migrations).pending.map((migration) => ({ module, migration })))
}

function applyMigration(session: SqliteSession, module: string, migration: ModuleMigration): void {
  assertSynchronous(migration.up(session), 'Database migration callbacks must be synchronous')
  session.run('INSERT INTO hua_migrations (module, version, applied_at) VALUES (?, ?, ?)', [module, migration.version, Date.now()])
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

const APP_VERSION_KEY = 'app_version'
const UPDATE_BACKUP_PREFIX = 'pre-update-'
/** Accepts semver characters only, so a version is always safe inside a file name. */
const APP_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

function assertAppVersion(version: string): void {
  if (!APP_VERSION_PATTERN.test(version)) throw new TypeError('Application version must contain only semver characters')
}

function pruneUpdateBackups(directory: string, retention: UpdateBackupRetention): void {
  const names = readdirSync(directory).filter((file) => file.startsWith(UPDATE_BACKUP_PREFIX))
  // An interrupted backup can leave its temporary file behind.
  for (const file of names) if (file.endsWith('.db.tmp')) rmSync(join(directory, file), { force: true })
  const oldest = Date.now() - retention.maxAgeMs
  const backups = names.filter((file) => file.endsWith('.db'))
    .map((file) => join(directory, file))
    .map((path) => ({ path, modifiedAt: statSync(path).mtimeMs }))
    .sort((left, right) => right.modifiedAt - left.modifiedAt)
  for (const [index, backup] of backups.entries()) {
    if (index >= retention.count || backup.modifiedAt < oldest) rmSync(backup.path, { force: true })
  }
}

function syncFile(path: string): void {
  const descriptor = openSync(path, 'r+')
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function assertSynchronous(result: unknown, message: string): void {
  if (!isPromiseLike(result)) return
  void Promise.resolve(result).catch((callbackError: unknown) => { void callbackError })
  throw new HuaDbError(message, 'HUA_DB_ASYNC_CALLBACK')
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

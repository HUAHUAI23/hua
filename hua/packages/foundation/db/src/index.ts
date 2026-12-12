import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementResultingChanges } from 'node:sqlite'
import { DummyDriver, Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler, type CompiledQuery, type QueryCreator } from 'kysely'

/** Values accepted by a synchronous SQLite statement. */
export type SqliteParameters = readonly SQLInputValue[] | Readonly<Record<string, SQLInputValue>>

/** Row returned by a synchronous SQLite query. */
export type SqliteRow = Record<string, SQLOutputValue>

/** SQLite write result, including the affected-row count. */
export type SqliteRunResult = StatementResultingChanges

/** SQLite SQL compiled from a Kysely query, with parameters checked for node:sqlite. */
export interface CompiledSqlQuery<O = unknown> {
  readonly sql: string
  readonly parameters: readonly SQLInputValue[]
  readonly result?: O
}

/** A synchronous database session used by reads, writes, and migrations. */
export interface SqliteSession {
  /** Executes a statement and returns its affected-row metadata. */
  run(sql: string, parameters?: SqliteParameters): SqliteRunResult
  /** Returns every row produced by a query. */
  all(sql: string, parameters?: SqliteParameters): SqliteRow[]
  /** Returns the first row produced by a query, or undefined. */
  get(sql: string, parameters?: SqliteParameters): SqliteRow | undefined
  /** Executes DDL or multiple SQL statements without parameters. */
  exec(sql: string): void
}

/** Compiles a Kysely query with SQLite syntax without exposing an execution driver. */
export function compileQuery<DB, O>(build: (creator: QueryCreator<DB>) => { compile(): CompiledQuery<O> }): CompiledSqlQuery<O> {
  const kysely = new Kysely<DB>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (database: Kysely<DB>) => new SqliteIntrospector(database),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  })
  const compiled = build(kysely).compile()
  return { sql: compiled.sql, parameters: toSqliteParameters(compiled.parameters) }
}

/** A versioned migration owned by one module. */
export interface ModuleMigration {
  readonly module: string
  readonly version: number
  readonly up: (session: SqliteSession) => unknown
}

/** A table registered for cloud-space backup and outbox tracking. */
export interface BackupTable {
  readonly table: string
  readonly entityType: string
}

/** Backup and connection settings for the local database. */
export interface Config {
  readonly filename: string
  readonly backupDirectory: string
  readonly backupRetention?: number
  readonly busyTimeoutMs?: number
}

/** Input for one atomic write to a registered syncable table. */
export interface SyncableWrite {
  readonly table: string
  readonly entityId: string
  readonly rev: number
  readonly operation: 'upsert' | 'delete'
  readonly write: (session: SqliteSession) => unknown
}

/** SQLite host database and its synchronous query/migration services. */
export class HuaDatabase {
  readonly #writer: DatabaseSync
  readonly #reader: DatabaseSync
  readonly #config: Required<Config>
  readonly #backupTables = new Map<string, string>()
  #inTransaction = false

  private constructor(writer: DatabaseSync, reader: DatabaseSync, config: Required<Config>) {
    this.#writer = writer
    this.#reader = reader
    this.#config = config
  }

  /** Opens SQLite, enables WAL, runs ordered migrations, and creates a daily backup when due. */
  static async open(config: Config, migrations: readonly ModuleMigration[] = []): Promise<HuaDatabase> {
    const resolved: Required<Config> = {
      ...config,
      backupRetention: config.backupRetention ?? 7,
      busyTimeoutMs: config.busyTimeoutMs ?? 5_000,
    }
    validateConfig(resolved)
    await mkdir(dirname(resolved.filename), { recursive: true })
    await mkdir(resolved.backupDirectory, { recursive: true })

    const writer = new DatabaseSync(resolved.filename)
    try {
      writer.exec(`PRAGMA busy_timeout = ${resolved.busyTimeoutMs}`)
      writer.exec('PRAGMA journal_mode = WAL')
      writer.exec('PRAGMA foreign_keys = ON')
      writer.exec('PRAGMA synchronous = NORMAL')
      const reader = new DatabaseSync(resolved.filename, { readOnly: true })
      try {
        reader.exec(`PRAGMA busy_timeout = ${resolved.busyTimeoutMs}`)
        reader.exec('PRAGMA query_only = ON')
        const integrity = reader.prepare('PRAGMA quick_check').get() as SqliteRow | undefined
        if (integrity?.quick_check !== 'ok') throw new Error(`SQLite quick_check failed: ${String(integrity?.quick_check)}`)
        const database = new HuaDatabase(writer, reader, resolved)
        database.#createMigrationTable()
        const migrated = await database.#runMigrations(migrations)
        await database.#backupIfDue(migrated)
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

  /** Executes compiled SQL on the dedicated read-only connection. */
  read<T>(query: CompiledSqlQuery<T>): T[] {
    return sessionFor(this.#reader).all(query.sql, query.parameters) as T[]
  }

  /** Writes in an immediate transaction, rolling back if the callback throws. */
  transaction<T>(callback: (session: SqliteSession) => T): T {
    if (this.#inTransaction) throw new Error('Nested database transactions are not supported')
    this.#writer.exec('BEGIN IMMEDIATE')
    this.#inTransaction = true
    let active = true
    const session = sessionFor(this.#writer, () => active)
    try {
      const result = callback(session)
      if (isPromiseLike(result)) throw new Error('Database transaction callbacks must be synchronous')
      this.#writer.exec('COMMIT')
      return result
    } catch (error) {
      this.#writer.exec('ROLLBACK')
      throw error
    } finally {
      active = false
      this.#inTransaction = false
    }
  }

  /** Registers a table and its entity type for atomic outbox writes. */
  registerBackupTable(table: BackupTable): void {
    validateIdentifier(table.table, 'table')
    validateIdentifier(table.entityType, 'entity type')
    const existing = this.#backupTables.get(table.table)
    if (existing !== undefined && existing !== table.entityType) {
      throw new Error(`Backup table ${table.table} is already registered as ${existing}`)
    }
    this.#backupTables.set(table.table, table.entityType)
  }

  /** Writes one registered entity and its cloud outbox record in the same transaction. */
  writeSyncable(write: SyncableWrite): void {
    const entityType = this.#backupTables.get(write.table)
    if (!entityType) throw new Error(`Backup table ${write.table} has not been registered`)
    if (!Number.isSafeInteger(write.rev) || write.rev < 1) throw new RangeError('rev must be a positive safe integer')
    if (!write.entityId) throw new TypeError('entityId must not be empty')

    this.transaction((session) => {
      const result = write.write(session)
      if (isPromiseLike(result)) throw new Error('Syncable write callbacks must be synchronous')
      session.run(
        `INSERT INTO cloud_outbox (id, entity_type, entity_id, rev, op, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [randomUUID(), entityType, write.entityId, write.rev, write.operation, Date.now()],
      )
    })
  }

  /** Creates a consistent VACUUM INTO backup and removes older files beyond retention. */
  async backup(): Promise<string> {
    const filename = join(this.#config.backupDirectory, `hua-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}.db`)
    this.#writer.prepare('VACUUM INTO ?').run(filename)
    const backup = new DatabaseSync(filename, { readOnly: true })
    try {
      const result = backup.prepare('PRAGMA quick_check').get() as SqliteRow | undefined
      if (result?.quick_check !== 'ok') throw new Error(`SQLite backup quick_check failed: ${String(result?.quick_check)}`)
    } catch (error) {
      backup.close()
      await rm(filename, { force: true })
      throw error
    }
    backup.close()
    await this.#pruneBackups(filename)
    return filename
  }

  /** Closes both SQLite connections. */
  close(): void {
    this.#reader.close()
    this.#writer.close()
  }

  #createMigrationTable(): void {
    this.#writer.exec(`
      CREATE TABLE IF NOT EXISTS hua_migrations (
        module TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        applied_at INTEGER NOT NULL,
        PRIMARY KEY (module, version)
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
  }

  async #runMigrations(migrations: readonly ModuleMigration[]): Promise<boolean> {
    const ordered = [...migrations].sort((left, right) => left.module.localeCompare(right.module) || left.version - right.version)
    validateMigrations(ordered)
    const applied = this.#writer.prepare('SELECT module, MAX(version) AS version FROM hua_migrations GROUP BY module').all() as SqliteRow[]
    const latest = new Map(applied.map((row) => [String(row.module), Number(row.version)]))
    const supported = new Map<string, number>()
    for (const migration of ordered) supported.set(migration.module, migration.version)
    for (const [module, version] of latest) {
      if (version > (supported.get(module) ?? 0)) throw new Error(`Database module ${module} version ${version} is newer than supported`)
    }

    const pending = ordered.filter((migration) => migration.version > (latest.get(migration.module) ?? 0))
    if (pending.length && Number(this.#writer.prepare('PRAGMA page_count').get()?.page_count ?? 0) > 1) await this.backup()
    for (const migration of pending) {
      this.transaction((session) => {
        const result = migration.up(session)
        if (isPromiseLike(result)) throw new Error('Database migration callbacks must be synchronous')
        session.run('INSERT INTO hua_migrations (module, version, applied_at) VALUES (?, ?, ?)', [migration.module, migration.version, Date.now()])
      })
    }
    return pending.length > 0
  }

  async #backupIfDue(force: boolean): Promise<void> {
    const files = await readdir(this.#config.backupDirectory)
    const today = new Date().toISOString().slice(0, 10)
    if (!force && files.some((file) => file.startsWith(`hua-${today}`) && file.endsWith('.db'))) return
    if (Number(this.#writer.prepare('PRAGMA page_count').get()?.page_count ?? 0) > 1) await this.backup()
  }

  async #pruneBackups(newest: string): Promise<void> {
    const files = (await readdir(this.#config.backupDirectory))
      .filter((file) => file.startsWith('hua-') && file.endsWith('.db'))
      .map((file) => join(this.#config.backupDirectory, file))
      .sort((left, right) => right.localeCompare(left))
    const keep = new Set([newest, ...files.filter((file) => file !== newest).slice(0, this.#config.backupRetention - 1)])
    for (const file of files) if (!keep.has(file)) await rm(file, { force: true })
  }
}

function sessionFor(database: DatabaseSync, isActive: () => boolean = () => true): SqliteSession {
  return {
    run(sql, parameters = []) {
      assertSessionActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.run(...parameters) : statement.run({ ...parameters })
    },
    all(sql, parameters = []) {
      assertSessionActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.all(...parameters) : statement.all({ ...parameters })
    },
    get(sql, parameters = []) {
      assertSessionActive(isActive)
      const statement = database.prepare(sql)
      return isParameterList(parameters) ? statement.get(...parameters) : statement.get({ ...parameters })
    },
    exec(sql) {
      assertSessionActive(isActive)
      database.exec(sql)
    },
  }
}

function assertSessionActive(isActive: () => boolean): void {
  if (!isActive()) throw new Error('Database transaction session is no longer active')
}

function isParameterList(parameters: SqliteParameters): parameters is readonly SQLInputValue[] {
  return Array.isArray(parameters)
}

function toSqliteParameters(parameters: readonly unknown[]): readonly SQLInputValue[] {
  return parameters.map((parameter) => {
    if (parameter === null || typeof parameter === 'string' || typeof parameter === 'number' || typeof parameter === 'bigint') return parameter
    if (ArrayBuffer.isView(parameter)) {
      return Uint8Array.from(new Uint8Array(parameter.buffer, parameter.byteOffset, parameter.byteLength))
    }
    throw new TypeError(`Unsupported SQLite parameter type: ${typeof parameter}`)
  })
}

function validateConfig(config: Required<Config>): void {
  if (!config.filename || config.filename === ':memory:') throw new TypeError('filename must be a persistent SQLite path')
  if (!config.backupDirectory) throw new TypeError('backupDirectory must not be empty')
  if (!Number.isSafeInteger(config.backupRetention) || config.backupRetention < 1) throw new RangeError('backupRetention must be a positive integer')
  if (!Number.isSafeInteger(config.busyTimeoutMs) || config.busyTimeoutMs < 0) throw new RangeError('busyTimeoutMs must be a non-negative integer')
}

function validateIdentifier(value: string, label: string): void {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new TypeError(`${label} must be a lowercase SQL identifier`)
}

function validateMigrations(migrations: readonly ModuleMigration[]): void {
  let previousModule = ''
  let previousVersion = 0
  for (const migration of migrations) {
    validateIdentifier(migration.module, 'migration module')
    if (migration.module !== previousModule) {
      previousModule = migration.module
      previousVersion = 0
    }
    if (!Number.isSafeInteger(migration.version) || migration.version !== previousVersion + 1) {
      throw new Error(`Migrations for ${migration.module} must be contiguous and start at version 1`)
    }
    previousVersion = migration.version
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function'
}

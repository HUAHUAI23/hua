# @hua/db

Host SQLite provider for synchronous reads and transactions, ordered module migrations, local backups and atomic `cloud_outbox` writes.

## Database and transactions

The provider owns one `DatabaseSync` writer and one read-only connection. The writer uses WAL and `synchronous=NORMAL`. Writes use `BEGIN IMMEDIATE` and execute synchronously. Transaction callbacks must not perform network or filesystem work. Nested transactions throw. A callback error rolls the transaction back before it is rethrown. SQLite can also end the transaction itself, for example on an `INSERT OR ROLLBACK` conflict; every later session call then throws `HUA_DB_TRANSACTION_ENDED`, even if the callback caught the original error.

Kysely 0.29.9 builds SQLite query builders and compiles them with its SQLite compiler components plus `DummyDriver`. `compileQuery` returns SQL and checked parameters without exposing Kysely execution methods. Pass compiled SELECT SQL to `read` or pass compiled SQL to a synchronous session in `transaction`.

SQLite integers are returned as JavaScript numbers. `node:sqlite` rejects integer values outside the safe number range instead of silently losing precision. Callers that need larger integers must keep them as decimal text.

## Migrations and backups

桌面 hua profile 的迁移清单由 `@hua/hua-base/migrations` 导出。新增模块时导出独立的 `./migrations` 入口，在 `HUA_MIGRATIONS` 中按依赖顺序登记，并在插件的 `registerMigrations` 中复用同一组迁移。迁移只能使用传入的 SQLite 会话，不能依赖插件已启动。首次创建助手会话时才加载的模块也要登记。

Each module registers contiguous migration versions with `ctx.huaDb.registerMigrations(module, migrations)`. Registration immediately applies that module's pending migrations. DDL and its migration record commit in the same transaction. Only registered modules are checked, so disabled modules retain their schema and migration records. A registered module with a newer stored version fails with `HUA_DB_MODULE_TOO_NEW`.

`migrateAll(database, modules)` applies the pending migrations of all listed modules in one transaction, in list order. Any failure undoes every module and throws `HuaDbError`; `HUA_DB_MIGRATION_FAILED` carries the failing `migration` (`module` and `version`) and the original error as `cause`. Migrations must not execute `BEGIN`, `COMMIT` or `ROLLBACK`: a `COMMIT` would persist the earlier modules.

`upgradeDatabase(database, modules, appVersion)` is the entry point for use before plugins start. It writes a pre-update backup and then calls `migrateAll`. Nothing pending means no backup and no write, and a new database without migration history is migrated without a backup. 备份失败时抛出 `HUA_DB_BACKUP_FAILED` 并停止迁移。可读取页信息时，`requiredBytes` 按当前数据库页数乘以页大小估算临时备份所需空间，包含尚未写回主文件的页。

Pre-update backups are named `pre-update-{from}-{to}.db`, and a retry replaces the file of the same name. `from` is the version last recorded by `confirmAppVersion(version, retention)`, or `unknown`. Only `confirmAppVersion` removes pre-update backups, so call it after a successful start; daily retention ignores them.

The provider backs up before pending migrations and once daily with `VACUUM INTO`, checks backups with `quick_check`, and retains the newest seven files by default. `backupRetention`, `busyTimeoutMs`, and `backupCheckIntervalMs` are configurable. `openTestDatabase()` creates an isolated temporary database and returns a cleanup function.

用户确认且 Host 停止后，调用 `restoreDatabase(config, backupFile)`，传入备份目录内的每日或更新前备份完整路径。它先校验临时副本并分别写入生成任务和流程的恢复标记，再将原库与 WAL、SHM、回滚日志移到返回的 `backups/replaced-*/` 目录。自动清理保留这个目录。生成任务和流程服务各自在启动写事务中调用 `consumeTaskRestore(session, owner)`，将本服务的标记删除与状态更新一起提交。恢复失败时保持 Host 停止，若报告 `HUA_DB_ROLLBACK_FAILED`，需从报错目录人工复原文件。

The first open generates a UUIDv7 device ID and stores it in `hua_meta`. `ctx.huaDb.deviceId` exposes the persisted identity. A process creates at most one migration backup, and a module's initial schema creation does not create a migration backup.

## Syncable records

Register cloud-space tables with `registerBackupTable`, then call `session.writeSyncable(table, row)` inside `ctx.huaDb.transaction()`. The write sets `created_at`, `updated_at`, `deleted_at`, `rev`, and `origin_device_id`, and inserts a unique `(entity_type, entity_id, rev)` row in `cloud_outbox` in that transaction. `{ id, deleted: true }` writes a tombstone. Task, cache, log, secret and other runtime-only tables do not use this method.

## Known limitations

The provider reports corruption and lists recent backups. `VACUUM INTO` runs synchronously on the Host thread, so large databases can block the application while backups run. A pre-update backup of a 1 GiB database took 11.2 seconds on the shared development server (2026-12-27), including `quick_check` and `fsync`.

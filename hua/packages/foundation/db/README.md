# @hua/db

Host SQLite provider for synchronous reads and transactions, ordered module migrations, local backups and atomic `cloud_outbox` writes.

## Database and transactions

The provider owns one `DatabaseSync` writer and one read-only connection. The writer uses WAL and `synchronous=NORMAL`. Writes use `BEGIN IMMEDIATE` and execute synchronously. Transaction callbacks must not perform network or filesystem work. Nested transactions throw. A callback error rolls the transaction back before it is rethrown. SQLite can also end the transaction itself, for example on an `INSERT OR ROLLBACK` conflict; every later session call then throws `HUA_DB_TRANSACTION_ENDED`, even if the callback caught the original error.

Kysely 0.29.9 builds SQLite query builders and compiles them with its SQLite compiler components plus `DummyDriver`. `compileQuery` returns SQL and checked parameters without exposing Kysely execution methods. Pass compiled SELECT SQL to `read` or pass compiled SQL to a synchronous session in `transaction`.

SQLite integers are returned as JavaScript numbers. `node:sqlite` rejects integer values outside the safe number range instead of silently losing precision. Callers that need larger integers must keep them as decimal text.

## 数据目录独占

同一时间只有一个进程可以打开 `hua.db`。画布和任务把序号与运行状态留在内存，两个 Host 共用目录会损坏数据。锁是对同目录 `hua.db.lock` 的 SQLite 独占事务，由系统持有，进程退出或崩溃时立即释放，不需要清理锁文件。`hua.db.lock.json` 记录占用者的程序名和进程号，只用于提示。

- 在恢复、升级数据库和启动插件之前调用 `claimDataDirectory(path, program, waitMs)`，持有到进程退出。桌面版、浏览器版和命令行都这样做。
- `hua-db` 插件在打开数据库之前也会取锁，同一进程内共用已持有的锁。打开数据库或注册插件失败时，只关闭本次连接并释放本次引用。`dsh hua` 浏览器界面只经过这一步。
- 被其他进程占用时抛出 `HuaDataInUseError`（`HUA_DB_IN_USE`），`holder` 为占用者，此时没有读写数据库。
- 桌面版异常退出后，它的 Host 最多还要 10 秒才退出。重新打开时最多等待 20 秒，收到关停请求或与桌面进程断连会中断等待，不再恢复或升级数据库。占用者是命令行时不等待。恢复窗口在已知时指出命令行任务、浏览器服务或桌面版，提供重试和退出。

加入这把锁之前的版本不会检查占用，命令行和桌面版需使用同一版本。

首次尝试重新开始时，桌面版在数据目录旁创建 `.{目录名}.restart.lock`。它的 SQLite 独占事务从核对旧库之前一直持有到改名和重建结束。改名前关闭目录内的数据库和锁连接，以便 Windows 允许改名。所有启动入口在恢复锁文件存在时先取得恢复锁，再取目录内的锁。首次恢复与普通启动并发时，普通启动在取得目录内的锁后复查恢复锁文件。两个锁文件都留在磁盘上，进程退出后系统释放事务。

## 开发期数据版本

首次创建数据库时在 `hua_meta` 的 `data_version` 中记录 `src/data-version.ts` 的 `DATA_VERSION`。直接修改已合并的迁移或移除已存字段时递增，单纯追加迁移不用递增。启动前在目录锁内检查，已有库缺少版本或版本不匹配时拒绝加载，处理办法见 [PLT-PKG §3.5](../../../docs/modules/PLT-PKG.md#35-数据升级)。

桌面主进程用 `@hua/db/recovery` 的 `planDataRestart(home)` 显示旧目录将保留的位置。用户确认后才执行 `run()`，此时再次独占目录和核对数据版本。返回 `preserved` 时旧数据已改名，不能重新执行改名。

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

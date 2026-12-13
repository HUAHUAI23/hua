# @hua/db

Host SQLite provider for synchronous reads and transactions, ordered module migrations, local backups and atomic `cloud_outbox` writes.

## Database and transactions

The provider owns one `DatabaseSync` writer and one read-only connection. The writer uses WAL and `synchronous=NORMAL`. Writes use `BEGIN IMMEDIATE` and execute synchronously. Transaction callbacks must not perform network or filesystem work. Nested transactions throw. A callback error rolls the transaction back before it is rethrown.

Kysely 0.29.9 builds SQLite query builders and compiles them with its SQLite compiler components plus `DummyDriver`. `compileQuery` returns SQL and checked parameters without exposing Kysely execution methods. Pass compiled SELECT SQL to `read` or pass compiled SQL to a synchronous session in `transaction`.

SQLite integers are returned as JavaScript numbers. `node:sqlite` rejects integer values outside the safe number range instead of silently losing precision. Callers that need larger integers must keep them as decimal text.

## Migrations and backups

Each module registers contiguous migration versions with `ctx.huaDb.registerMigrations(module, migrations)`. Registration immediately applies that module's pending migrations. DDL and its migration record commit in the same transaction. Only registered modules are checked, so disabled modules retain their schema and migration records. A registered module with a newer stored version fails with `HUA_DB_MODULE_TOO_NEW`.

The provider backs up before pending migrations and once daily with `VACUUM INTO`, checks backups with `quick_check`, and retains the newest seven files by default. `backupRetention`, `busyTimeoutMs`, and `backupCheckIntervalMs` are configurable. `openTestDatabase()` creates an isolated temporary database and returns a cleanup function.

The first open generates a UUIDv7 device ID and stores it in `hua_meta`. `ctx.huaDb.deviceId` exposes the persisted identity. A process creates at most one migration backup, and a module's initial schema creation does not create a migration backup.

## Syncable records

Register cloud-space tables with `registerBackupTable`, then call `session.writeSyncable(table, row)` inside `ctx.huaDb.transaction()`. The write sets `created_at`, `updated_at`, `deleted_at`, `rev`, and `origin_device_id`, and inserts a unique `(entity_type, entity_id, rev)` row in `cloud_outbox` in that transaction. `{ id, deleted: true }` writes a tombstone. Task, cache, log, secret and other runtime-only tables do not use this method.

## Known limitations

The provider reports corruption and lists recent backups, but an in-app restore workflow is not implemented. `VACUUM INTO` runs synchronously on the Host thread, so large databases can block the application while backups run. Estimate backup duration against expected database size.

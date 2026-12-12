# @hua/db

Host SQLite provider for synchronous reads and transactions, ordered module migrations, local backups and atomic `cloud_outbox` writes.

## Database and transactions

The provider owns one `DatabaseSync` writer and one read-only connection. The writer uses WAL and `synchronous=NORMAL`. Writes use `BEGIN IMMEDIATE` and execute synchronously. Transaction callbacks must not perform network or filesystem work. Nested transactions throw. A callback error rolls the transaction back before it is rethrown.

Kysely 0.29.9 builds SQLite query builders and compiles them with its SQLite compiler components plus `DummyDriver`. `compileQuery` returns SQL and checked parameters without exposing Kysely execution methods. Pass compiled SELECT SQL to `read` or pass compiled SQL to a synchronous session in `transaction`.

SQLite integers are returned as JavaScript numbers. `node:sqlite` rejects integer values outside the safe number range instead of silently losing precision. Callers that need larger integers must keep them as decimal text.

## Migrations and backups

Modules supply contiguous, increasing migration versions to `open`. DDL and the migration record commit in the same transaction. A database with a newer unsupported module version fails to open. Backups run before migrations and once daily with `VACUUM INTO`, pass `quick_check`, and retain the newest seven files by default. `backupRetention` and `busyTimeoutMs` are configurable.

## Syncable records

Use `writeSyncable` for tables registered as cloud-space backups. It commits the row statement and one unique `(entity_type, entity_id, rev)` outbox entry together. Task, cache, log, secret and other runtime-only tables do not use this method.

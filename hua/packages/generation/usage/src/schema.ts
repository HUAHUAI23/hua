import type { ModuleMigration } from '@hua/db'

/** Forward-only local usage table migration. */
export const USAGE_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE usage_records (
        id TEXT PRIMARY KEY NOT NULL,
        call_ref TEXT NOT NULL UNIQUE,
        session_id TEXT,
        task_id TEXT,
        connection_id TEXT,
        source TEXT NOT NULL CHECK (source IN ('byok','cloud')),
        model_key TEXT NOT NULL,
        metric TEXT NOT NULL,
        quantity REAL NOT NULL CHECK (quantity >= 0),
        cost_ref REAL,
        latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
        outcome TEXT NOT NULL CHECK (outcome IN ('succeeded','failed','cancelled','unknown')),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX usage_records_session_created ON usage_records(session_id, created_at);
      CREATE INDEX usage_records_created ON usage_records(created_at);
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec('ALTER TABLE usage_records ADD COLUMN currency TEXT; ALTER TABLE usage_records ADD COLUMN operation TEXT')
  },
}]

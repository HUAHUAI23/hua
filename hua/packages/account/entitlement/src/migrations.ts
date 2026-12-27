import type { ModuleMigration } from '@hua/db'

/** 权益模块的最高 SQLite 迁移版本。 */
export const SCHEMA_VERSION = 1

/** entitlement 表的版本序列。 */
export const ENTITLEMENT_MIGRATIONS: readonly ModuleMigration[] = [{
  version: SCHEMA_VERSION,
  up(session) {
    session.exec(`
      CREATE TABLE cloud_cache (
        id TEXT PRIMARY KEY NOT NULL,
        environment TEXT NOT NULL CHECK (environment <> ''),
        subject TEXT NOT NULL,
        account_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('entitlement', 'balance', 'catalog')),
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (
          (kind = 'catalog' AND subject = '' AND account_id = '') OR
          (kind <> 'catalog' AND subject <> '' AND account_id <> '')
        ),
        UNIQUE (environment, subject, account_id, kind)
      ) STRICT
    `)
  },
}]

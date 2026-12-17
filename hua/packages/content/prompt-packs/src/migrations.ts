/** SQLite migration for local prompt module overrides. */
import type { ModuleMigration } from '@hua/db'

const hex = '[0-9a-f]'
const uuidV7 = `${hex.repeat(8)}-${hex.repeat(4)}-7${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`

/** Versioned prompt override schema and cloud backup metadata. */
export const PROMPT_PACK_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE prompt_modules (
        id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
        chain_key TEXT NOT NULL,
        locale TEXT NOT NULL CHECK (locale IN ('zh-Hans', 'en')),
        module_key TEXT NOT NULL,
        content TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL CHECK (rev > 0),
        origin_device_id TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX prompt_modules_scope
        ON prompt_modules(chain_key, locale, module_key);
      CREATE INDEX prompt_modules_lookup
        ON prompt_modules(chain_key, locale, updated_at DESC, id DESC);
    `)
  },
}]

/** Host migration plugin name. */
export const name = 'hua-prompt-packs'

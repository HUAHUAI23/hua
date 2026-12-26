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
}, {
  version: 2,
  up(db) {
    db.exec(`
      CREATE TABLE prompt_packages (
        id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL CHECK (rev > 0),
        origin_device_id TEXT NOT NULL
      ) STRICT;
      CREATE TABLE prompt_selection (
        id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
        singleton INTEGER NOT NULL UNIQUE CHECK (singleton = 1),
        package_id TEXT REFERENCES prompt_packages(id),
        rev INTEGER NOT NULL CHECK (rev > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      DROP INDEX prompt_modules_scope;
      ALTER TABLE prompt_modules ADD COLUMN package_id TEXT REFERENCES prompt_packages(id);
      ALTER TABLE prompt_modules ADD COLUMN name TEXT;
      ALTER TABLE prompt_modules ADD COLUMN ordinal INTEGER;
      ALTER TABLE prompt_modules ADD COLUMN edit_rev INTEGER;
      CREATE UNIQUE INDEX prompt_modules_scope
        ON prompt_modules(package_id, chain_key, locale, module_key) WHERE deleted_at IS NULL;
    `)
  },
}]

/** Host migration plugin name. */
export const name = 'hua-prompt-packs'

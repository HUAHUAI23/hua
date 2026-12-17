/** SQLite migration for scoped style profiles. */
import type { ModuleMigration } from '@hua/db'

const hex = '[0-9a-f]'
const uuidV7 = `${hex.repeat(8)}-${hex.repeat(4)}-7${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`

/** Versioned style profile schema and its backup metadata. */
export const STYLE_PROFILE_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE style_profiles (
        id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'canvas')),
        scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuidV7}'),
        profile_json TEXT NOT NULL CHECK (json_valid(profile_json) AND json_type(profile_json) = 'object'),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL CHECK (rev > 0),
        origin_device_id TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX style_profiles_scope
        ON style_profiles(scope_kind, scope_id) WHERE deleted_at IS NULL;
      CREATE INDEX style_profiles_updated
        ON style_profiles(updated_at DESC, id DESC) WHERE deleted_at IS NULL;
    `)
  },
}]

/** Host migration plugin name. */
export const name = 'hua-style-profiles'

import type { ModuleMigration } from '@hua/db'

/** prompt_presets 表的版本序列。 */
export const PROMPT_PRESET_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up: tx => {
    tx.exec(`
      CREATE TABLE prompt_presets (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        template TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL,
        origin_device_id TEXT NOT NULL
      ) STRICT
    `)
  },
}]

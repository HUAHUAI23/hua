import type { ModuleMigration } from '@hua/db'

/** Local connection records, capability source selection, chat model pricing overrides, and vendor plugin declarations. */
export const CONNECTION_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE hua_connections (
        id TEXT PRIMARY KEY NOT NULL,
        record_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE hua_connection_sources (
        kind TEXT PRIMARY KEY NOT NULL CHECK (kind IN ('llm','image','video','audio')),
        source TEXT NOT NULL CHECK (source IN ('byok','cloud'))
      ) STRICT;
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec(`
      CREATE TABLE hua_llm_model_prices (
        id TEXT PRIMARY KEY NOT NULL,
        provider TEXT NOT NULL CHECK (length(trim(provider)) > 0),
        model TEXT NOT NULL CHECK (length(trim(model)) > 0),
        currency TEXT NOT NULL CHECK (currency IN ('CNY', 'USD')),
        input_per_million REAL NOT NULL CHECK (input_per_million >= 0),
        output_per_million REAL NOT NULL CHECK (output_per_million >= 0),
        cache_read_per_million REAL NOT NULL CHECK (cache_read_per_million >= 0),
        cache_write_per_million REAL NOT NULL CHECK (cache_write_per_million >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (provider, model)
      ) STRICT;
    `)
  },
}, {
  version: 3,
  up(db) {
    db.exec(`
      CREATE TABLE hua_vendor_plugins (
        module TEXT NOT NULL,
        vendor_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY (module, vendor_id)
      ) STRICT;
    `)
  },
}]

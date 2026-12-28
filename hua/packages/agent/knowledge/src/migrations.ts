/** 旧知识库表只用于一次性本地导出。 */
import type { ModuleMigration } from '@hua/db'

/** Only live rows reserve names and content hashes. */
export const migrations: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE knowledge_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL,
        origin_device_id TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX knowledge_collection_name ON knowledge_collections(name) WHERE deleted_at IS NULL;
      CREATE TABLE knowledge_entries (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL REFERENCES knowledge_collections(id),
        kind TEXT NOT NULL CHECK (kind IN ('file', 'text')),
        name TEXT NOT NULL,
        body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 65536),
        sha256 TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        rev INTEGER NOT NULL,
        origin_device_id TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX knowledge_entry_source ON knowledge_entries(collection_id, kind, name) WHERE deleted_at IS NULL;
      CREATE UNIQUE INDEX knowledge_entry_hash ON knowledge_entries(collection_id, sha256) WHERE deleted_at IS NULL;
    `)
  },
}, {
  version: 2,
  up(db) {
    // 先持久化目录分配，中断后能找回已经写出的文件。
    db.exec('ALTER TABLE knowledge_collections ADD COLUMN export_name TEXT')
  },
}]

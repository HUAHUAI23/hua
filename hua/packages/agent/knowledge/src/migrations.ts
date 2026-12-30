/** 本地知识库、引用和常用资料。正文只保存在文件中。 */
import type { ModuleMigration } from '@hua/db'

/** 按模块版本顺序注册。 */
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
}, {
  version: 3,
  up(db) {
    db.exec(`
      CREATE TABLE knowledge_libraries (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL,
        cover TEXT NOT NULL, description TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX knowledge_live_name ON knowledge_libraries(name_key) WHERE deleted_at IS NULL;
      CREATE TABLE knowledge_references (
        id TEXT PRIMARY KEY, library_id TEXT NOT NULL REFERENCES knowledge_libraries(id),
        owner_kind TEXT NOT NULL CHECK(owner_kind IN ('workspace','conversation','work')),
        owner_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(owner_kind,owner_id,library_id)
      ) STRICT;
      CREATE TABLE knowledge_pins (
        id TEXT PRIMARY KEY, library_id TEXT NOT NULL REFERENCES knowledge_libraries(id),
        path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(library_id,path)
      ) STRICT;
    `)
  },
}]

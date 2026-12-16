/** 文档与所有历史版本的本地 SQLite 迁移和备份登记。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleMigration } from '@hua/db'

const hex = '[0-9a-f]'
const uuidV7 = `${hex.repeat(8)}-${hex.repeat(4)}-7${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`
const backupColumns = `
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  rev INTEGER NOT NULL CHECK (rev > 0),
  origin_device_id TEXT NOT NULL
`

/** 指针外键延迟到提交时检查，允许在同一事务内先写文档再写新版本。 */
export const DOCUMENT_MIGRATIONS: readonly ModuleMigration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE documents (
          ${backupColumns},
          scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'canvas')),
          scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuidV7}'),
          kind TEXT NOT NULL CHECK (kind IN ('script', 'storyboard', 'text')),
          title TEXT NOT NULL,
          current_version INTEGER NOT NULL CHECK (current_version > 0),
          FOREIGN KEY (id, current_version) REFERENCES document_versions(document_id, version)
            DEFERRABLE INITIALLY DEFERRED
        ) STRICT;
        CREATE INDEX documents_scope ON documents(scope_kind, scope_id, updated_at DESC, id DESC)
          WHERE deleted_at IS NULL;

        CREATE TABLE document_versions (
          ${backupColumns},
          document_id TEXT NOT NULL REFERENCES documents(id),
          version INTEGER NOT NULL CHECK (version > 0),
          content TEXT NOT NULL,
          author TEXT NOT NULL CHECK (author IN ('person', 'agent', 'system')),
          basis_refs_json TEXT NOT NULL CHECK (json_valid(basis_refs_json) AND json_type(basis_refs_json) = 'array'),
          UNIQUE (document_id, version)
        ) STRICT;
      `)
    },
  },
]

/** 文档迁移插件名。 */
export const name = 'hua-documents'

/** 迁移与备份注册只依赖本地数据库。 */
export const inject = ['huaDb']

/**
 * 登记文档与版本的迁移及备份实体，随插件卸载解除注册。
 * @param ctx - 提供本地数据库的 Host。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('documents', DOCUMENT_MIGRATIONS), 'documents migrations')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'documents', entityType: 'document' }), 'documents')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'document_versions', entityType: 'document_version' }), 'document_versions')
}

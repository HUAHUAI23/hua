/** 附件索引升级只使用当前 SQLite 事务。 */
import { AttachmentError } from '@deepseek-ai/dsh-attachment'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { ModuleMigration } from '@hua/db'
import { migrateMediaReference } from '@hua/media-store/migrations'

/** 对话附件在媒体库中的所有者类型。 */
export const ownerKind = 'chat_attachment'
const imageIndex: ModuleMigration = {
  version: 1,
  up(db) {
    db.exec(`CREATE TABLE attachment_images (
      media_id TEXT PRIMARY KEY NOT NULL,
      attachment_id TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT`)
  },
}

/**
 * @param id - 对话附件 ID。
 * @returns 会话分叉和恢复时共享的媒体所有者。
 */
export function imageOwner(id: string) {
  return { kind: ownerKind, id, role: 'image' }
}

/** 旧附件在 v2 转为可备份的媒体引用。 */
export const ATTACHMENT_IMAGE_MIGRATIONS: readonly ModuleMigration[] = [imageIndex, {
  version: 2,
  up(db) {
    // 在同一事务中接管 v1 的本机引用，避免旧附件在升级后失去 GC 保护。
    const rows = db.all(`SELECT r.id, r.media_id, r.owner_id FROM media_runtime_refs r
      JOIN attachment_images a ON a.media_id=r.media_id AND a.attachment_id=r.owner_id
      WHERE r.owner_kind=? AND r.role='image'`, [ownerKind])
    for (const row of rows) {
      if (typeof row.owner_id !== 'string' || typeof row.id !== 'string') {
        throw new AttachmentError('图片附件引用无效。', 'INVALID_ATTACHMENT_REF')
      }
      migrateMediaReference(db, MediaObjectIdSchema.parse(row.media_id), imageOwner(row.owner_id))
      db.run('DELETE FROM media_runtime_refs WHERE id=?', [row.id])
    }
  },
}]

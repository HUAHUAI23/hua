import type { ModuleMigration } from '@hua/db'

/** asset_image_requests 表的版本序列。 */
export const ASSET_IMAGE_REQUEST_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`CREATE TABLE asset_image_requests (
      node_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, call_id TEXT NOT NULL,
      variant_id TEXT NOT NULL, variant_ref TEXT NOT NULL, origin_json TEXT NOT NULL,
      linked INTEGER NOT NULL DEFAULT 0, UNIQUE(variant_id, session_id, call_id)
    ) STRICT`)
  },
}]

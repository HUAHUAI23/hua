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
}, {
  version: 2,
  up(db) {
    db.exec(`ALTER TABLE asset_image_requests RENAME COLUMN node_id TO request_id;
      ALTER TABLE asset_image_requests ADD COLUMN request_json TEXT CHECK (json_valid(request_json));
      ALTER TABLE asset_image_requests ADD COLUMN task_id TEXT;
      ALTER TABLE asset_image_requests ADD COLUMN image_id TEXT;
      CREATE UNIQUE INDEX asset_image_task ON asset_image_requests(task_id) WHERE task_id IS NOT NULL`)
  },
}]

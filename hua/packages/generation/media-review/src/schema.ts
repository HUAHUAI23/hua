/** 备案跟随本机连接，不参与云同步。 */
import type { ModuleMigration } from '@hua/db'

/** 只有仍能供新任务使用的记录参与唯一索引和占用冲突处理。 */
export const LIVE_RECORD = "state IN ('pending','submitting','processing','ready')"

export const MEDIA_REVIEW_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE media_review_bindings (
        connection_id TEXT PRIMARY KEY NOT NULL, adapter TEXT NOT NULL, identity TEXT NOT NULL,
        settings TEXT NOT NULL, secrets TEXT NOT NULL, space TEXT NOT NULL, failure TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE media_review_records (
        id TEXT PRIMARY KEY NOT NULL, adapter TEXT NOT NULL, space TEXT NOT NULL, media_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','submitting','processing','ready','rejected','failed','deleting')),
        remote_id TEXT, ref TEXT, failure TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL, release_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX media_review_live ON media_review_records(adapter,space,media_id) WHERE ${LIVE_RECORD};
      CREATE INDEX media_review_release ON media_review_records(release_at);
      CREATE TABLE media_review_uses (
        task_id TEXT NOT NULL, record_id TEXT NOT NULL REFERENCES media_review_records(id),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(task_id,record_id)
      ) STRICT;
      CREATE INDEX media_review_record_uses ON media_review_uses(record_id);
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec('ALTER TABLE media_review_records ADD COLUMN manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1))')
  },
}]

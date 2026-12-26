/** 参考片绑定随创作数据备份，分析进度与请求防重仅留在本机。 */
import type { ModuleMigration } from '@hua/db'

const hex = '[0-9a-f]'
const uuidV7 = `${hex.repeat(8)}-${hex.repeat(4)}-7${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`
const scoped = `
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuidV7}'),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'canvas')),
  scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuidV7}'),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL`

/** 解除绑定和唯一索引使用同一组非终态。 */
export const activeRun = "state IN ('queued','running','cancelling')"

/** 绑定可在原件恢复前读取，因此保留导入时的内容摘要。 */
export const REFERENCE_VIDEO_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE reference_videos (
        ${scoped},
        document_id TEXT NOT NULL CHECK (document_id GLOB '${uuidV7}'),
        media_object_id TEXT NOT NULL CHECK (media_object_id GLOB '${uuidV7}'),
        sha256 TEXT NOT NULL CHECK (length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
        duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
        deleted_at INTEGER, rev INTEGER NOT NULL CHECK (rev > 0), origin_device_id TEXT NOT NULL,
        UNIQUE (id,scope_kind,scope_id)
      ) STRICT;
      CREATE UNIQUE INDEX reference_document ON reference_videos(document_id) WHERE deleted_at IS NULL;
      CREATE INDEX reference_scope ON reference_videos(scope_kind,scope_id,updated_at DESC,id DESC)
        WHERE deleted_at IS NULL;

      CREATE TABLE reference_runs (
        ${scoped},
        reference_id TEXT NOT NULL,
        session_id TEXT NOT NULL, request_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        input_json TEXT NOT NULL CHECK (json_valid(input_json)),
        state TEXT NOT NULL CHECK (${activeRun} OR state IN ('succeeded','failed','interrupted','cancelled')),
        usage_json TEXT NOT NULL CHECK (json_valid(usage_json)),
        seq INTEGER NOT NULL CHECK (seq >= 0),
        done INTEGER NOT NULL CHECK (done >= 0 AND done <= total),
        total INTEGER NOT NULL CHECK (total > 0),
        job_id TEXT, pending_batch INTEGER, error_code TEXT,
        candidate_json TEXT CHECK (candidate_json IS NULL OR json_valid(candidate_json)),
        FOREIGN KEY (reference_id,scope_kind,scope_id) REFERENCES reference_videos(id,scope_kind,scope_id),
        UNIQUE (scope_kind,scope_id,request_key)
      ) STRICT;
      CREATE UNIQUE INDEX reference_active ON reference_runs(reference_id) WHERE ${activeRun};
      CREATE INDEX reference_history ON reference_runs(reference_id,created_at DESC);
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec("ALTER TABLE reference_videos ADD COLUMN brief_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(brief_json))")
  },
}]

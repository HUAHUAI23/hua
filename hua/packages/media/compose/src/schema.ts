/** 合成清单仅在本机保存，任务状态、版本和进度归 TSK。 */
import type { ModuleMigration } from '@hua/db'

/** 依赖 local_tasks 和 media_objects 的主键。 */
export const COMPOSE_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE compose_jobs (
        task_id TEXT PRIMARY KEY REFERENCES local_tasks(task_id),
        project_id TEXT NOT NULL,
        edl_json TEXT NOT NULL,
        edl_hash TEXT NOT NULL,
        duration_ms INTEGER NOT NULL CHECK(duration_ms > 0),
        output_media_id TEXT REFERENCES media_objects(id),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX compose_jobs_project_created ON compose_jobs(project_id, created_at DESC, task_id DESC);
      CREATE TABLE compose_job_inputs (
        task_id TEXT NOT NULL REFERENCES compose_jobs(task_id),
        media_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(task_id, media_id)
      ) STRICT;
    `)
  },
}]

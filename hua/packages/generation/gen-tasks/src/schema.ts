import type { ModuleMigration } from '@hua/db'

/** Local-only task tables. Generation state and references never enter backup. */
export const GEN_TASK_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE gen_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        origin_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        model_key TEXT NOT NULL,
        draft_json TEXT NOT NULL,
        config_json TEXT NOT NULL,
        connection_source TEXT NOT NULL CHECK(connection_source IN ('byok','cloud')),
        connection_id TEXT,
        submission_token TEXT,
        provider_task_id TEXT,
        provider_result_json TEXT,
        status TEXT NOT NULL CHECK(status IN ('queued','submitting','running','downloading','succeeded','failed','cancelled','unknown')),
        status_version INTEGER NOT NULL DEFAULT 1 CHECK(status_version > 0),
        attempt INTEGER NOT NULL CHECK(attempt >= 0),
        error_code TEXT,
        error_detail TEXT,
        next_poll_at INTEGER,
        deadline_at INTEGER NOT NULL,
        cost_estimate_json TEXT NOT NULL,
        usage_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        settled_at INTEGER
      ) STRICT;
      CREATE INDEX gen_tasks_status_created ON gen_tasks(status, created_at);
      CREATE TABLE gen_task_attempts (
        task_id TEXT NOT NULL REFERENCES gen_tasks(id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL CHECK(attempt > 0),
        submission_token TEXT NOT NULL UNIQUE,
        connection_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('submitting','running','downloading','succeeded','failed','cancelled','unknown')),
        started_at INTEGER NOT NULL,
        settled_at INTEGER,
        error_code TEXT,
        PRIMARY KEY(task_id, attempt)
      ) STRICT;
      CREATE TABLE gen_task_resources (
        task_id TEXT NOT NULL REFERENCES gen_tasks(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        slot TEXT NOT NULL,
        media_id TEXT NOT NULL REFERENCES media_objects(id),
        ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
        PRIMARY KEY(task_id, role, slot, ordinal)
      ) STRICT;
      CREATE TABLE gen_task_deliveries (
        task_id TEXT NOT NULL REFERENCES gen_tasks(id) ON DELETE CASCADE,
        status_version INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','delivering','delivered','unknown')),
        lease_owner TEXT,
        lease_until INTEGER,
        delivered_at INTEGER,
        PRIMARY KEY(task_id, status_version)
      ) STRICT;
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec('ALTER TABLE gen_tasks ADD COLUMN submission_blocked INTEGER NOT NULL DEFAULT 0 CHECK (submission_blocked IN (0, 1))')
  },
}, {
  version: 3,
  up(db) {
    db.exec('ALTER TABLE gen_tasks ADD COLUMN approval_digest TEXT')
  },
}, {
  version: 4,
  up(db) {
    db.exec(`
      CREATE TABLE gen_task_pending_charges (
        call_ref TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        operation TEXT NOT NULL CHECK(operation IN ('start','poll')),
        currency TEXT NOT NULL,
        cost_ref REAL NOT NULL CHECK(cost_ref >= 0),
        metric TEXT NOT NULL,
        quantity REAL NOT NULL CHECK(quantity >= 0),
        latency_ms INTEGER NOT NULL CHECK(latency_ms >= 0),
        created_at INTEGER NOT NULL,
        FOREIGN KEY(task_id, attempt) REFERENCES gen_task_attempts(task_id, attempt)
      ) STRICT
    `)
  },
}, {
  version: 5,
  up(db) {
    db.exec(`
      ALTER TABLE gen_task_attempts ADD COLUMN late_charge TEXT CHECK(late_charge IS NULL OR json_valid(late_charge));
      CREATE INDEX gen_task_late_charges ON gen_task_attempts(task_id, attempt) WHERE late_charge IS NOT NULL;
    `)
  },
}, {
  version: 6,
  up(db) {
    db.exec(`
      ALTER TABLE gen_tasks ADD COLUMN cloud_account_id TEXT;
      ALTER TABLE gen_tasks ADD COLUMN cloud_environment TEXT;
      ALTER TABLE gen_tasks ADD COLUMN cloud_inputs_json TEXT CHECK(cloud_inputs_json IS NULL OR json_valid(cloud_inputs_json));
      ALTER TABLE gen_tasks ADD COLUMN cloud_cancel_requested_at INTEGER;
    `)
  },
}, {
  version: 7,
  up(db) {
    db.exec(`
      ALTER TABLE gen_tasks ADD COLUMN retry_approval_json TEXT CHECK(retry_approval_json IS NULL OR json_valid(retry_approval_json));
      ALTER TABLE gen_task_attempts ADD COLUMN retry_approval_json TEXT CHECK(retry_approval_json IS NULL OR json_valid(retry_approval_json));
    `)
  },
}, {
  version: 8,
  up(db) {
    db.exec(`
      ALTER TABLE gen_tasks ADD COLUMN provider_failure_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(provider_failure_confirmed IN (0, 1));
    `)
  },
}, {
  version: 9,
  up(db) {
    db.exec(`ALTER TABLE gen_tasks ADD COLUMN retry_calls_json TEXT NOT NULL DEFAULT '[]'
      CHECK(json_valid(retry_calls_json) AND json_type(retry_calls_json)='array')`)
  },
}, {
  version: 10,
  up(db) {
    db.exec(`ALTER TABLE gen_tasks ADD COLUMN upstream_task_ids_json TEXT NOT NULL DEFAULT '[]'
      CHECK(json_valid(upstream_task_ids_json) AND json_type(upstream_task_ids_json)='array')`)
  },
}, {
  version: 11,
  up(db) {
    db.exec('ALTER TABLE gen_task_attempts ADD COLUMN video_route_json TEXT CHECK(video_route_json IS NULL OR json_valid(video_route_json))')
  },
}, {
  version: 12,
  up(db) {
    db.exec('ALTER TABLE gen_tasks ADD COLUMN selected_service_id TEXT')
    db.exec('ALTER TABLE gen_tasks ADD COLUMN service_name TEXT')
  },
}]

/** SQLite schema for the TSK-owned local execution queue. */
export const LOCAL_TASK_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE local_tasks (
        task_id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK(kind = 'compose'),
        project_id TEXT NOT NULL,
        initiator_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
        status_version INTEGER NOT NULL CHECK(status_version > 0),
        generation INTEGER NOT NULL CHECK(generation >= 0),
        cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0, 1)),
        progress_json TEXT NOT NULL,
        output_media_id TEXT,
        error_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(kind, project_id, idempotency_key)
      ) STRICT;
      CREATE INDEX local_tasks_status_created ON local_tasks(status, created_at);
      CREATE INDEX local_tasks_project_created ON local_tasks(project_id, created_at DESC, task_id DESC);
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec(`
      CREATE TABLE local_task_deliveries (
        task_id TEXT NOT NULL REFERENCES local_tasks(task_id) ON DELETE CASCADE,
        status_version INTEGER NOT NULL CHECK(status_version > 0),
        session_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','delivering','delivered','unknown')),
        lease_owner TEXT,
        lease_until INTEGER,
        delivered_at INTEGER,
        PRIMARY KEY(task_id, status_version)
      ) STRICT;
      CREATE INDEX local_task_deliveries_pending ON local_task_deliveries(session_id) WHERE state != 'delivered';
      INSERT INTO local_task_deliveries(task_id,status_version,session_id,state)
        SELECT task_id,status_version,json_extract(initiator_json,'$.sessionId'),'pending'
        FROM local_tasks WHERE status IN ('succeeded','failed','cancelled')
          AND json_extract(initiator_json,'$.author')='agent';
    `)
  },
}]

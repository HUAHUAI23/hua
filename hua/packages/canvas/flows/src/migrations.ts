/** Forward-only schema for local canvas execution state. */
import type { ModuleMigration } from '@hua/db'

/** Only the run and its members share a database ownership lifetime. */
export const FLOW_MIGRATIONS: readonly ModuleMigration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE flow_runs (
          id TEXT PRIMARY KEY NOT NULL,
          canvas_id TEXT NOT NULL,
          target_kind TEXT NOT NULL CHECK (target_kind IN ('node', 'group')),
          target_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'unknown')),
          origin_json TEXT NOT NULL CHECK (json_valid(origin_json)),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          settled_at INTEGER
        ) STRICT;
        CREATE TABLE flow_node_states (
          run_id TEXT NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'skipped', 'unknown')),
          gen_task_id TEXT,
          error_code TEXT,
          error_detail TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          started_at INTEGER,
          settled_at INTEGER,
          PRIMARY KEY (run_id, node_id)
        ) STRICT;
      `)
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE INDEX flow_runs_canvas_created ON flow_runs(canvas_id, created_at DESC);
        CREATE INDEX flow_runs_status ON flow_runs(status);
        CREATE INDEX flow_node_states_node ON flow_node_states(node_id, run_id);
        CREATE INDEX flow_node_states_task ON flow_node_states(gen_task_id) WHERE gen_task_id IS NOT NULL;
      `)
    },
  },
  {
    version: 3,
    up(db) {
      db.exec("ALTER TABLE flow_runs ADD COLUMN plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json))")
    },
  },
  {
    version: 4,
    up(db) {
      db.exec(`
        ALTER TABLE flow_runs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1));
        UPDATE flow_runs SET cancel_requested = 1 WHERE status = 'running' AND id IN (
          SELECT run_id FROM flow_node_states WHERE status = 'cancelled' AND started_at IS NULL
        );
      `)
    },
  },
  {
    version: 5,
    up(db) {
      db.exec(`
        ALTER TABLE flow_node_states ADD COLUMN inputs_json TEXT CHECK (inputs_json IS NULL OR json_valid(inputs_json));
        CREATE INDEX flow_node_states_inputs ON flow_node_states(node_id, run_id)
          WHERE status = 'succeeded' AND inputs_json IS NOT NULL;
      `)
    },
  },
  {
    version: 6,
    up(db) {
      db.exec(`ALTER TABLE flow_node_states ADD COLUMN estimate_json TEXT
        CHECK (estimate_json IS NULL OR json_valid(estimate_json))`)
    },
  },
  {
    version: 7,
    up(db) {
      db.exec(`ALTER TABLE flow_node_states ADD COLUMN planned_input_json TEXT
        CHECK (planned_input_json IS NULL OR json_valid(planned_input_json))`)
    },
  },
]

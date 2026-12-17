/** Forward-only schema for local canvas execution state. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleMigration } from '@hua/db'
import { singleNodeProvider } from './provider.ts'
import { FlowsRemoteController } from './remote.ts'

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
]

/** Host migration plugin for the flows module. */
export const name = 'hua-flows'

/** The schema is independent of the canvas and task providers. */
export const inject = ['huaDb']

/**
 * Installs local migrations before starting the single-node provider.
 * @param ctx - Host context with the local database.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('flows', FLOW_MIGRATIONS), 'flows migrations')
  ctx.plugin(singleNodeProvider)
  ctx.plugin(FlowsRemoteController)
}

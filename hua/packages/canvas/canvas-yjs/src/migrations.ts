import type { ModuleMigration } from '@hua/db'
import { SplitFiles } from './split-storage.ts'

/** Forward-only schema owned by the canvas module. */
export const CANVAS_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(session) {
    session.exec(
      'CREATE TABLE canvases (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, project_id TEXT, session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);' +
      'CREATE TABLE canvas_updates (canvas_id TEXT NOT NULL REFERENCES canvases(id), seq INTEGER NOT NULL, "update" BLOB NOT NULL, origin_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (canvas_id, seq));' +
      'CREATE TABLE canvas_snapshots (canvas_id TEXT PRIMARY KEY NOT NULL REFERENCES canvases(id), state BLOB NOT NULL, state_vector BLOB NOT NULL, last_seq INTEGER NOT NULL, created_at INTEGER NOT NULL);' +
      'CREATE INDEX canvases_project_updated ON canvases(project_id, updated_at DESC);',
    )
  },
}, {
  version: 2,
  up(session) {
    session.exec(`CREATE TABLE canvas_view_state (
      canvas_id TEXT PRIMARY KEY NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      width INTEGER NOT NULL CHECK(width BETWEEN 280 AND 640),
      mode TEXT NOT NULL CHECK(mode IN ('docked','floating','conversation','canvas','collapsed'))
    )`)
  },
}, {
  version: 3,
  up(session) {
    session.exec("ALTER TABLE canvas_updates ADD COLUMN changes_json TEXT NOT NULL DEFAULT '[]'")
  },
}, {
  version: 4,
  up(session) {
    session.exec(`CREATE TABLE canvas_agent_calls (
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL, call_id TEXT NOT NULL, PRIMARY KEY (canvas_id, session_id, call_id)
    );
    INSERT OR IGNORE INTO canvas_agent_calls
      SELECT canvas_id, json_extract(origin_json, '$.sessionId'), json_extract(origin_json, '$.callId')
      FROM canvas_updates WHERE json_valid(origin_json) AND json_extract(origin_json, '$.author') = 'agent'
      AND json_type(origin_json, '$.sessionId') = 'text' AND json_type(origin_json, '$.callId') = 'text'`)
  },
}, {
  version: 5,
  up() {
    // Existing Yjs records already decode. The module version fences readers without M2 support.
  },
}, {
  version: 6,
  up(session) {
    session.exec(`CREATE TABLE canvas_plan_projections (
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      projection_key TEXT NOT NULL,
      node_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      input_fingerprint TEXT NOT NULL,
      projected_prompt TEXT,
      output_json TEXT,
      PRIMARY KEY (canvas_id, projection_key)
    ); CREATE INDEX canvas_plan_projections_node ON canvas_plan_projections(canvas_id, node_id)`)
  },
}, {
  version: 7,
  up() {
    // Pre-section groups need no rewrite. Older readers reject the new group config.
  },
}, {
  version: 8,
  up(db) {
    db.exec(`CREATE TABLE canvas_workspaces (
      project_id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, title TEXT NOT NULL
    ) STRICT;`)
  },
}, {
  version: 9,
  up(db) {
    db.exec(`CREATE TABLE canvas_splits (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_key TEXT NOT NULL, digest TEXT NOT NULL,
      session_id TEXT NOT NULL, call_id TEXT NOT NULL, previous_id TEXT, entries TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0, UNIQUE(session_id, call_id)
    ) STRICT;
    CREATE INDEX canvas_splits_source ON canvas_splits(project_id, source_key);
    CREATE INDEX canvas_splits_previous ON canvas_splits(previous_id, undone);`)
  },
}, {
  version: 10,
  up(db) {
    db.exec(`ALTER TABLE canvas_splits ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE canvas_splits ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;`)
    const now = Date.now()
    db.run('UPDATE canvas_splits SET created_at=?, updated_at=?', [now, now])
    const files = new SplitFiles()
    try {
      for (const row of db.all('SELECT id FROM canvas_splits WHERE length(CAST(entries AS BLOB)) > 65536')) {
        const id = String(row.id)
        const json = db.get('SELECT entries FROM canvas_splits WHERE id=?', [id])?.entries
        db.run('UPDATE canvas_splits SET entries=? WHERE id=?', [files.store(db, String(json)), id])
      }
    } catch (error) {
      files.rollback()
      throw error
    }
  },
}, {
  version: 11,
  up(db) {
    db.exec('ALTER TABLE canvas_workspaces ADD COLUMN keep_here INTEGER NOT NULL DEFAULT 0 CHECK(keep_here IN (0,1))')
  },
}, {
  version: 12,
  up(db) {
    db.exec(`ALTER TABLE canvas_workspaces ADD COLUMN workspace_id TEXT;
      CREATE UNIQUE INDEX canvas_workspace_registration ON canvas_workspaces(workspace_id);`)
  },
}, {
  version: 13,
  up(db) {
    db.exec(`CREATE TABLE canvas_split_drafts (
      batch_id TEXT NOT NULL REFERENCES canvas_splits(id), canvas_id TEXT NOT NULL REFERENCES canvases(id),
      script_id TEXT NOT NULL, document_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(batch_id, canvas_id)
    ) STRICT;`)
  },
}]

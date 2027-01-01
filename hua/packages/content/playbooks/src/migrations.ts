/** 工作台快照与稿件历史可备份，运行回执只保存在本机。 */
import type { ModuleMigration } from '@hua/db'
import { excerpt } from './excerpt.ts'

const uuid = 'xxxxxxxx-xxxx-7xxx-[89ab]xxx-xxxxxxxxxxxx'.replaceAll('x', '[0-9a-f]')
const record = `
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuid}'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
`
const backup = `
  ${record},
  deleted_at INTEGER,
  rev INTEGER NOT NULL CHECK (rev > 0),
  origin_device_id TEXT NOT NULL
`
const scope = `
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('canvas', 'project')),
  scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuid}')
`
const inputs = "inputs_json TEXT NOT NULL CHECK (json_valid(inputs_json) AND json_type(inputs_json) = 'array')"

/** 位置内的序号在删除后仍保留。结果不明的运行继续占用作品的活动名额。 */
export const PLAYBOOK_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE script_methods (
        ${backup},
        ${scope},
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        definition_json TEXT NOT NULL CHECK (
          json_valid(definition_json)
          AND json_type(definition_json, '$.formatVersion') IS 'integer'
          AND json_extract(definition_json, '$.formatVersion') > 0
          AND json_type(definition_json, '$.stages') IS 'array'
          AND json_array_length(definition_json, '$.stages') > 0
          AND json_type(definition_json, '$.delivery') IS 'object'
        ),
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) > 0),
        UNIQUE (id, scope_kind, scope_id)
      ) STRICT;
      CREATE INDEX script_methods_scope ON script_methods(scope_kind, scope_id, updated_at DESC, id DESC)
        WHERE deleted_at IS NULL;

      CREATE TABLE scripts (
        ${backup},
        ${scope},
        title TEXT NOT NULL CHECK (length(trim(title)) > 0),
        method_id TEXT NOT NULL,
        source_document_id TEXT NOT NULL CHECK (source_document_id GLOB '${uuid}'),
        source_version INTEGER NOT NULL CHECK (source_version > 0),
        episodes_json TEXT NOT NULL CHECK (json_valid(episodes_json) AND json_type(episodes_json) IS 'array'),
        revision INTEGER NOT NULL CHECK (revision > 0),
        FOREIGN KEY (method_id, scope_kind, scope_id) REFERENCES script_methods(id, scope_kind, scope_id)
      ) STRICT;
      CREATE INDEX scripts_scope ON scripts(scope_kind, scope_id, updated_at DESC, id DESC)
        WHERE deleted_at IS NULL;

      CREATE TABLE script_checkpoints (
        ${backup},
        script_id TEXT NOT NULL REFERENCES scripts(id),
        stage_id TEXT NOT NULL CHECK (length(trim(stage_id)) > 0),
        step_id TEXT NOT NULL CHECK (length(trim(step_id)) > 0),
        episode_no INTEGER NOT NULL CHECK (episode_no >= 0),
        seq INTEGER NOT NULL CHECK (seq > 0),
        parent_id TEXT CHECK (parent_id != id),
        document_id TEXT NOT NULL CHECK (document_id GLOB '${uuid}'),
        version INTEGER NOT NULL CHECK (version > 0),
        ${inputs},
        author TEXT NOT NULL CHECK (length(trim(author)) > 0),
        UNIQUE (script_id, stage_id, step_id, episode_no, seq),
        UNIQUE (script_id, stage_id, step_id, episode_no, id),
        FOREIGN KEY (script_id, stage_id, step_id, episode_no, parent_id)
          REFERENCES script_checkpoints(script_id, stage_id, step_id, episode_no, id),
        UNIQUE (script_id, id)
      ) STRICT;
      CREATE INDEX script_checkpoints_document ON script_checkpoints(document_id, version);

      CREATE TABLE script_runs (
        ${record},
        script_id TEXT NOT NULL REFERENCES scripts(id),
        request_id TEXT NOT NULL CHECK (length(trim(request_id)) > 0),
        request_hash TEXT NOT NULL CHECK (length(request_hash) > 0),
        position_json TEXT NOT NULL CHECK (
          json_valid(position_json)
          AND json_type(position_json, '$.stageId') IS 'text'
          AND json_type(position_json, '$.stepId') IS 'text'
          AND (json_type(position_json, '$.episode') IS 'null' OR
            (json_type(position_json, '$.episode') IS 'integer' AND json_extract(position_json, '$.episode') > 0))
        ),
        ${inputs},
        target_json TEXT NOT NULL CHECK (json_valid(target_json) AND json_type(target_json) = 'object'),
        state TEXT NOT NULL CHECK (state IN (
          'queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown',
          'adopted', 'rejected', 'failed', 'cancelled', 'interrupted'
        )),
        chain_run_id TEXT UNIQUE CHECK (chain_run_id GLOB '${uuid}'),
        checkpoint_id TEXT,
        error_code TEXT,
        UNIQUE (script_id, request_id),
        FOREIGN KEY (script_id, checkpoint_id) REFERENCES script_checkpoints(script_id, id)
      ) STRICT;
      CREATE UNIQUE INDEX script_runs_active ON script_runs(script_id)
        WHERE state IN ('queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown');
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec(`
      ALTER TABLE script_runs ADD COLUMN expected_revision INTEGER NOT NULL DEFAULT 1 CHECK (expected_revision > 0)
    `)
  },
}, {
  version: 3,
  up(db) {
    // 旧占位不能证明从未调用 CHN。
    db.exec(`
      ALTER TABLE script_runs ADD COLUMN dispatch_started INTEGER NOT NULL DEFAULT 1 CHECK (dispatch_started IN (0, 1))
    `)
  },
}, {
  version: 4,
  up(db) {
    const columns = new Set(db.all('PRAGMA table_info(script_runs)').map(column => column.name))
    if (!columns.has('author_request_hash')) {
      db.exec('ALTER TABLE script_runs ADD COLUMN author_request_hash TEXT CHECK (length(author_request_hash) = 64)')
    }
    if (!columns.has('auto_origin_json')) {
      db.exec('ALTER TABLE script_runs ADD COLUMN auto_origin_json TEXT CHECK (auto_origin_json IS NULL OR json_valid(auto_origin_json))')
    }
  },
}, {
  version: 5,
  up(db) {
    const columns = new Set(db.all('PRAGMA table_info(scripts)').map(column => column.name))
    if (!columns.has('archived')) db.exec('ALTER TABLE scripts ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))')
    if (!columns.has('episode_keys')) db.exec('ALTER TABLE scripts ADD COLUMN episode_keys TEXT')
    if (!columns.has('create_request')) db.exec('ALTER TABLE scripts ADD COLUMN create_request TEXT')
    if (!columns.has('create_hash')) db.exec('ALTER TABLE scripts ADD COLUMN create_hash TEXT')
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS scripts_create_request ON scripts(scope_kind, scope_id, create_request)
      WHERE create_request IS NOT NULL`)
    if (columns.has('excerpt')) return
    db.exec("ALTER TABLE scripts ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''")
    if (!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_versions'")) return
    // 逐件读取，避免升级时同时把整个资料库的原文载入内存。
    for (const { id } of db.all('SELECT id FROM scripts WHERE deleted_at IS NULL')) {
      if (typeof id !== 'string') continue
      const row = db.get(`SELECT v.content FROM scripts s
        JOIN documents d ON d.id=s.source_document_id AND d.scope_kind=s.scope_kind AND d.scope_id=s.scope_id
        JOIN document_versions v ON v.document_id=d.id AND v.version=s.source_version
        WHERE s.id=? AND d.deleted_at IS NULL AND v.deleted_at IS NULL`, [id])
      if (typeof row?.content === 'string') db.run('UPDATE scripts SET excerpt=? WHERE id=?', [excerpt(row.content), id])
    }
  },
}, {
  version: 6,
  up(db) {
    if (db.all('PRAGMA table_info(script_methods)').some(column => column.name === 'library_state')) return
    db.exec(`
      ALTER TABLE script_methods ADD COLUMN library_state TEXT NOT NULL DEFAULT 'available'
        CHECK (library_state IN ('available','active','archived','builtin'));
      CREATE UNIQUE INDEX script_methods_default ON script_methods(scope_kind, scope_id)
        WHERE library_state='active' AND deleted_at IS NULL;
      UPDATE script_methods SET library_state='active' WHERE id IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (PARTITION BY scope_kind, scope_id ORDER BY updated_at DESC, id DESC) AS priority
          FROM script_methods WHERE deleted_at IS NULL
        ) WHERE priority=1
      );
    `)
  },
}, {
  version: 7,
  up(db) {
    // 迁移 6 直接设为 active，不增加 rev。此后手动切换默认会递增 rev。
    // 指纹取自 #890 前中英文内置方法的完整存储文本，见 tests/fixtures/legacy-methods.json。
    db.exec(`
      UPDATE script_methods SET library_state='available'
      WHERE library_state='active' AND deleted_at IS NULL AND rev=1
        AND created_at <= (SELECT applied_at FROM hua_migrations WHERE module='playbooks' AND version=6)
        AND fingerprint IN (
          '18439edf7471f3af103e5147854b45aa754c0d32068a1c2062dfddd358905df2',
          '2b9137cfb07736bc577fa40ffce2204d59b2e08a6f61e2fa890bc26a31d1ee25'
        )
    `)
  },
}, {
  version: 8,
  up(db) {
    if (!db.all('PRAGMA table_info(scripts)').some(column => column.name === 'supplements_json')) {
      db.exec("ALTER TABLE scripts ADD COLUMN supplements_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(supplements_json) AND json_type(supplements_json)='array')")
    }
  },
}, {
  version: 9,
  up(db) {
    // 只有哈希的旧运行无法还原要求原文。
    if (!db.all('PRAGMA table_info(script_runs)').some(column => column.name === 'author_request')) {
      db.exec('ALTER TABLE script_runs ADD COLUMN author_request TEXT')
    }
  },
}, {
  version: 10,
  up(db) {
    const columns = new Set(db.all('PRAGMA table_info(script_runs)').map(column => column.name))
    if (!columns.has('candidate_json')) db.exec('ALTER TABLE script_runs ADD COLUMN candidate_json TEXT CHECK (candidate_json IS NULL OR json_valid(candidate_json))')
    if (!columns.has('archived_candidate')) db.exec('ALTER TABLE script_runs ADD COLUMN archived_candidate INTEGER NOT NULL DEFAULT 0 CHECK (archived_candidate IN (0, 1))')
  },
}, {
  version: 11,
  up(db) {
    if (!db.all('PRAGMA table_info(scripts)').some(column => column.name === 'creative_notes')) {
      db.exec("ALTER TABLE scripts ADD COLUMN creative_notes TEXT NOT NULL DEFAULT ''")
    }
  },
}, {
  version: 12,
  up(db) {
    if (!db.all('PRAGMA table_info(script_runs)').some(column => column.name === 'partial_text')) {
      db.exec('ALTER TABLE script_runs ADD COLUMN partial_text TEXT')
    }
  },
}, {
  version: 13,
  up(db) {
    if (!db.all('PRAGMA table_info(script_runs)').some(column => column.name === 'pending_agent_session')) {
      db.exec('ALTER TABLE script_runs ADD COLUMN pending_agent_session TEXT CHECK (length(trim(pending_agent_session)) > 0)')
    }
    db.exec('CREATE INDEX IF NOT EXISTS script_runs_pending_agent ON script_runs(pending_agent_session) WHERE pending_agent_session IS NOT NULL')
  },
}, {
  version: 14,
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS script_auto_writes (
        ${record},
        script_id TEXT NOT NULL REFERENCES scripts(id),
        request_id TEXT NOT NULL CHECK (length(trim(request_id)) > 0),
        request_hash TEXT NOT NULL CHECK (length(request_hash) > 0),
        stage_id TEXT NOT NULL CHECK (length(trim(stage_id)) > 0),
        from_episode INTEGER NOT NULL CHECK (from_episode > 0),
        to_episode INTEGER NOT NULL CHECK (to_episode >= from_episode),
        state TEXT NOT NULL CHECK (state IN ('running', 'paused', 'completed', 'cancelled')),
        position_json TEXT NOT NULL CHECK (
          json_valid(position_json)
          AND json_type(position_json, '$.stageId') IS 'text'
          AND json_type(position_json, '$.stepId') IS 'text'
          AND (json_type(position_json, '$.episode') IS 'null' OR
            (json_type(position_json, '$.episode') IS 'integer' AND json_extract(position_json, '$.episode') > 0))
        ),
        completed_steps INTEGER NOT NULL CHECK (completed_steps >= 0),
        total_steps INTEGER NOT NULL CHECK (total_steps > 0),
        progress_keys_json TEXT NOT NULL CHECK (json_valid(progress_keys_json) AND json_type(progress_keys_json) IS 'array'),
        written_keys_json TEXT NOT NULL CHECK (json_valid(written_keys_json) AND json_type(written_keys_json) IS 'array'),
        origin_json TEXT NOT NULL CHECK (json_valid(origin_json)),
        current_run_id TEXT REFERENCES script_runs(id),
        pause_reason TEXT CHECK (pause_reason IS NULL OR pause_reason IN (
          'checkpoint', 'missing_input', 'budget_exceeded', 'failed', 'interrupted', 'outcome_unknown'
        )),
        missing_json TEXT CHECK (missing_json IS NULL OR json_valid(missing_json)),
        error_code TEXT,
        chain_error_code TEXT,
        UNIQUE (script_id, request_id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS script_auto_writes_active ON script_auto_writes(script_id)
        WHERE state IN ('running', 'paused');
    `)
  },
}, {
  version: 15,
  up(db) {
    if (db.all('PRAGMA table_info(scripts)').some(column => column.name === 'characters_json')) return
    db.exec(`ALTER TABLE scripts ADD COLUMN characters_json TEXT NOT NULL DEFAULT '{"cards":[],"jobs":[]}'
      CHECK (json_valid(characters_json) AND json_type(characters_json)='object')`)
  },
}, {
  version: 16,
  up(db) {
    if (!db.all('PRAGMA table_info(script_runs)').some(column => column.name === 'sync_current')) {
      db.exec(`ALTER TABLE script_runs ADD COLUMN sync_current INTEGER NOT NULL DEFAULT 0
        CHECK (sync_current=0 OR (sync_current=1 AND json_type(candidate_json, '$.syncDrafts') IS 'array'))`)
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS script_runs_sync_current ON script_runs(script_id) WHERE sync_current=1')
  },
}]

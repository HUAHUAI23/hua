import type { ModuleMigration } from '@hua/db'

const timestamps = 'created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL'
const backup = timestamps + ', deleted_at INTEGER, rev INTEGER NOT NULL CHECK(rev > 0), origin_device_id TEXT NOT NULL'
const media = 'media_id TEXT NOT NULL REFERENCES media_objects(id)'
const owner = 'owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL, role TEXT NOT NULL'
const uniqueOwner = 'UNIQUE(media_id, owner_kind, owner_id, role)'

/** Only immutable originals and durable references participate in backup. */
export const MEDIA_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE media_objects (
        id TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
        mime TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>=0),
        width INTEGER CHECK(width>0), height INTEGER CHECK(height>0),
        duration_ms INTEGER CHECK(duration_ms>=0), has_audio INTEGER CHECK(has_audio IN (0,1)),
        purpose TEXT NOT NULL, source_kind TEXT NOT NULL CHECK(source_kind IN ('file','stream','url')),
        source_ref TEXT, status TEXT NOT NULL CHECK(status IN ('ready','trashed','purging','purged')),
        ${backup}
      ) STRICT;
      CREATE UNIQUE INDEX media_live_hash ON media_objects(sha256) WHERE status!='purged';
      CREATE TABLE media_refs (
        id TEXT PRIMARY KEY NOT NULL, ${media}, ${owner}, ${backup}, ${uniqueOwner}
      ) STRICT;
      CREATE INDEX media_active ON media_refs(media_id) WHERE deleted_at IS NULL;
      CREATE INDEX media_owners ON media_refs(owner_kind,owner_id);
      CREATE TABLE media_runtime_refs (
        id TEXT PRIMARY KEY NOT NULL, ${media}, ${owner}, ${timestamps}, ${uniqueOwner}
      ) STRICT;
      CREATE INDEX media_runtime_owners ON media_runtime_refs(owner_kind,owner_id);
      CREATE TABLE media_local_state (
        ${media} PRIMARY KEY, availability TEXT NOT NULL CHECK(availability IN ('available','missing','corrupt','quarantined')),
        last_verified_at INTEGER, unreferenced_since INTEGER, ${timestamps}
      ) STRICT;
      CREATE TABLE media_derivations (
        id TEXT PRIMARY KEY NOT NULL, ${media}, kind TEXT NOT NULL, params_hash TEXT NOT NULL,
        generator_version TEXT NOT NULL, output_sha256 TEXT,
        status TEXT NOT NULL CHECK(status IN ('pending','running','ready','failed')),
        error_code TEXT, ${timestamps}, UNIQUE(media_id,kind,params_hash,generator_version)
      ) STRICT;
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec('ALTER TABLE media_objects ADD COLUMN fps REAL CHECK(fps > 0)')
  },
}, {
  version: 3,
  up(db) {
    db.exec('ALTER TABLE media_derivations ADD COLUMN times_ms TEXT')
  },
}, {
  version: 4,
  up(db) {
    db.exec(`
      ALTER TABLE media_local_state ADD COLUMN library_hidden INTEGER NOT NULL DEFAULT 0 CHECK(library_hidden IN (0,1));
      ALTER TABLE media_local_state ADD COLUMN library_rev INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX media_library_time ON media_objects(created_at DESC, id DESC) WHERE status='ready' AND deleted_at IS NULL;
    `)
  },
}, {
  version: 5,
  up(db) {
    db.exec(`
      CREATE TABLE media_image_edits (
        id TEXT PRIMARY KEY NOT NULL,
        output_media_id TEXT NOT NULL REFERENCES media_objects(id),
        kind TEXT NOT NULL CHECK(kind IN ('crop','annotate','collage')),
        params_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX media_image_edits_output ON media_image_edits(output_media_id, created_at DESC, id DESC);
      CREATE TABLE media_image_edit_sources (
        edit_id TEXT NOT NULL REFERENCES media_image_edits(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
        source_media_id TEXT NOT NULL REFERENCES media_objects(id),
        PRIMARY KEY (edit_id, ordinal)
      ) STRICT;
      CREATE INDEX media_image_edit_sources_source ON media_image_edit_sources(source_media_id);
    `)
  },
}]

export { migrateMediaReference } from './records.ts'

/** 迁移旧附件引用时也要登记这张表，确保同步写入 outbox。 */
export const MEDIA_REFERENCE_TABLE = { table: 'media_refs', entityType: 'media_ref' } as const

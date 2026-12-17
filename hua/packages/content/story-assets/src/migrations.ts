/** Backup-aware schema for scoped story assets, states and media bindings. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleMigration } from '@hua/db'
import type { StoryAssetsChange } from './contract.ts'
import { StoryAssetsController } from './controller.ts'
import { createStoryAssets } from './store.ts'

const uuid = 'xxxxxxxx-xxxx-7xxx-[89ab]xxx-xxxxxxxxxxxx'.replaceAll('x', '[0-9a-f]')
const entity = `
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuid}'),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('canvas', 'project')),
  scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuid}'),
  ref_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  rev INTEGER NOT NULL CHECK (rev > 0),
  origin_device_id TEXT NOT NULL
`

// A scope move must update every row through writeSyncable before commit.
const variantKey = `REFERENCES story_asset_variants(id, asset_id, scope_kind, scope_id)
  DEFERRABLE INITIALLY DEFERRED`

/** Stable keys remain reserved after deletion. Only live rows occupy names and primary slots. */
export const STORY_ASSET_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE story_assets (
        ${entity},
        asset_type TEXT NOT NULL CHECK (asset_type IN ('character', 'scene', 'prop')),
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        name_key TEXT NOT NULL CHECK (length(name_key) > 0),
        description TEXT,
        voice_media_id TEXT CHECK (voice_media_id IS NULL OR (asset_type = 'character' AND voice_media_id GLOB '${uuid}')),
        origin_json TEXT NOT NULL CHECK (json_valid(origin_json)),
        CHECK (ref_key GLOB (CASE asset_type WHEN 'character' THEN 'char' ELSE asset_type END || '_?*')),
        UNIQUE (scope_kind, scope_id, ref_key),
        UNIQUE (id, scope_kind, scope_id)
      ) STRICT;
      CREATE UNIQUE INDEX story_assets_name ON story_assets(scope_kind, scope_id, asset_type, name_key)
        WHERE deleted_at IS NULL;

      CREATE TABLE story_asset_variants (
        ${entity},
        asset_id TEXT NOT NULL,
        state_key TEXT NOT NULL CHECK (length(trim(state_key)) > 0),
        title TEXT NOT NULL CHECK (length(trim(title)) > 0),
        inherits_from_variant_id TEXT CHECK (inherits_from_variant_id IS NULL OR
          (state_key != 'base' AND inherits_from_variant_id != id)),
        CHECK (ref_key GLOB 'var_?*'),
        UNIQUE (scope_kind, scope_id, ref_key),
        UNIQUE (id, asset_id, scope_kind, scope_id),
        FOREIGN KEY (asset_id, scope_kind, scope_id) REFERENCES story_assets(id, scope_kind, scope_id)
          DEFERRABLE INITIALLY DEFERRED,
        FOREIGN KEY (inherits_from_variant_id, asset_id, scope_kind, scope_id) ${variantKey}
      ) STRICT;
      CREATE UNIQUE INDEX story_asset_states ON story_asset_variants(asset_id, state_key)
        WHERE deleted_at IS NULL;

      CREATE TABLE story_asset_images (
        ${entity},
        asset_id TEXT NOT NULL,
        variant_id TEXT NOT NULL,
        media_id TEXT NOT NULL CHECK (media_id GLOB '${uuid}'),
        caption TEXT,
        is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)),
        CHECK (ref_key GLOB 'img_?*'),
        UNIQUE (scope_kind, scope_id, ref_key),
        FOREIGN KEY (variant_id, asset_id, scope_kind, scope_id) ${variantKey}
      ) STRICT;
      CREATE UNIQUE INDEX story_asset_media ON story_asset_images(asset_id, media_id)
        WHERE deleted_at IS NULL;
      CREATE UNIQUE INDEX story_asset_primary ON story_asset_images(variant_id)
        WHERE is_primary = 1 AND deleted_at IS NULL;
    `)
  },
}, {
  version: 2,
  up(db) {
    for (const [table, prefix] of [
      ['story_assets', "CASE NEW.asset_type WHEN 'character' THEN 'char' ELSE NEW.asset_type END"],
      ['story_asset_variants', "'var'"],
      ['story_asset_images', "'img'"],
    ]) {
      const valid = `NEW.ref_key GLOB ((${prefix}) || '_[a-z0-9]*')
        AND substr(NEW.ref_key, length(${prefix}) + 2) NOT GLOB '*[^a-z0-9-]*'
        AND NEW.ref_key NOT GLOB '*--*'
        AND substr(NEW.ref_key, -1, 1) != '-'`
      for (const action of ['INSERT', 'UPDATE OF ref_key']) {
        const trigger = `${table}_ref_key_${action.startsWith('INSERT') ? 'insert' : 'update'}`
        db.exec(`CREATE TRIGGER ${trigger} BEFORE ${action} ON ${table}
          WHEN NOT (${valid}) BEGIN SELECT RAISE(ABORT, 'invalid story asset ref key'); END`)
      }
    }
  },
}]

/** Host migration plugin name. */
export const name = 'hua-story-assets'

/** The schema owns only story asset tables. */
export const inject = ['huaDb', 'mediaStore']

/**
 * Registers migrations and atomic outbox writes for the lifetime of this plugin.
 * @param ctx - Host context with the local database.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('story_assets', STORY_ASSET_MIGRATIONS), 'story asset migrations')
  for (const entityType of ['story_asset', 'story_asset_variant', 'story_asset_image']) {
    const table = `${entityType}s`
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('story_asset_image', 'backup'), 'story asset image references')
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('story_asset_voice', 'backup'), 'story asset voice references')
  function publish(change: StoryAssetsChange): void {
    try {
      ctx.emit('hua/story-assets/changed', change)
    } catch (error) {
      // A failed subscriber cannot roll back the committed change.
      ctx.logger.error(error)
    }
  }
  const assets = createStoryAssets(ctx.huaDb, ctx.mediaStore, publish)
  ctx.provide('storyAssets', assets)
  new StoryAssetsController(ctx, assets)
  ctx.on('hua/project/canvas-moved', ({ canvasId, from, to }) => {
    if (from.kind === to.kind && from.id === to.id) return
    // Ownership and conflict resolution for shared project rows belong to the future migration.
    publish({ kind: 'scope', canvasId, scope: from })
    publish({ kind: 'scope', canvasId, scope: to })
  })
}

import { dirname, join } from 'node:path'
import { Config, HuaDatabase, openTestDatabase, type SyncableRow } from '@hua/db'
import { isUuidV7, newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import * as assets from '@hua/story-assets'
import { expect, it, onTestFinished } from 'vitest'
import { install } from './host.ts'

async function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { plugin } = await install(database)
  const scope = { scope_kind: 'canvas', scope_id: newCanvasId() }
  const asset = {
    ...scope, id: assets.newAssetId(), asset_type: 'character', name: 'Li', name_key: 'li',
    ref_key: 'char_li', origin_json: JSON.stringify({ author: 'person' }),
  }
  const variant = {
    ...scope, id: assets.newVariantId(), asset_id: asset.id, state_key: 'base', title: '默认', ref_key: 'var_char-li-base',
  }
  const image = {
    ...scope, id: assets.newAssetImageId(), asset_id: asset.id, variant_id: variant.id,
    media_id: newMediaObjectId(), is_primary: 1, ref_key: 'img_li',
  }
  database.transaction(db => {
    db.writeSyncable('story_assets', asset)
    db.writeSyncable('story_asset_variants', variant)
    db.writeSyncable('story_asset_images', image)
  })
  return { database, path, plugin, asset, variant, image }
}

it('versions all three entities, records tombstones and releases each backup registration', async () => {
  const { database, plugin, asset, variant, image } = await fixture()
  const rows = [
    ['story_assets', 'story_asset', asset.id, { description: '主角' }],
    ['story_asset_variants', 'story_asset_variant', variant.id, { title: '日常' }],
    ['story_asset_images', 'story_asset_image', image.id, { caption: '正面' }],
  ] as const
  for (const [table, entityType, id, patch] of rows) {
    expect(isUuidV7(id)).toBe(true)
    const read = () => database.read(db => db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]))
    const initial = read()
    expect(initial?.created_at).toBeTypeOf('number')
    expect(initial?.updated_at).toBe(initial?.created_at)
    expect(initial).toMatchObject({ deleted_at: null, origin_device_id: database.deviceId, rev: 1 })
    database.transaction(db => { db.writeSyncable(table, { id, ...patch }) })
    expect(read()).toMatchObject({ ...patch, created_at: initial?.created_at, rev: 2 })
    database.transaction(db => { db.writeSyncable(table, { id, deleted: true }) })
    const tombstone = read()
    expect(tombstone?.deleted_at).toBeTypeOf('number')
    expect(tombstone?.updated_at).toBe(tombstone?.deleted_at)
    expect(tombstone?.rev).toBe(3)
    expect(database.read(db => db.all(
      'SELECT rev, op FROM cloud_outbox WHERE entity_type = ? AND entity_id = ? ORDER BY rev', [entityType, id],
    ))).toEqual([{ rev: 1, op: 'upsert' }, { rev: 2, op: 'upsert' }, { rev: 3, op: 'delete' }])
  }

  await plugin.dispose()
  for (const [table, , id] of rows) {
    expect(() => {
      database.transaction(db => { db.writeSyncable(table, { id }) })
    }).toThrow(expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' }))
  }
  database.registerMigrations('story_assets', assets.STORY_ASSET_MIGRATIONS)()
})

it('keeps the single voice on a version 2 character without writing a backup revision', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const release = database.registerMigrations('story_assets', assets.STORY_ASSET_MIGRATIONS.slice(0, 2))
  const tables = ['story_asset', 'story_asset_variant'].map(entityType =>
    database.registerBackupTable({ table: entityType + 's', entityType }))
  const id = assets.newAssetId()
  const voice = newMediaObjectId()
  const scope = { scope_kind: 'canvas', scope_id: newCanvasId() }
  database.transaction(db => {
    db.writeSyncable('story_assets', {
      ...scope, id, ref_key: 'char_li', asset_type: 'character', name: 'Li', name_key: 'li',
      voice_media_id: voice, origin_json: JSON.stringify({ author: 'person' }),
    })
    db.writeSyncable('story_asset_variants', {
      ...scope, id: assets.newVariantId(), asset_id: id, state_key: 'base', title: '默认', ref_key: 'var_li',
    })
  })
  for (const dispose of tables) dispose()
  release()
  const { ctx } = await install(database)
  expect(ctx.storyAssets.get(id)).toMatchObject({ voiceMediaId: voice, voices: [voice] })
  expect(database.read(db => db.all('SELECT rev FROM cloud_outbox WHERE entity_id=?', [id]))).toEqual([{ rev: 1 }])
})

it('reopens the same schema and resumes revisions without replaying inserts', async () => {
  const { database, path, plugin, image } = await fixture()
  await plugin.dispose()
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
  onTestFinished(() => { reopened.close() })
  await install(reopened)
  expect(reopened.deviceId).toBe(database.deviceId)
  reopened.transaction(db => { db.writeSyncable('story_asset_images', { id: image.id, caption: '侧面' }) })
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'story_assets' ORDER BY version"))
      .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }])
    expect(db.all('SELECT * FROM story_asset_images')).toEqual([expect.objectContaining({ ...image, rev: 2, caption: '侧面' })])
    expect(db.get('SELECT COUNT(*) AS total FROM cloud_outbox')).toEqual({ total: 4 })
  })
})

it('enforces scope and parent membership at commit and rolls back the whole outbox batch', async () => {
  const { database, asset, variant, image } = await fixture()
  const other = { ...asset, id: assets.newAssetId(), name: 'Bo', name_key: 'bo', ref_key: 'char_bo' }
  expect(() => {
    database.transaction(db => {
      db.writeSyncable('story_assets', other)
      db.writeSyncable('story_asset_variants', {
        ...variant, id: assets.newVariantId(), asset_id: other.id, ref_key: 'var_bo-wet',
        state_key: 'wet', inherits_from_variant_id: variant.id,
      })
    })
  }).toThrow(/FOREIGN KEY/)
  expect(database.read(db => db.get('SELECT id FROM story_assets WHERE id = ?', [other.id]))).toBeUndefined()
  const scope = { scope_kind: 'project', scope_id: newProjectId() }
  expect(() => {
    database.transaction(db => { db.writeSyncable('story_asset_images', { id: image.id, ...scope }) })
  }).toThrow(/FOREIGN KEY/)
  expect(database.read(db => db.get('SELECT COUNT(*) AS total FROM cloud_outbox'))).toEqual({ total: 3 })

  database.transaction(db => {
    db.writeSyncable('story_assets', { id: asset.id, ...scope })
    db.writeSyncable('story_asset_variants', { id: variant.id, ...scope })
    db.writeSyncable('story_asset_images', { id: image.id, ...scope })
  })
  expect(database.read(db => db.all('SELECT entity_id FROM cloud_outbox WHERE rev = 2')))
    .toHaveLength(3)
})

it('validates IDs, scope, reference namespaces and live uniqueness without recycling keys', async () => {
  const { database, asset, variant, image } = await fixture()
  const write = (table: string, row: SyncableRow) => {
    database.transaction(db => { db.writeSyncable(table, row) })
  }
  expect(() => { write('story_assets', { ...asset, id: 'invalid' }) }).toThrow(/CHECK/)
  expect(() => { write('story_assets', { id: asset.id, scope_kind: 'global' }) }).toThrow(/CHECK/)
  expect(() => { write('story_assets', { id: asset.id, ref_key: 'img_li' }) }).toThrow(/invalid story asset ref key/)
  expect(() => { write('story_assets', { ...asset, id: assets.newAssetId(), ref_key: 'char_bad!' }) })
    .toThrow(/invalid story asset ref key/)
  expect(() => { write('story_assets', { ...asset, id: assets.newAssetId(), ref_key: 'char_a_b' }) })
    .toThrow(/invalid story asset ref key/)
  expect(() => { write('story_asset_variants', { ...variant, id: assets.newVariantId(), ref_key: 'var_bad-' }) })
    .toThrow(/invalid story asset ref key/)
  expect(() => { write('story_asset_images', { ...image, id: assets.newAssetImageId(), ref_key: 'img_bad--key' }) })
    .toThrow(/invalid story asset ref key/)
  expect(() => { write('story_assets', { ...asset, id: assets.newAssetId(), ref_key: 'char_other' }) }).toThrow(/UNIQUE/)
  write('story_assets', { ...asset, id: assets.newAssetId(), scope_kind: 'project' })
  expect(() => { write('story_asset_variants', { ...variant, id: assets.newVariantId(), ref_key: 'var_other' }) }).toThrow(/UNIQUE/)
  const copy = { ...image, id: assets.newAssetImageId(), ref_key: 'img_other' }
  expect(() => { write('story_asset_images', { ...copy, is_primary: 0 }) }).toThrow(/UNIQUE/)
  expect(() => { write('story_asset_images', { ...copy, media_id: newMediaObjectId() }) }).toThrow(/UNIQUE/)
  write('story_asset_images', { id: image.id, deleted: true })
  expect(() => { write('story_asset_images', { ...copy, ref_key: image.ref_key }) }).toThrow(/UNIQUE/)
  write('story_asset_images', copy)
})

it('publishes one owner invalidation after commit, suppressing duplicate bindings and rejected writes', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx, plugin } = await install(database)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const changes: assets.StoryAssetsChange[] = []
  const visible: number[] = []
  ctx.on('hua/story-assets/changed', change => {
    changes.push(change)
    visible.push(ctx.storyAssets.list(change.scope).length)
  })
  const asset = ctx.storyAssets.upsert(scope, {
    type: 'prop', name: '伞', variants: [{ stateKey: 'wet', title: '雨天' }],
  }, { author: 'person' })
  const variant = ctx.storyAssets.get(asset.id).variants.find(item => item.stateKey === 'wet')
  if (!variant) throw new Error('Missing wet variant')
  const image = ctx.storyAssets.addImage(variant.id, newMediaObjectId())
  ctx.storyAssets.addImage(variant.id, image.mediaId)
  expect(() => {
    ctx.storyAssets.deleteVariant(asset.defaultVariantId)
  }).toThrow(assets.AssetError)
  ctx.storyAssets.updateImage(image.id, { caption: '伞面' })
  ctx.storyAssets.removeImage(image.id)
  ctx.storyAssets.deleteVariant(variant.id)
  ctx.storyAssets.delete(asset.id)
  const update = { kind: 'upsert', scope, assetId: asset.id }
  expect(changes).toEqual([update, update, update, update, update, { ...update, kind: 'delete' }])
  expect(visible).toEqual([1, 1, 1, 1, 1, 0])

  await plugin.dispose()
})

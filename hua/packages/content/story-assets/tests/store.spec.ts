import { openTestDatabase, type SqliteSession } from '@hua/db'
import { newCanvasId, newMediaObjectId, newProjectId, type MediaObjectId } from '@hua/ids'
import { MediaError, type MediaOwnerRef, type MediaStore } from '@hua/media-store'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createStoryAssets } from '../src/store.ts'
import { storyAssetProjectScope } from '../src/scope.ts'
import { STORY_ASSET_MIGRATIONS } from '../src/migrations.ts'
import type { AssetScope } from '../src/contract.ts'
import { storyAssetsContract } from './contract.ts'

interface Fixture {
  readonly assets: ReturnType<typeof createStoryAssets>
  readonly canvas: Extract<AssetScope, { kind: 'canvas' }>
  readonly project: Extract<AssetScope, { kind: 'project' }>
  readonly images: readonly [MediaObjectId, MediaObjectId, MediaObjectId]
  readonly clip: MediaObjectId
  readonly voice: MediaObjectId
  readonly database: ReturnType<typeof openTestDatabase>['database']
  failNextRef(): void
}

const fixture = (): Fixture => {
  const opened = openTestDatabase()
  onTestFinished(opened.cleanup)
  const { database } = opened
  database.registerMigrations('story_assets', STORY_ASSET_MIGRATIONS)
  for (const [table, entityType] of [
    ['story_assets', 'story_asset'], ['story_asset_variants', 'story_asset_variant'],
    ['story_asset_images', 'story_asset_image'],
  ] as const) database.registerBackupTable({ table, entityType })
  database.transaction(session => {
    session.exec(`
      CREATE TABLE test_media_refs(media_id TEXT NOT NULL, owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL,
        role TEXT NOT NULL, PRIMARY KEY(media_id, owner_kind, owner_id, role)) STRICT;
    `)
  })
  const clip = newMediaObjectId()
  let rejectRef = false
  const media = {
    get: (id: MediaObjectId) => id === clip
      ? { status: 'ready', mime: 'video/mp4', durationMs: 1250, bytes: 98234 }
      : { status: 'ready', mime: 'audio/wav' },
    registerOwnerKind: () => () => undefined,
    ref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession) {
      if (!session) throw new Error('Expected the story asset transaction')
      session.run('INSERT INTO test_media_refs VALUES(?,?,?,?)', [id, owner.kind, owner.id, owner.role])
      if (rejectRef) {
        rejectRef = false
        throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
      }
    },
    unref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession) {
      if (!session) throw new Error('Expected the story asset transaction')
      session.run('DELETE FROM test_media_refs WHERE media_id=? AND owner_kind=? AND owner_id=? AND role=?',
        [id, owner.kind, owner.id, owner.role])
    },
  } as Pick<MediaStore, 'registerOwnerKind' | 'ref' | 'unref'> as MediaStore
  return {
    assets: createStoryAssets(database, media),
    canvas: { kind: 'canvas', id: newCanvasId() },
    project: { kind: 'project', id: newProjectId() },
    images: [newMediaObjectId(), newMediaObjectId(), newMediaObjectId()],
    clip, voice: newMediaObjectId(),
    database,
    failNextRef: () => { rejectRef = true },
  }
}

describe('persistent storyAssets service', () => { storyAssetsContract(fixture) })

it('soft-deletes an asset and its children while preserving the allocated keys', () => {
  const { assets, canvas, images: [media], database } = fixture()
  const asset = assets.upsert(canvas, { type: 'character', name: 'Li', variants: [{ stateKey: 'wet', title: '淋湿' }] }, { author: 'person' })
  const wet = assets.get(asset.id).variants.find(item => item.stateKey === 'wet')
  if (!wet) throw new Error('Missing wet variant')
  const image = assets.addImage(wet.id, media)
  assets.delete(asset.id)
  expect(assets.list(canvas)).toEqual([])
  expect(assets.resolveRef(canvas, asset.refKey)).toBeUndefined()
  expect(assets.resolveRef(canvas, image.refKey)).toBeUndefined()
  expect(database.read(session => session.get('SELECT deleted_at FROM story_assets WHERE id=?', [asset.id])?.deleted_at)).toBeTypeOf('number')
  expect(database.read(session => session.all('SELECT * FROM test_media_refs'))).toEqual([])
  const replacement = assets.upsert(canvas, { type: 'character', name: 'Li' }, { author: 'person' })
  expect(replacement.refKey).not.toBe(asset.refKey)
})

it('soft-deletes variant images and blocks deletion while another state inherits them', () => {
  const { assets, canvas, images: [media], database } = fixture()
  const asset = assets.upsert(canvas, {
    type: 'character', name: 'Li', variants: [{ stateKey: 'wet', title: '雨天' }],
  }, { author: 'person' })
  const wet = assets.get(asset.id).variants.find(item => item.stateKey === 'wet')
  if (!wet) throw new Error('Missing wet variant')
  assets.upsert(canvas, {
    type: 'character', name: 'Li', variants: [{ stateKey: 'heavy-rain', title: '暴雨', inheritsFromVariantId: wet.id }],
  }, { author: 'person' })
  const image = assets.addImage(wet.id, media)
  expect(() => { assets.deleteVariant(wet.id) }).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
  const child = assets.get(asset.id).variants.find(item => item.stateKey === 'heavy-rain')
  if (!child) throw new Error('Missing child variant')
  assets.deleteVariant(child.id)
  assets.deleteVariant(wet.id)
  expect(assets.resolveRef(canvas, image.refKey)).toBeUndefined()
  expect(database.read(session => session.get('SELECT deleted_at FROM story_asset_images WHERE id=?', [image.id])?.deleted_at)).toBeTypeOf('number')
  expect(database.read(session => session.all('SELECT * FROM test_media_refs'))).toEqual([])
})

it('rolls back media references and image rows when media reference creation fails', () => {
  const setup = fixture()
  const { assets, canvas, images: [media], database } = setup
  const asset = assets.upsert(canvas, { type: 'character', name: 'Li' }, { author: 'person' })
  setup.failNextRef()
  expect(() => assets.addImage(asset.defaultVariantId, media)).toThrow(
    expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }),
  )
  expect(database.read(session => session.all('SELECT id FROM story_asset_images'))).toEqual([])
  expect(database.read(session => session.all('SELECT * FROM test_media_refs'))).toEqual([])
})

it('copies clips and media ownership atomically, and keeps the copy after the source is deleted', () => {
  const setup = fixture()
  const { assets, canvas, project, clip, voice, images: [image], database } = setup
  const source = assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: voice, videoMediaId: clip, createOnly: true }, { author: 'person' })
  assets.addImage(source.defaultVariantId, image)
  const refs = () => database.read(db => db.all('SELECT media_id, owner_kind, owner_id FROM test_media_refs'))
  const before = refs()
  setup.failNextRef()
  expect(() => assets.copy(source.id, project, {}, { author: 'person' })).toThrow(expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }))
  expect(assets.list(project)).toEqual([])
  expect(refs()).toEqual(before)
  const copy = assets.copy(source.id, project, {}, { author: 'person' })
  expect(copy.videoCount).toBe(1)
  assets.delete(source.id)
  const [binding] = assets.get(copy.id).images
  expect(refs()).toEqual(expect.arrayContaining([
    { media_id: clip, owner_kind: 'story_asset_video', owner_id: copy.id },
    { media_id: voice, owner_kind: 'story_asset_voice', owner_id: copy.id },
    { media_id: image, owner_kind: 'story_asset_image', owner_id: binding?.id },
  ]))
  expect(refs()).toHaveLength(3)
})

it.each(['character', 'scene', 'prop'] as const)('backs up video bindings and tombstones for %s', type => {
  const setup = fixture()
  const { assets, project, database, clip, voice } = setup
  const { id } = assets.upsert(project, { type, name: 'Rain' }, { author: 'person' })
  const bind = () => assets.changeVideo(id, { mediaId: clip, action: 'bind' })
  const refs = () => database.read(db => db.all('SELECT media_id, owner_kind FROM test_media_refs'))
  expect(() => assets.changeVideo(id, { mediaId: voice, action: 'bind' })).toThrow(expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }))
  setup.failNextRef()
  expect(bind).toThrow(expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }))
  expect(refs()).toEqual([])
  const video = { mediaId: clip, mime: 'video/mp4', poster: 'poster', durationMs: 1250, bytes: 98234 }
  expect(bind()).toEqual([video])
  expect(bind()).toEqual([video])
  expect(assets.get(id)).toMatchObject({ videos: [video], videoCount: 1 })
  expect(refs()).toEqual([{ media_id: clip, owner_kind: 'story_asset_video' }])
  const scope = storyAssetProjectScope(database, { get: () => { throw new Error('not a canvas') } }, 'story_asset_video')
  expect(scope(id)).toBe(project.id)
  assets.changeVideo(id, { mediaId: clip, action: 'remove' })
  expect(refs()).toEqual([])
  bind()
  assets.delete(id)
  expect(refs()).toEqual([])
  expect(database.read(db => db.get('SELECT deleted_at FROM story_assets WHERE id=?', [id])?.deleted_at)).toBeTypeOf('number')
  expect(database.read(db => db.all('SELECT rev FROM cloud_outbox WHERE entity_id=? ORDER BY rev', [id])))
    .toEqual([{ rev: 1 }, { rev: 2 }, { rev: 3 }, { rev: 4 }, { rev: 5 }])
})

it('creates an asset and its first clip atomically', () => {
  const { assets, canvas, clip, voice } = fixture()
  const create = (videoMediaId: MediaObjectId) => assets.upsert(canvas,
    { type: 'scene', name: 'Rain', createOnly: true, videoMediaId }, { author: 'person' })
  expect(() => create(voice)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }))
  expect(assets.list(canvas)).toEqual([])
  const { id } = create(clip)
  expect(assets.get(id).videos[0]?.mediaId).toBe(clip)
  expect(assets.manifest(canvas).text).not.toContain(clip)
})

it('backs up voice edits once and releases every voice when deleting the character', () => {
  const { assets, canvas, voice, images: [second], database } = fixture()
  const { id } = assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: voice }, { author: 'person' })
  assets.changeVoice(id, second, 'bind')
  assets.changeVoice(id, second, 'bind')
  assets.changeVoice(id, second, 'primary')
  const refs = () => database.read(db => db.all('SELECT * FROM test_media_refs'))
  expect(refs()).toHaveLength(2)
  expect(database.read(db => db.all('SELECT rev FROM cloud_outbox WHERE entity_id=? ORDER BY rev', [id])))
    .toEqual([{ rev: 1 }, { rev: 2 }, { rev: 3 }])
  assets.delete(id)
  expect(refs()).toEqual([])
})

it('keeps voice media references atomic across replacement, clearing, deletion and failure', () => {
  const setup = fixture()
  const { assets, canvas, voice, images: [replacement], database } = setup
  const asset = assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: voice }, { author: 'person' })
  const refs = () => database.read(session => session.all(
    'SELECT media_id, owner_kind, owner_id, role FROM test_media_refs ORDER BY media_id',
  ))
  expect(refs()).toEqual([{ media_id: voice, owner_kind: 'story_asset_voice', owner_id: asset.id, role: 'voice' }])

  assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: replacement }, { author: 'person' })
  expect(refs()).toEqual([{ media_id: replacement, owner_kind: 'story_asset_voice', owner_id: asset.id, role: 'voice' }])

  setup.failNextRef()
  expect(() => assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: voice }, { author: 'person' }))
    .toThrow(expect.objectContaining({ code: 'HUA_ASSET_MEDIA_INVALID' }))
  expect(assets.get(asset.id).voiceMediaId).toBe(replacement)
  expect(refs()).toEqual([{ media_id: replacement, owner_kind: 'story_asset_voice', owner_id: asset.id, role: 'voice' }])

  assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: null }, { author: 'person' })
  expect(refs()).toEqual([])
  assets.upsert(canvas, { type: 'character', name: 'Li', voiceMediaId: voice }, { author: 'person' })
  assets.delete(asset.id)
  expect(refs()).toEqual([])
})

it('resolves image and voice owners through project and canvas scopes until the owner is deleted', () => {
  const { assets, canvas, project, images: [media], voice, database } = fixture()
  const canvasProject = newProjectId()
  const canvasService = { get: () => ({ id: canvas.id, title: 'c', projectId: canvasProject, createdAt: 1, updatedAt: 1 }) }
  const imageScope = storyAssetProjectScope(database, canvasService, 'story_asset_image')
  const voiceScope = storyAssetProjectScope(database, canvasService, 'story_asset_voice')
  const hero = assets.upsert(project, { type: 'character', name: 'Li', voiceMediaId: voice }, { author: 'person' })
  const scene = assets.upsert(canvas, { type: 'scene', name: 'Street' }, { author: 'person' })
  const image = assets.addImage(scene.defaultVariantId, media)
  expect(voiceScope(hero.id)).toBe(project.id)
  expect(imageScope(image.id)).toBe(canvasProject)
  expect(imageScope(hero.id)).toBeUndefined()
  assets.delete(scene.id)
  expect(imageScope(image.id)).toBeUndefined()
})

import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../src/index.ts'
import { Derivatives } from '../src/derive.ts'
import { Store } from '../src/store.ts'

async function createMediaFixture() {
  const env = await createTestEnvironment()
  onTestFinished(() => env.cleanup())
  const { home, database } = env
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  const store = new Store(database, home, Config({}))
  store.registerOwnerKind('canvas_node', 'backup')
  const derive = new Derivatives(store, () => {})
  onTestFinished(() => derive.dispose())
  return { home, database, store, derive }
}

it('derives cropped media without mutating the original and persists single- and multi-source lineage across restarts', async () => {
  const { home, database, store, derive } = await createMediaFixture()

  const rgba = Buffer.alloc(120 * 80 * 4)
  for (let i = 0; i < 120 * 80; i++) {
    rgba[i * 4] = 65
    rgba[i * 4 + 1] = 118
    rgba[i * 4 + 2] = 230
    rgba[i * 4 + 3] = i % 2 === 0 ? 0 : 255
  }
  const sourcePath = join(home, 'source.png')
  const sourceBytes = await sharp(rgba, { raw: { width: 120, height: 80, channels: 4 } }).png().toBuffer()
  await writeFile(sourcePath, sourceBytes)

  const original = await store.importFile(sourcePath, {
    purpose: 'upload',
    owner: { kind: 'canvas_node', id: 'canvas-1:node-1', role: 'upload' },
  })

  const edited = await derive.editImage({
    kind: 'crop',
    sourceMediaId: original.id,
    aspect: '1:1',
    anchor: 'right',
    owner: { kind: 'canvas_node', id: 'canvas-1:node-1:v2', role: 'source' },
  })

  expect(edited.media.id).not.toBe(original.id)
  expect(edited.media.purpose).toBe('derived')
  expect(edited.media.mime).toBe('image/png')
  expect(edited.media.width).toBe(80)
  expect(edited.media.height).toBe(80)
  expect(edited.rect).toEqual({ x: 40, y: 0, width: 80, height: 80 })

  expect(database.read(db => db.all(
    "SELECT entity_type FROM cloud_outbox WHERE entity_id=? OR entity_id IN (SELECT id FROM media_refs WHERE media_id=?) ORDER BY entity_type",
    [edited.media.id, edited.media.id],
  ))).toEqual([{ entity_type: 'media_object' }, { entity_type: 'media_ref' }])

  expect(await readFile(store.pathFor(original.id))).toEqual(sourceBytes)
  expect(await readdir(join(home, 'tmp', 'media-imports'))).toEqual([])

  // Reopen Store + Derivatives on the same database to verify restart durability and multi-source lineage support.
  const reopenedStore = new Store(database, home, Config({}))
  const reopenedDerive = new Derivatives(reopenedStore, () => {})
  onTestFinished(() => reopenedDerive.dispose())

  const lineage = reopenedDerive.imageLineage(edited.media.id)
  expect(lineage).toMatchObject({
    outputMediaId: edited.media.id,
    sourceMediaIds: [original.id],
    kind: 'crop',
    params: {
      aspect: '1:1',
      anchor: 'right',
      rect: { x: 40, y: 0, width: 80, height: 80 },
      sourceWidth: 120,
      sourceHeight: 80,
    },
  })
  expect(reopenedDerive.derivedFrom(original.id)).toHaveLength(1)

  // Shared lineage service also supports multi-source collage and annotation records.
  const collageLineage = reopenedDerive.recordImageEdit({
    outputMediaId: edited.media.id,
    sourceMediaIds: [original.id, edited.media.id],
    kind: 'collage',
    params: { layout: 'horizontal', gap: 16 },
  })
  expect(reopenedDerive.imageLineage(edited.media.id)).toEqual(collageLineage)
  expect(reopenedDerive.derivedFrom(original.id).map(item => item.kind)).toEqual(['collage', 'crop'])
})

it('按照片方向在透明原图上合成标注，中文和 XML 字符按纯文字处理，保留可编辑参数', async () => {
  const { home, store, derive } = await createMediaFixture()
  const path = join(home, 'rotated.png')
  await sharp({ create: { width: 400, height: 600, channels: 4, background: 'transparent' } })
    .withMetadata({ orientation: 6 }).png().toFile(path)
  const original = await store.importFile(path, { purpose: 'upload' })
  const style = { size: 2, color: '#ef3038' as const }
  const points = [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.4 }]
  const marks = [
    ...(['pen', 'ellipse', 'box', 'arrow'] as const).map(kind => ({ kind, points, ...style })),
    { kind: 'text' as const, points: [{ x: 0.1, y: 0.6 }], text: '换成蓝天<&>', ...style },
  ]
  const request = { kind: 'annotate' as const, sourceMediaId: original.id, marks }
  const { media, lineage } = await derive.editImage(request)
  expect(media).toMatchObject({ width: 600, height: 400, mime: 'image/png' })
  expect(lineage).toMatchObject({ kind: 'annotate', sourceMediaIds: [original.id], params: { marks } })
  const pixels = await sharp(store.pathFor(media.id)).ensureAlpha().raw().toBuffer()
  expect(pixels[3]).toBe(0)
  expect(pixels[(40 * 600 + 200) * 4 + 3]).toBe(255)
  expect(pixels.subarray(240 * 600 * 4).some(value => value > 0)).toBe(true)
  for (const invalid of [[], [{ ...marks[0]!, points: [] }], [{ ...marks[4]!, text: ' ' }],
    [{ ...marks[0]!, points: [{ x: 2, y: 0 }, ...points] }]]) {
    await expect(derive.editImage({ ...request, marks: invalid })).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
  }
})

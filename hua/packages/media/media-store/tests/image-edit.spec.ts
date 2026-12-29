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

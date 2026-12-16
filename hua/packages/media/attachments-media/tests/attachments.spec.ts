import { createHash } from 'node:crypto'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as SqlitePersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import { Session } from '@deepseek-ai/dsh-session-store'
import { MediaObjectIdSchema } from '@hua/contracts'
import * as Database from '@hua/db'
import * as Media from '@hua/media-store'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import MediaAttachmentStore, { type Config } from '../src/index.ts'

async function fixture(config: Partial<Config> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'hua-attachments-'))
  const contexts: Context[] = []
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))
  onTestFinished(async () => {
    try {
      for (const ctx of contexts.reverse()) await ctx.fiber.dispose()
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })
  async function start() {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Database, {}).await()
    await ctx.plugin(Media, {}).await()
    await ctx.plugin(MediaAttachmentStore, config).await()
    return ctx
  }
  const data = await sharp({ create: { width: 24, height: 16, channels: 3, background: 'red' } }).png().toBuffer()
  const input = { data, mediaType: 'image/png' as const, name: 'C:\\pictures\\red.png' }
  return { ctx: await start(), input, home, start }
}

it('shares one immutable media object across names, repeated batches and another media consumer', async () => {
  const { ctx, input, home } = await fixture()
  const sha256 = createHash('sha256').update(input.data).digest('hex')
  const ref = { attachmentId: AttachmentId(`sha256:${sha256}`), mediaType: input.mediaType,
    bytes: input.data.length, width: 24, height: 16, name: 'red.png' }
  const imported = vi.fn()
  ctx.on('hua/media/imported', imported)
  expect(await ctx.attachments.saveImages([input, { ...input, name: '/images/other.png' }]))
    .toEqual([ref, { ...ref, name: 'other.png' }])
  expect(imported).toHaveBeenCalledOnce()
  expect(imported.mock.calls[0]?.[0]).toMatchObject({ sha256, purpose: 'chat_attachment' })
  expect(await ctx.attachments.saveImage(input)).toEqual(ref)
  const file = join(home, 'upload.png')
  await writeFile(file, input.data)
  const shared = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  expect(shared.sha256).toBe(sha256)
  expect(ctx.huaDb.read(db => db.all('SELECT id FROM media_objects'))).toEqual([{ id: shared.id }])
  expect(ctx.huaDb.read(db => db.all('SELECT * FROM media_runtime_refs'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all(`SELECT r.media_id, r.owner_kind, r.owner_id, r.role, r.rev, r.deleted_at, o.op
    FROM media_refs r JOIN cloud_outbox o ON o.entity_id=r.id AND o.entity_type='media_ref'`))).toEqual([{
    media_id: shared.id, owner_kind: 'chat_attachment', owner_id: ref.attachmentId, role: 'image',
    rev: 1, deleted_at: null, op: 'upsert',
  }])
  const stored = await ctx.attachments.readImage(ref)
  expect(stored.ref).toEqual(ref)
  expect(Buffer.from(stored.data)).toEqual(input.data)
})

it('validates the complete batch before importing and snapshots bytes before asynchronous decode', async () => {
  const { ctx, input } = await fixture({ maxImagesPerMessage: 2 })
  const imported = vi.fn()
  ctx.on('hua/media/imported', imported)
  await ctx.attachments.validateImage(input)
  await expect(ctx.attachments.saveImage({ ...input, mediaType: 'image/jpeg' }))
    .rejects.toMatchObject({ code: 'IMAGE_TYPE_MISMATCH' })
  await expect(ctx.attachments.saveImages([input, { ...input, data: input.data.subarray(0, 45) }]))
    .rejects.toMatchObject({ code: 'INVALID_IMAGE' })
  await expect(ctx.attachments.saveImages([input, input, input])).rejects.toMatchObject({ code: 'TOO_MANY_IMAGES' })
  expect(imported).not.toHaveBeenCalled()
  const original = Buffer.from(input.data)
  const saving = ctx.attachments.saveImage(input)
  input.data.fill(0)
  expect(Buffer.from((await ctx.attachments.readImage(await saving)).data)).toEqual(original)
})

it('rejects invalid references, cancellation, missing originals and same-length byte corruption', async () => {
  const { ctx, input } = await fixture()
  const ref = await ctx.attachments.saveImage(input)
  const read = ctx.attachments.readImage.bind(ctx.attachments)
  await expect(read({ ...ref, attachmentId: AttachmentId('../picture') })).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT_REF' })
  await expect(read({ ...ref, attachmentId: AttachmentId('sha256:' + '0'.repeat(64)) }))
    .rejects.toMatchObject({ code: 'ATTACHMENT_NOT_FOUND' })
  for (const changed of [{ bytes: ref.bytes + 1 }, { width: 1 }, { height: 1 }, { mediaType: 'image/jpeg' as const }]) {
    await expect(read({ ...ref, ...changed })).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' })
  }
  const reason = new Error('cancel')
  await expect(read(ref, AbortSignal.abort(reason))).rejects.toBe(reason)
  const id = MediaObjectIdSchema.parse(ctx.huaDb.read(db => db.get('SELECT id FROM media_objects'))?.id)
  const path = ctx.mediaStore.pathFor(id)
  await writeFile(path, Buffer.alloc(ref.bytes))
  await expect(read(ref)).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' })
  await unlink(path)
  await expect(read(ref)).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_FOUND' })
})

it('rolls back the retention reference if the attachment index cannot commit', async () => {
  const { ctx, input } = await fixture()
  ctx.huaDb.transaction(db => {
    db.exec(`CREATE TRIGGER reject_index BEFORE INSERT ON attachment_images
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  })
  await expect(ctx.attachments.saveImage(input)).rejects.toMatchObject({ code: 'ATTACHMENT_WRITE_FAILED' })
  expect(ctx.huaDb.read(db => db.all('SELECT * FROM media_refs'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all("SELECT * FROM cloud_outbox WHERE entity_type='media_ref'"))).toEqual([])
  expect(ctx.huaDb.read(db => db.all('SELECT * FROM media_runtime_refs'))).toEqual([])
  ctx.huaDb.transaction(db => { db.exec('DROP TRIGGER reject_index') })
  const ref = await ctx.attachments.saveImage(input)
  expect((await ctx.attachments.readImage(ref)).ref).toEqual(ref)
})

async function mountSessions(ctx: Context, home: string) {
  await ctx.plugin(SqlitePersistence, { root: join(home, 'sessions'), compression: 'none' }).await()
  await ctx.plugin(PersistedSessionDataService).await()
}

it('reads the normalized image from a cold SQLite Session without importing or deriving it again', async () => {
  const { ctx, input, home, start } = await fixture({ normalizedImageMaxDimension: 12 })
  await mountSessions(ctx, home)
  const id = SessionId('cold-image')
  const ref = await ctx.attachments.saveImage(input)
  expect(ref).toMatchObject({ width: 12, height: 8, originalDimensions: { width: 24, height: 16 } })
  const original = await ctx.attachments.readImage(ref)
  const data = await ctx.sessionData.create(buildSessionHeader(id))
  try {
    const session = Session.fromData(data, { mode: 'create' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment: ref }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    await data.flush()
  } finally {
    await data.close()
  }
  await ctx.fiber.dispose()

  const cold = await start()
  const imported = vi.fn()
  const derived = vi.fn()
  cold.on('hua/media/imported', imported)
  cold.on('hua/media/derived', derived)
  await mountSessions(cold, home)
  const restored = await cold.sessionData.open(id, { mode: 'write' })
  try {
    const session = Session.fromData(restored, { mode: 'restore' })
    const block = session.deriveMessages()[0]?.content[0]
    if (block?.type !== 'image') throw new Error('Expected a restored image block')
    expect(block.attachment).toEqual(ref)
    expect(block.attachment).not.toBe(ref)
    expect(await cold.attachments.readImage(block.attachment)).toEqual(original)
    expect(imported).not.toHaveBeenCalled()
    expect(derived).not.toHaveBeenCalled()
  } finally {
    await restored.close()
  }
})

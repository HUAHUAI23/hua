import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as SqlitePersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import { Session } from '@deepseek-ai/dsh-session-store'
import { MediaObjectIdSchema } from '@hua/contracts'
import { newProjectId, uuidv7 } from '@hua/ids'
import * as Database from '@hua/db'
import { upgradeHuaDatabase } from '@hua/hua-base/migrations'
import * as Media from '@hua/media-store'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import MediaAttachmentStore, { type Config } from '../src/index.ts'

function expectTextContaining(block: ContentBlock | undefined, expected: string): void {
  expect(block?.type).toBe('text')
  if (block?.type !== 'text') throw new Error('Expected a text content block')
  expect(block.text).toContain(expected)
}

async function fixture(config: Partial<Config> = {}, initialVersion: 'current' | 'v1' = 'current') {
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
  async function start(version: 'current' | 'v1' = 'current') {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Database, {}).await()
    ctx.provide('ffmpeg', {
      resolve: () => ({ ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', version: 'test' }),
      run: async () => '',
      async probe(path) {
        const header = await readFile(path).then(data => data.subarray(0, 12).toString('latin1'))
        return header.startsWith('RIFF')
          ? { format: { duration: '2', format_name: 'wav' }, streams: [{ codec_type: 'audio' }] }
          : { format: { duration: '10', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 24, height: 16 }] }
      },
    })
    await ctx.plugin(Media, {}).await()
    if (version === 'v1') {
      ctx.effect(() => ctx.mediaStore.registerOwnerKind('chat_attachment', 'local'))
      ctx.effect(() => ctx.huaDb.registerMigrations('attachment_images', [{
        version: 1,
        up(db) {
          db.exec(`CREATE TABLE attachment_images (
            media_id TEXT PRIMARY KEY NOT NULL, attachment_id TEXT UNIQUE NOT NULL,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
          ) STRICT`)
        },
      }]))
    } else {
      await ctx.plugin(MediaAttachmentStore, config).await()
    }
    return ctx
  }
  const data = await sharp({ create: { width: 24, height: 16, channels: 3, background: 'red' } }).png().toBuffer()
  const input = { data, mediaType: 'image/png' as const, name: 'C:\\pictures\\red.png' }
  return { ctx: await start(initialVersion), input, home, start }
}

it('resizes request images within route limits and rejects an impossible byte cap', async () => {
  const { ctx } = await fixture()
  const data = await sharp({ create: { width: 320, height: 240, channels: 3, background: 'red' } }).png().toBuffer()
  const ref = await ctx.attachments.saveImage({ data, mediaType: 'image/png' })
  const target = { width: 160, height: 100, maxImageBytes: 320, imageTargetBytes: 300 }
  expect(ref.bytes).toBeGreaterThan(target.maxImageBytes)
  const request = await ctx.attachments.readImageRequest(ref, target)
  const actual = await sharp(request.data).metadata()
  expect(actual.width).toBe(request.width)
  expect(actual.height).toBe(request.height)
  expect(actual.width).toBeLessThanOrEqual(target.width)
  expect(actual.height).toBeLessThanOrEqual(target.height)
  expect(request.data.byteLength).toBeLessThanOrEqual(target.maxImageBytes)
  expect(Buffer.from((await ctx.attachments.readImage(ref)).data)).toEqual(data)
  await expect(ctx.attachments.readImageRequest(ref, { ...target, maxImageBytes: 1, imageTargetBytes: 1 }))
    .rejects.toMatchObject({ code: 'IMAGE_REQUEST_TOO_LARGE' })
})

it('stores video, audio, text, Markdown, and PDF under stable media IDs and projects bounded model input', async () => {
  const { ctx, input } = await fixture({ maxVideoFrames: 2, maxDocumentTokens: 2 })
  const video = await ctx.mediaAttachments.saveMedia({
    data: Buffer.from('0000ftypmp42video'), mediaType: 'video/mp4', name: 'C:\\clips\\take.mp4',
  })
  const audio = await ctx.mediaAttachments.saveMedia({
    data: Buffer.from('RIFF0000WAVEaudio'), mediaType: 'audio/wav', name: 'voice.wav',
  })
  const markdown = await ctx.mediaAttachments.saveMedia({
    data: Buffer.from('# heading and more'), mediaType: 'text/markdown', name: 'notes.md',
  })
  const text = await ctx.mediaAttachments.saveMedia({
    data: Buffer.from('plain text'), mediaType: 'text/plain', name: 'notes.txt',
  })
  const pdf = await ctx.mediaAttachments.saveMedia({
    data: Buffer.from('%PDF-1.4\\nmetadata only'), mediaType: 'application/pdf', name: 'scan.pdf',
  })
  for (const ref of [video, audio, markdown, text, pdf]) {
    expect(ctx.mediaStore.get(ref.mediaId)).toMatchObject({ id: ref.mediaId, mime: ref.mediaType, bytes: ref.bytes })
  }
  expect(ctx.huaDb.read(db => db.all('SELECT media_id, owner_id, role FROM media_refs ORDER BY owner_id')))
    .toHaveLength(5)

  const digest = createHash('sha256').update(input.data).digest('hex')
  const derive = vi.spyOn(ctx.mediaDerive, 'derive').mockResolvedValue({
    kind: 'frames', id: uuidv7() as Media.DerivationId, mediaId: video.mediaId, width: 24, height: 16, durationMs: 10_000,
    frames: [0, 9_999].map(timeMs => ({ bytes: input.data, sha256: digest, timeMs })),
    sha256: 'a'.repeat(64),
  })
  const videoBlocks = await ctx.mediaAttachments.toModelInput(video, ['text', 'image'])
  expect(derive).toHaveBeenCalledWith(video.mediaId, { kind: 'frames', timesMs: [0, 9_999] }, undefined)
  expect(videoBlocks.map(block => block.type)).toEqual(['text', 'image', 'image'])
  expectTextContaining(videoBlocks[0], '10000 ms')
  expectTextContaining(videoBlocks[0], '0, 9999 ms')
  const controller = new AbortController()
  const saving = vi.spyOn(ctx.attachments, 'saveImages')
  const pending = ctx.mediaAttachments.toModelInput(video, ['image'], controller.signal)
  controller.abort()
  await expect(pending).rejects.toBe(controller.signal.reason)
  expect(saving).not.toHaveBeenCalled()
  const unsupportedVideo = await ctx.mediaAttachments.toModelInput(video, ['text'])
  expectTextContaining(unsupportedVideo[0], 'no video frames were sent')
  expectTextContaining((await ctx.mediaAttachments.toModelInput(audio, ['text']))[0], 'voice.wav')
  expectTextContaining((await ctx.mediaAttachments.toModelInput(markdown, ['text']))[0], 'truncated at the 2-token budget')
  expectTextContaining((await ctx.mediaAttachments.toModelInput(text, ['text']))[0], 'plain te')
  expectTextContaining((await ctx.mediaAttachments.toModelInput(pdf, ['text']))[0], 'PDF text extraction is unavailable')
  const image = await ctx.attachments.saveImage(input)
  expect(await ctx.mediaAttachments.toModelInput(image, ['text', 'image'])).toEqual([{ type: 'image', attachment: image }])
  expectTextContaining((await ctx.mediaAttachments.toModelInput(image, ['text']))[0], 'image input is not supported')
})

it('rejects oversized attachments and overlong audio and video before publication', async () => {
  const { ctx, home } = await fixture({ maxAttachmentBytes: 32, maxVideoDurationMs: 1_000, maxAudioDurationMs: 1_000 })
  const imported = vi.fn()
  ctx.on('hua/media/imported', imported)
  await expect(ctx.mediaAttachments.saveMedia({ data: Buffer.alloc(33), mediaType: 'text/plain' }))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_TOO_LARGE' })
  await expect(ctx.mediaAttachments.saveMedia({ data: Buffer.from('RIFF0000WAVEaudio'), mediaType: 'audio/wav' }))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_DURATION_LIMIT' })
  await expect(ctx.mediaAttachments.saveMedia({ data: Buffer.from('0000ftypmp42video'), mediaType: 'video/mp4' }))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_DURATION_LIMIT' })
  expect(await readdir(join(home, 'media'))).toEqual([])
  expect(await readdir(join(home, 'tmp', 'media-imports'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all('SELECT id FROM media_refs'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual([])
  expect(imported).not.toHaveBeenCalled()
})

it.each(['text/plain', 'text/markdown'] as const)('validates %s before import and accepts empty documents', async mediaType => {
  const { ctx } = await fixture()
  const imported = vi.fn()
  ctx.on('hua/media/imported', imported)
  for (const data of [
    Buffer.from([0xff, 0xfe]), Buffer.from([0x41, 0]), Buffer.from([0xe4, 0xb8]),
    Buffer.from('0000ftypmp42'), Buffer.from('RIFF0000WAVE'), Buffer.from('GIF89a'), Buffer.from('%PDF-1.4'),
  ]) {
    await expect(ctx.mediaAttachments.saveMedia({ data, mediaType })).rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })
  }
  expect(ctx.huaDb.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
  expect(ctx.huaDb.read(db => db.all('SELECT id FROM media_refs'))).toEqual([])
  expect(imported).not.toHaveBeenCalled()
  const empty = await ctx.mediaAttachments.saveMedia({ data: Buffer.alloc(0), mediaType })
  expect(await ctx.mediaAttachments.toModelInput(empty, ['text'])).toEqual([
    { type: 'text', text: `Document ${empty.name} (media ${empty.mediaId})\n` },
  ])
})

it.each(['profile', 'plugin'])('upgrades v1 image owners once and preserves other owners via %s', async mode => {
  const { ctx, input, home, start } = await fixture({}, 'v1')
  const file = join(home, 'legacy.png')
  await writeFile(file, input.data)
  const { id, sha256 } = await ctx.mediaStore.importFile(file, { purpose: 'chat_attachment' })
  const attachmentId = AttachmentId(`sha256:${sha256}`)
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('task', 'local'))
  ctx.huaDb.transaction(db => {
    ctx.mediaStore.ref(id, { kind: 'chat_attachment', id: attachmentId, role: 'image' }, db)
    ctx.mediaStore.ref(id, { kind: 'task', id: 'pending', role: 'input' }, db)
    db.run('INSERT INTO attachment_images VALUES(?,?,1,1)', [id, attachmentId])
  })
  await ctx.fiber.dispose()

  if (mode === 'profile') {
    const report = upgradeHuaDatabase('0.5.0-beta.1')
    expect(report.applied).toContainEqual({ module: 'attachment_images', version: 2 })
    expect(report.backupFile).toBe(join(home, 'backups', 'pre-update-unknown-0.5.0-beta.1.db'))
    expect(upgradeHuaDatabase('0.5.0-beta.1')).toEqual({ applied: [] })
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const cold = await start()
    expect(cold.huaDb.read(db => db.all('SELECT owner_kind FROM media_runtime_refs'))).toEqual([{ owner_kind: 'task' }])
    expect(cold.huaDb.read(db => db.all('SELECT media_id, owner_id, rev FROM media_refs WHERE deleted_at IS NULL')))
      .toEqual([{ media_id: id, owner_id: attachmentId, rev: 1 }])
    expect(cold.huaDb.read(db => db.all("SELECT * FROM cloud_outbox WHERE entity_type='media_ref'"))).toHaveLength(1)
    const stored = await cold.attachments.readImage({ attachmentId, mediaType: input.mediaType,
      bytes: input.data.length, width: 24, height: 16 })
    expect(Buffer.from(stored.data)).toEqual(input.data)
    await cold.fiber.dispose()
  }
})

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
  expect(ctx.mediaStore.projectAccess(newProjectId(), shared.id)).toBe(false)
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

it('keeps the attachment out of GC when another owner releases the same original', async () => {
  const { ctx, input, home } = await fixture()
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('task', 'local'))
  const owner = { kind: 'task', id: 'temporary', role: 'input' }
  const file = join(home, 'shared.png')
  await writeFile(file, input.data)
  const shared = await ctx.mediaStore.importFile(file, { purpose: 'upload', owner })
  await writeFile(file, await sharp(input.data).resize(4, 4).png().toBuffer())
  const control = await ctx.mediaStore.importFile(file, { purpose: 'upload', owner })

  const ref = await ctx.attachments.saveImage(input)
  ctx.mediaStore.unref(shared.id, owner)
  ctx.mediaStore.unref(control.id, owner)
  const cutoff = Date.now()
  expect(ctx.huaDb.read(db => db.all('SELECT media_id FROM media_local_state WHERE unreferenced_since<=?', [cutoff])))
    .toEqual([{ media_id: control.id }])
  expect(ctx.huaDb.read(db => db.get('SELECT unreferenced_since FROM media_local_state WHERE media_id=?', [shared.id])))
    .toEqual({ unreferenced_since: null })
  expect(Buffer.from((await ctx.attachments.readImage(ref)).data)).toEqual(input.data)
})

it('reads one normalized image from a cold SQLite fork and its disposed parent without importing or deriving it again', async () => {
  const { ctx, input, home, start } = await fixture({ normalizedImageMaxDimension: 12 })
  await mountSessions(ctx, home)
  const id = SessionId('cold-image')
  const childId = SessionId('fork-image')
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
    const child = await data.fork(childId, { at: SessionSeq(0) })
    await child.close()
    ctx.emit('session/disposed', session)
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
  for (const sessionId of [childId, id]) {
    const restored = await cold.sessionData.open(sessionId, { mode: 'write' })
    try {
      const session = Session.fromData(restored, { mode: 'restore' })
      const block = session.deriveMessages()[0]?.content[0]
      if (block?.type !== 'image') throw new Error('Expected a restored image block')
      expect(block.attachment).toEqual(ref)
      expect(block.attachment).not.toBe(ref)
      expect(await cold.attachments.readImage(block.attachment)).toEqual(original)
    } finally {
      await restored.close()
    }
  }
  expect(cold.huaDb.read(db => db.all('SELECT owner_id, rev, deleted_at FROM media_refs')))
    .toEqual([{ owner_id: ref.attachmentId, rev: 1, deleted_at: null }])
  expect(imported).not.toHaveBeenCalled()
  expect(derived).not.toHaveBeenCalled()
})

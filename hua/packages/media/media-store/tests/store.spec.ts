import { createFakeRestartGuard } from '@hua/restart-guard'
import { Socket } from 'node:net'
import { IncomingMessage, type RequestOptions } from 'node:http'
import { createHash } from 'node:crypto'
import { appendFile, readFile, writeFile, readdir, rename, symlink, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ReadableStream } from 'node:stream/web'
import { HarnessError } from '@deepseek-ai/dsh-error'
import sharp from 'sharp'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../src/index.ts'
import { Store } from '../src/store.ts'
import { Derivatives } from '../src/derive.ts'
import { OriginalChecks } from '../src/checks.ts'
import { prepare, recover as scanMedia } from '../src/recovery.ts'

async function recover(database: Store['database'], home: string, retention: number,
  changed: ConstructorParameters<typeof OriginalChecks>[2], orphaned?: (sha256: string) => void) {
  await prepare(home)
  await scanMedia(database, home, Date.now() - retention, new OriginalChecks(database, home, changed),
    Config({}).gcBatchSize, new AbortController().signal, orphaned)
}

const http = vi.hoisted(() => vi.fn())
vi.mock('node:http', async importOriginal => ({ ...await importOriginal<typeof import('node:http')>(), request: http }))

const upload = { purpose: 'upload' } as const
const owner = { kind: 'canvas', id: 'one', role: 'source' }
const local = { ...owner, kind: 'task' }
const stream = (data: Buffer) => new ReadableStream<Buffer>({
  start(controller) {
    controller.enqueue(data.subarray(0, 10))
    controller.enqueue(data.subarray(10))
    controller.close()
  },
})

async function fixture() {
  const env = await createTestEnvironment()
  const { home, database } = env
  onTestFinished(() => env.cleanup())
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  const imported = vi.fn()
  const restored = vi.fn()
  const store = new Store(database, home, Config({}), undefined, imported, restored)
  store.registerOwnerKind('canvas', 'backup')
  store.registerOwnerKind('task', 'local')
  const bytes = await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toBuffer()
  const file = join(home, 'wrong.jpg')
  await writeFile(file, bytes)
  return { home, database, store, file, bytes, imported, restored }
}

it('publishes one immutable original across concurrent sources, reads inclusive ranges and moves only after commit', async () => {
  const { home, database, store, file, bytes, imported } = await fixture()
  const [a,b] = await Promise.all([store.importFile(file, { ...upload, owner }), store.importStream(stream(bytes), { ...upload, owner })])
  expect(a).toEqual(b)
  const hash = createHash('sha256').update(bytes).digest('hex')
  expect(a).toMatchObject({ sha256: hash, width: 23, height: 17, mime: 'image/png', bytes: bytes.length })
  expect(store.pathFor(a.id)).toBe(join(home,'media',hash.slice(0,2),hash.slice(2,4),hash + '.png'))
  expect(await readFile(file)).toEqual(bytes)
  expect(await store.importFile(file, { purpose: 'generation_output', move: true })).toEqual(a)
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(database.read(db => db.all('SELECT * FROM media_objects'))).toHaveLength(1)
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toHaveLength(2)
  const opened = await store.open(a.id, { start: 1, end: 7 })
  const chunks: Uint8Array[] = []
  for await (const chunk of opened.stream) chunks.push(chunk)
  expect(Buffer.concat(chunks)).toEqual(bytes.subarray(1,8))
  expect(imported).toHaveBeenCalledTimes(3)
  expect(await readdir(join(home,'tmp','media-imports'))).toEqual([])
})

it('joins the owner transaction and leaves runtime references out of backup', async () => {
  const { store, database, file } = await fixture()
  const { id } = await store.importFile(file, upload)
  expect(() => database.transaction(db => {
    store.ref(id,owner,db)
    throw new Error('rollback')
  })).toThrow()
  expect(database.read(db => db.all('SELECT * FROM media_refs'))).toHaveLength(0)
  store.ref(id,owner)
  store.ref(id,local)
  store.unref(id,owner)
  store.unref(id,owner)
  expect(database.read(db => db.get('SELECT unreferenced_since FROM media_local_state'))?.unreferenced_since).toBeNull()
  store.unref(id,local)
  expect(database.read(db => db.get('SELECT unreferenced_since FROM media_local_state'))?.unreferenced_since).toBeTypeOf('number')
  store.ref(id,owner)
  expect(database.read(db => db.get('SELECT rev FROM media_refs'))?.rev).toBe(3)
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toHaveLength(4)
})

it('retains the input and rolls back on reference failure, recovers a missing original by reimport', async () => {
  const { store, home, database, file, bytes } = await fixture()
  await expect(store.importFile(file, { ...upload, move: true, owner: { ...owner, kind: 'unknown' } })).rejects.toMatchObject({ code: 'HUA_MEDIA_REFERENCE_CONFLICT' })
  expect(await readFile(file)).toEqual(bytes)
  expect(database.read(db => db.all('SELECT * FROM media_objects'))).toHaveLength(0)
  const { id } = await store.importFile(file,upload)
  await unlink(store.pathFor(id))
  const changed = vi.fn()
  await recover(database,home,86400000,changed)
  expect(changed).toHaveBeenCalledWith(id,'missing')
  expect(() => store.get(id)).toThrow('HUA_MEDIA_FILE_MISSING')
  expect((await store.importFile(file,upload)).id).toBe(id)
})

it('cleans up a stalled stream, rejected MIME and over-limit data without publishing', async () => {
  const { database, home, bytes, store, imported } = await fixture()
  const cancel = vi.fn()
  const abort = new AbortController()
  const stalled = store.importStream(new ReadableStream({ cancel }), { ...upload, signal: abort.signal })
  abort.abort()
  await expect(stalled).rejects.toMatchObject({ code: 'HUA_MEDIA_IMPORT_FAILED' })
  expect(cancel).toHaveBeenCalledOnce()
  const small = new Store(database,home,Config({ maxImportBytes: 10 }))
  await expect(small.importStream(stream(bytes),upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_TOO_LARGE' })
  await expect(store.importStream(stream(bytes),{ ...upload, mimeHint: 'image/jpeg' })).rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })
  await expect(store.importStream(stream(Buffer.from('invalid')), upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })
  expect(imported).not.toHaveBeenCalled()
  expect(await readdir(join(home,'tmp','media-imports'))).toEqual([])
})

it('requires the bundled probe for video and validates its metadata', async () => {
  const { database, home, store } = await fixture()
  const bytes = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32','hex')
  await expect(store.importStream(stream(bytes), upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_UNAVAILABLE' })
  const probe = vi.fn(async () => ({
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '1.125' },
    streams: [
      { codec_type: 'video', width: 16, height: 16, disposition: { attached_pic: 1 } },
      { codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '30000/1001', r_frame_rate: '30/1' },
      { codec_type: 'audio' },
    ],
  }))
  const video = new Store(database,home,Config({}),{ probe })
  const object = await video.importStream(stream(bytes), upload)
  const metadata = { mime: 'video/mp4', width: 1280, height: 720, durationMs: 1125, fps: 30000 / 1001, hasAudio: true }
  expect(object).toMatchObject(metadata)
  expect(store.get(object.id)).toMatchObject(metadata)
  const derivatives = new Derivatives(video, vi.fn())
  expect(await derivatives.probe(object.id)).toEqual(metadata)
  expect(probe).toHaveBeenCalledOnce()
})

it('skips ffprobe for images and maps missing packaged resources to media unavailability', async () => {
  const { store, file } = await fixture()
  const probe = vi.fn(async () => { throw new HarnessError('unavailable', 'HUA_FFMPEG_UNAVAILABLE') })
  store.ffmpeg = { probe }
  expect(await store.importFile(file, upload)).toMatchObject({ mime: 'image/png', fps: null })
  expect(probe).not.toHaveBeenCalled()
  await expect(store.importStream(stream(Buffer.from('0000ftypmp42')), upload)).rejects.toMatchObject({
    code: 'HUA_MEDIA_UNAVAILABLE',
  })
  expect(probe).toHaveBeenCalledOnce()
})

it('keeps unknown frame rates nullable and fills them on reimport using the nominal rate', async () => {
  const { store } = await fixture()
  const bytes = Buffer.from('0000ftypmp42')
  const video = { codec_type: 'video', width: 120, height: 80, avg_frame_rate: '0/0', r_frame_rate: '25/0' }
  store.ffmpeg = { async probe() { return { format: { format_name: 'mp4', duration: '2' }, streams: [video] } } }
  const first = await store.importStream(stream(bytes), upload)
  expect(first).toMatchObject({ fps: null, hasAudio: false })
  video.r_frame_rate = '25/1'
  expect(await store.importStream(stream(bytes), upload)).toMatchObject({ id: first.id, fps: 25 })
})

it('upgrades a v1 media library once and retains its original rows', async () => {
  const env = await createTestEnvironment()
  onTestFinished(() => env.cleanup())
  const { database } = env
  const release = database.registerMigrations('media', MEDIA_MIGRATIONS.slice(0, 1))
  database.transaction(db => db.run(`INSERT INTO media_objects
    (id,sha256,mime,bytes,purpose,source_kind,status,created_at,updated_at,rev,origin_device_id)
    VALUES ('old',?,'video/mp4',3,'upload','file','ready',1,1,1,'device')`, ['a'.repeat(64)]))
  release()
  database.registerMigrations('media', MEDIA_MIGRATIONS)()
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  expect(database.read(db => db.get('SELECT id,fps FROM media_objects'))).toEqual({ id: 'old', fps: null })
})

it('blocks unsupported and local URL targets without contacting a server', async () => {
  const { store } = await fixture()
  for (const input of ['file:///image.png','http://127.0.0.1','http://[::1]','http://[::ffff:127.0.0.1]','http://10.0.0.1']) {
    await expect(store.importUrl(input,upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_REMOTE_URL_BLOCKED' })
  }
})

it('limits local cloud imports to the approved origin without headers or redirects', async () => {
  const { store, bytes } = await fixture()
  const cloudLoopbackOrigin = 'http://127.0.0.1:9000'
  const options = { purpose: 'generation_output', cloudLoopbackOrigin, maxRedirects: 0 } as const
  const url = cloudLoopbackOrigin + '/media'
  const blocked = { code: 'HUA_MEDIA_REMOTE_URL_BLOCKED' }
  await expect(store.importUrl('http://127.0.0.1:9001/media', options)).rejects.toMatchObject(blocked)
  await expect(store.importUrl(url, { ...options, headers: {} })).rejects.toMatchObject(blocked)
  await expect(store.importUrl(url, { ...options, maxRedirects: 1 })).rejects.toMatchObject(blocked)
  await expect(store.importUrl(url, { ...options, ...upload })).rejects.toMatchObject(blocked)
  reply(200, { 'content-type': 'image/png' }, bytes)
  await expect(store.importUrl(url, options)).resolves.toMatchObject({ mime: 'image/png' })
})

it('never overwrites a conflicting original with the same byte length', async () => {
  const { store, home, database, file, bytes } = await fixture()
  const { id } = await store.importFile(file, upload)
  const path = store.pathFor(id)
  const bad = Buffer.alloc(bytes.length)
  await writeFile(path,bad)
  const changed = vi.fn()
  await recover(database, home, 86400000, changed)
  expect(changed).toHaveBeenCalledWith(id,'corrupt')
  expect(() => store.get(id)).toThrow('HUA_MEDIA_UNAVAILABLE')
  await expect(store.importFile(file,upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_UNAVAILABLE' })
  expect(await readFile(path)).toEqual(bad)
})

it('restores a trashed object but never reuses a purged identity', async () => {
  const { store, database, file, restored } = await fixture()
  const { id } = await store.importFile(file, upload)
  const status = (value: string) => database.transaction(db => db.run('UPDATE media_objects SET status=? WHERE id=?',[value,id]))
  database.transaction(db => {
    db.run("UPDATE media_objects SET status='trashed' WHERE id=?", [id])
    db.writeSyncable('media_objects', { id, deleted: true })
  })
  const deletedAt = database.read(db => db.get('SELECT deleted_at FROM media_objects WHERE id=?', [id]))?.deleted_at
  expect(deletedAt).toBeTypeOf('number')
  database.transaction(db => {
    expect(() => store.restore(id, { ...owner, kind: 'invalid' }, db)).toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  })
  expect(() => database.transaction(db => {
    store.restore(id, owner, db)
    throw new Error('rollback')
  })).toThrow('rollback')
  expect(database.read(db => db.get('SELECT status,deleted_at FROM media_objects'))).toMatchObject({
    status: 'trashed', deleted_at: deletedAt,
  })
  database.transaction(db => {
    expect(store.restore(id, owner, db)).toMatchObject({ id, status: 'ready' })
    expect(restored).not.toHaveBeenCalled()
  })
  await Promise.resolve()
  expect(restored).toHaveBeenCalledExactlyOnceWith(id)
  expect(database.read(db => db.get('SELECT deleted_at FROM media_objects'))?.deleted_at).toBeNull()
  store.unref(id,owner)
  status('purging')
  await expect(store.importFile(file,upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_REFERENCE_CONFLICT' })
  status('purged')
  expect((await store.importFile(file,upload)).id).not.toBe(id)
})

it('imports a redirected image without forwarding private headers or persisting the URL', async () => {
  const { store, database, bytes } = await fixture()
  const requests: RequestOptions[] = []
  http.mockImplementation((_url: URL, options: RequestOptions, respond: (input: IncomingMessage) => void) => {
    requests.push(options)
    const response = new IncomingMessage(new Socket())
    if (requests.length === 1) {
      response.statusCode = 302
      response.headers.location = 'http://cdn.example.test/media'
    } else {
      response.statusCode = 200
      response.headers['content-type'] = 'image/png'
      response.push(bytes)
      response.push(null)
    }
    return { on: vi.fn(), end: () => { respond(response) } }
  })
  const object = await store.importUrl('http://provider.example.test/result', { ...upload, headers: { 'X-Private': 'fixture' } })
  expect(object.sourceKind).toBe('url')
  expect(requests.map(req => req.headers)).toEqual([{ 'X-Private': 'fixture' },{}])
  expect(database.read(db => db.get('SELECT source_ref FROM media_objects'))?.source_ref).toBeNull()
})

it('mounts the Host store without a video service and emits only committed metadata', async () => {
  const env = await createTestEnvironment()
  const { Context } = await import('@deepseek-ai/cordis')
  const media = await import('../src/index.ts')
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', env.home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  ctx.provide('huaDb', env.database)
  const listener = vi.fn()
  ctx.on('hua/media/imported', listener)
  const derived = vi.fn()
  ctx.on('hua/media/derived', derived)
  ctx.provide('restartGuard', createFakeRestartGuard())
  await ctx.plugin(media, Config({}))
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer()
  const pending = ctx.mediaStore.importStream(stream(bytes), upload)
  const invalid = ctx.mediaStore.importStream(stream(Buffer.from('invalid')), upload)
  expect(ctx.restartGuard.inspect()).toEqual([{ kind: 'transfer', count: 2 }])
  await expect(invalid).rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })
  const object = await pending
  expect(ctx.restartGuard.inspect()).toEqual([])
  await vi.waitFor(() => {
    expect(derived).toHaveBeenCalledWith(expect.objectContaining({ mediaId: object.id, kind: 'thumb', status: 'ready' }))
  })
  expect(listener).toHaveBeenCalledWith({ id: object.id, bytes: bytes.length, sha256: object.sha256, mime: 'image/jpeg', purpose: 'upload' })
})

it('bounds remote bodies with and without a declared size and cancels a stalled response', async () => {
  const { home, database, bytes } = await fixture()
  const store = new Store(database, home, Config({ remoteFetchMaxBytes: 20, remoteFetchTimeoutMs: 500 }))
  for (const mode of ['declared', 'chunked', 'stalled']) {
    http.mockImplementationOnce((_url: URL, _options: RequestOptions, respond: (input: IncomingMessage) => void) => {
      const response = new IncomingMessage(new Socket())
      response.statusCode = 200
      if (mode === 'declared') response.headers['content-length'] = String(bytes.length)
      if (mode !== 'stalled') {
        response.push(bytes)
        response.push(null)
      }
      return { on: vi.fn(), end: () => { respond(response) } }
    })
    await expect(store.importUrl('http://cdn.example.test/media', upload)).rejects.toMatchObject({
      code: mode === 'stalled' ? 'HUA_MEDIA_REMOTE_FETCH_FAILED' : 'HUA_MEDIA_TOO_LARGE',
    })
  }
  expect(await readdir(join(home, 'tmp', 'media-imports'))).toEqual([])
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
})

it('refuses a digest directory redirected outside the original library', async () => {
  const { store, file, home } = await fixture()
  const { id } = await store.importFile(file, upload)
  const shard = dirname(store.pathFor(id))
  const other = join(home, 'outside')
  await rename(shard, other)
  await symlink(other, shard, 'junction')
  await expect(store.open(id)).rejects.toMatchObject({ code: 'HUA_MEDIA_UNAVAILABLE' })
})

it('shares one bounded WebP, verifies cache bytes and repairs interrupted or missing output on restart', async () => {
  const { store, database, home } = await fixture()
  const png = await sharp({ create: { width: 640, height: 320, channels: 3, background: 'blue' } }).png().toBuffer()
  const source = await store.importStream(stream(png), upload)
  const event = vi.fn()
  const service = new Derivatives(store, event)
  const request = { kind: 'thumb' } as const
  const abort = new AbortController()
  const first = service.derive(source.id, request, abort.signal)
  const others = Promise.all([service.derive(source.id, request), service.derive(source.id, request)])
  abort.abort()
  await expect(first).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
  const [a,b] = await others
  expect(a).toEqual(b)
  expect(event).toHaveBeenCalledOnce()
  expect(await sharp(a.bytes).metadata()).toMatchObject({ format: 'webp', width: 512, height: 256 })
  expect(service.get(a.id)).toMatchObject({ status: 'ready', outputSha256: a.sha256, mediaId: source.id })
  expect(store.urlFor(source.id, 'thumb')).toBe('/hua/media/' + source.id + '?v=thumb&rev=1')
  const folder = join(home, 'media-derived', source.sha256)
  const files = await readdir(folder)
  expect(files).toEqual([expect.stringMatching(/^thumb-[a-f0-9]{64}\.webp$/)])
  const path = join(folder, files[0]!)
  const restart = new Derivatives(store, event)
  await restart.recover()
  expect(await restart.derive(source.id, request)).toEqual(a)
  expect(event).toHaveBeenCalledOnce()
  await writeFile(path, Buffer.alloc(a.bytes.length))
  await restart.recover()
  expect(await readFile(path)).toEqual(a.bytes)
  await unlink(path)
  await restart.recover()
  expect(await readFile(path)).toEqual(a.bytes)
  database.transaction(tx => tx.run("UPDATE media_derivations SET status='running'"))
  await restart.recover()
  expect(event).toHaveBeenCalledTimes(4)
  expect(database.read(tx => tx.all('SELECT * FROM media_derivations'))).toHaveLength(1)
  expect(database.read(tx => tx.all('SELECT * FROM cloud_outbox'))).toHaveLength(1)
})

/** FFmpeg stand-in whose decoded frame is `frame`, or which stays busy until cancelled when `frame` is undefined. */
function frameSource(frame?: Buffer) {
  const source = {
    frame,
    started: Promise.withResolvers<undefined>(),
    async probe() {
      return { format: { duration: '1', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 23, height: 17 }] }
    },
    run: vi.fn(async (args: readonly string[], options?: { signal?: AbortSignal }) => {
      const { frame } = source
      const path = args.at(-1)
      if (path === undefined || !options?.signal) throw new Error('Missing output or signal')
      if (frame === undefined) {
        const { signal } = options
        return new Promise<string>((_, reject) => {
          signal.addEventListener('abort', () => { reject(new Error('frame extraction aborted')) }, { once: true })
          source.started.resolve(undefined)
        })
      }
      if (path === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
      await writeFile(path, frame)
      return ''
    }),
  }
  return source
}

it('scales a video thumbnail from the shared poster, aborts with its last subscriber and retries a failed frame', async () => {
  const { store, bytes, database, home } = await fixture()
  const ffmpeg = frameSource()
  store.ffmpeg = ffmpeg
  const source = await store.importStream(stream(Buffer.from('0000ftypmp42')), upload)
  const event = vi.fn()
  const service = new Derivatives(store, event)
  const abort = new AbortController()
  const request = { kind: 'thumb' } as const
  const rows = () => database.read(tx => tx.all('SELECT kind,status,error_code FROM media_derivations ORDER BY kind'))
  const task = service.derive(source.id, request, abort.signal)
  await ffmpeg.started.promise
  abort.abort()
  await expect(task).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
  ffmpeg.frame = Buffer.from('broken')
  await expect(service.derive(source.id, request)).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
  expect(event).toHaveBeenCalledTimes(2)
  expect(rows()).toEqual([{ kind: 'poster', status: 'failed', error_code: 'HUA_MEDIA_DERIVE_FAILED' }])
  expect(await readdir(join(home, 'media-derived', source.sha256))).toEqual([])
  ffmpeg.frame = bytes
  ffmpeg.run.mockClear()
  const [thumb, poster] = await Promise.all([service.derive(source.id, request), service.derive(source.id, { kind: 'poster' })])
  expect(await sharp(thumb.bytes).metadata()).toMatchObject({ format: 'webp', width: 23, height: 17 })
  expect(poster.bytes).toEqual(bytes)
  // One search and one decode serve both requests.
  expect(ffmpeg.run).toHaveBeenCalledTimes(2)
  expect(rows()).toEqual(['poster', 'thumb'].map(kind => ({ kind, status: 'ready', error_code: null })))
})

it('releases a busy poster slot before retrying once for the player and thumbnail together', async () => {
  const { home, database, bytes } = await fixture()
  const ffmpeg = frameSource()
  const store = new Store(database, home, Config({ deriveConcurrency: 2, deriveTimeoutMs: 500 }), ffmpeg)
  const service = new Derivatives(store, vi.fn())
  onTestFinished(() => service.dispose())
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(suffix =>
    store.importStream(stream(Buffer.from('0000ftypmp42' + suffix)), upload)))
  if (!a || !b || !c) throw new Error('Missing video')
  const poster = { kind: 'poster' } as const
  const results = Promise.all([service.derive(a.id, poster), service.derive(b.id, poster),
    service.derive(b.id, { kind: 'thumb' }), service.derive(c.id, poster)])
  await vi.waitFor(() => { expect(ffmpeg.run).toHaveBeenCalledTimes(2) })
  ffmpeg.frame = bytes
  await expect(results).resolves.toMatchObject([{ kind: 'poster' }, { kind: 'poster' }, { kind: 'thumb' }, { kind: 'poster' }])
  expect(ffmpeg.run).toHaveBeenCalledTimes(8)
  expect(ffmpeg.run.mock.calls[2]?.[0]).toContain(store.pathFor(c.id))
})

it('limits active frame extraction and advances the queue after a deadline', async () => {
  const { home, database, bytes } = await fixture()
  const ffmpeg = frameSource()
  const store = new Store(database, home, Config({ deriveConcurrency: 1, deriveTimeoutMs: 1000 }), ffmpeg)
  const a = await store.importStream(stream(Buffer.from('0000ftypmp42A')), upload)
  const b = await store.importStream(stream(Buffer.from('0000ftypmp42B')), upload)
  const service = new Derivatives(store, vi.fn())
  const first = service.derive(a.id, { kind: 'frames', timesMs: [0] })
  const second = service.derive(b.id, { kind: 'thumb' })
  await ffmpeg.started.promise
  expect(ffmpeg.run).toHaveBeenCalledOnce()
  ffmpeg.frame = bytes
  await expect(first).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
  await expect(second).resolves.toMatchObject({ mediaId: b.id })
  await service.dispose()
})

const remoteUrl = 'http://provider.example.test/result?signature=private-value'
const interrupted = { code: 'HUA_MEDIA_REMOTE_FETCH_FAILED' }
const etag = '"version-1"'
const modified = 'Wed, 21 Oct 2015 07:28:00 GMT'

function reply(status: number, headers: Record<string, string>, body?: Buffer, stalled = false) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = status
  Object.assign(response.headers, headers)
  if (body) response.push(body)
  if (!stalled) response.push(null)
  const sent = vi.fn<(headers: RequestOptions['headers']) => void>()
  http.mockImplementationOnce((_url: URL, options: RequestOptions, respond: (input: IncomingMessage) => void) => {
    sent(options.headers)
    return { on: vi.fn(), end: () => { respond(response) } }
  })
  return { sent, response }
}

it.each([
  ['text/plain; charset=utf-8', 'Access denied'],
  ['text/markdown', '# Access denied'],
  ['application/pdf', '%PDF-1.4'],
])('rejects %s as a generation output before publishing', async (contentType, body) => {
  const { home, store, database, imported } = await fixture()
  const { sent } = reply(200, { 'content-type': contentType }, Buffer.from(body))
  await expect(store.importUrl(remoteUrl, { purpose: 'generation_output', owner })).rejects.toMatchObject({
    code: 'HUA_MEDIA_UNSUPPORTED_TYPE',
  })
  expect(sent).toHaveBeenCalledOnce()
  await expect(readdir(join(home, 'media'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readdir(join(home, 'tmp', 'media-imports'))).toEqual([])
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
  expect(database.read(db => db.all('SELECT id FROM media_refs'))).toEqual([])
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual([])
  expect(imported).not.toHaveBeenCalled()
})

it.each(['sha256', 'bytes', 'mime'] as const)('publishes nothing when the downloaded %s differs from the promise', async field => {
  const { home, store, database, bytes, imported } = await fixture()
  const promised = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, mime: 'image/png' }
  const wrong = { sha256: '0'.repeat(64), bytes: bytes.length + 1, mime: 'image/webp' }
  reply(200, {}, bytes)
  await expect(store.importUrl(remoteUrl, { ...upload, expected: { ...promised, [field]: wrong[field] } })).rejects.toMatchObject(interrupted)
  await expect(readdir(join(home, 'media'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
  expect(imported).not.toHaveBeenCalled()
  reply(200, {}, bytes)
  await expect(store.importUrl(remoteUrl, { ...upload, expected: promised })).resolves.toMatchObject(promised)
})

it('commits the caller record with the media object or neither of them', async () => {
  const { store, database, bytes, imported } = await fixture()
  const count = () => database.read(db => db.get('SELECT count(*) AS total FROM media_objects'))?.total
  reply(200, {}, bytes)
  await expect(store.importUrl(remoteUrl, { ...upload, onCommit: () => { throw new Error('caller state changed') } }))
    .rejects.toMatchObject(interrupted)
  expect(count()).toBe(0)
  expect(imported).not.toHaveBeenCalled()
  reply(200, {}, bytes)
  const seen: unknown[] = []
  const object = await store.importUrl(remoteUrl, { ...upload, onCommit: (media, db) => {
    seen.push(media, db.get('SELECT id FROM media_objects WHERE id=?', [media.id])?.id)
  } })
  expect(seen).toEqual([object, object.id])
})

it('reports a rejected signed link and refuses redirects when the caller allows none', async () => {
  const { store } = await fixture()
  for (const status of [401, 403, 404, 410]) {
    reply(status, {})
    await expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject({ ...interrupted, reason: 'LINK_REJECTED' })
  }
  reply(503, {})
  await expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject({ ...interrupted, reason: undefined })
  const { sent } = reply(302, { location: 'http://provider.example.test/other' })
  await expect(store.importUrl(remoteUrl, { ...upload, maxRedirects: 0 })).rejects.toMatchObject({ code: 'HUA_MEDIA_REMOTE_URL_BLOCKED' })
  expect(sent).toHaveBeenCalledOnce()
})

function suffix(bytes: Buffer, offset: number) {
  return { 'content-range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}`,
    'content-length': String(bytes.length - offset) }
}

async function partialImport() {
  const env = await fixture()
  reply(200, { etag, 'content-length': String(env.bytes.length) }, env.bytes.subarray(0, 23))
  await expect(env.store.importUrl(remoteUrl, upload)).rejects.toMatchObject(interrupted)
  return { ...env, folder: join(env.home, 'tmp', 'media-imports') }
}

async function savedOffset(folder: string, offset: number) {
  return vi.waitFor(async () => {
    const files = (await readdir(folder)).filter(file => file.endsWith('.json'))
    expect(files).toHaveLength(1)
    const [name] = files
    if (!name) throw new Error('Waiting for the durable offset')
    const record = await readFile(join(folder, name), 'utf8')
    expect(JSON.parse(record)).toMatchObject({ offset })
    return { record, part: join(folder, name.slice(0, -5) + '.part') }
  })
}

it('keeps GC idle time suspended through a URL download and reports a restored original once', async () => {
  const { store, home, database, file, bytes, restored } = await fixture()
  const { id } = await store.importFile(file, upload)
  database.transaction(db => {
    db.run("UPDATE media_objects SET status='trashed' WHERE id=?", [id])
    db.writeSyncable('media_objects', { id, deleted: true })
  })
  const { response } = reply(200, { etag, 'content-length': String(bytes.length) }, bytes.subarray(0, 23), true)
  const download = store.importUrl(remoteUrl, upload)
  await savedOffset(join(home, 'tmp', 'media-imports'), 23)
  let now = Date.now() + store.config.gcIdleMs
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  expect(store.idle()).toBe(false)
  expect(restored).not.toHaveBeenCalled()
  response.push(bytes.subarray(23))
  response.push(null)
  await expect(download).resolves.toMatchObject({ id, status: 'ready' })
  expect(restored).toHaveBeenCalledExactlyOnceWith(id)
  expect(store.idle()).toBe(false)
  now += store.config.gcIdleMs
  expect(store.idle()).toBe(true)
  await expect(store.importUrl('http://127.0.0.1', upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_REMOTE_URL_BLOCKED' })
  expect(store.idle()).toBe(false)
  now += store.config.gcIdleMs
  expect(store.idle()).toBe(true)
  expect(restored).toHaveBeenCalledOnce()
})

it.each([etag, modified])('resumes a disconnected stream after restart with If-Range %s and verifies the whole file', async validator => {
  const { home, store, database, bytes, imported } = await fixture()
  const folder = join(home, 'tmp', 'media-imports')
  const headers = { Authorization: 'private-header', Range: 'bytes=1-', 'IF-RANGE': 'untrusted' }
  const options = { ...upload, headers }
  const checks = validator === etag ? { etag } : { 'last-modified': modified }
  const redirect = { location: 'http://cdn.example.test/media' }
  const first = reply(302, redirect)
  const start = reply(200, { ...checks, 'content-type': 'image/png' }, bytes.subarray(0, 37), true)
  const request = expect(store.importUrl(remoteUrl, options)).rejects.toMatchObject(interrupted)
  const { record } = await savedOffset(folder, 37)
  start.response.destroy(new Error('socket closed'))
  await request
  expect(first.sent).toHaveBeenCalledWith({ Authorization: headers.Authorization })
  expect(start.sent).toHaveBeenCalledWith({})
  expect(record).not.toMatch(/private-value|private-header|example\.test/)
  expect(JSON.parse(record)).toMatchObject({ validator, offset: 37 })
  expect(imported).not.toHaveBeenCalled()
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])

  await recover(database, home, 86400000, vi.fn())
  const restarted = new Store(database, home, Config({}))
  const retry = reply(302, redirect)
  const resumed = reply(206, { ...checks, ...suffix(bytes, 37) }, bytes.subarray(37))
  const result = await restarted.importUrl(remoteUrl, options)
  expect(retry.sent).toHaveBeenCalledWith({ Authorization: headers.Authorization })
  expect(resumed.sent).toHaveBeenCalledWith({ range: 'bytes=37-', 'if-range': validator })
  expect(result).toMatchObject({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  expect(await readFile(restarted.pathFor(result.id))).toEqual(bytes)
  expect(await readdir(folder)).toEqual([])
})

it.each(['changed ETag', 'wrong offset', 'ignored range', '416'])('restarts a download on %s without splicing representations', async mode => {
  const { store, bytes, folder } = await partialImport()
  const fresh = await sharp(bytes).resize(8, 8).png().toBuffer()
  if (mode === '416') reply(416, {})
  else if (mode !== 'ignored range') {
    reply(206, { etag: mode === 'changed ETag' ? '"version-2"' : etag,
      ...suffix(bytes, mode === 'wrong offset' ? 24 : 23) }, bytes.subarray(23))
  }
  const full = reply(200, { etag: '"version-2"' }, fresh)
  const object = await store.importUrl(remoteUrl, upload)
  expect(full.sent).toHaveBeenCalledWith(mode === 'ignored range' ? { range: 'bytes=23-', 'if-range': etag } : {})
  expect(await readFile(store.pathFor(object.id))).toEqual(fresh)
  expect(await readdir(folder)).toEqual([])
})

it('discards a corrupt checkpoint prefix before making a new request', async () => {
  const { store, bytes, folder } = await partialImport()
  const part = (await readdir(folder)).find(file => file.endsWith('.part'))
  if (!part) throw new Error('Missing transfer file')
  await writeFile(join(folder, part), Buffer.alloc(23))
  const full = reply(200, { etag }, bytes)
  const object = await store.importUrl(remoteUrl, upload)
  expect(full.sent).toHaveBeenCalledWith({})
  expect(await readFile(store.pathFor(object.id))).toEqual(bytes)
  expect(await readdir(folder)).toEqual([])
})

it('rejects a private redirect on resume, truncated suffixes and bytes beyond the advertised range', async () => {
  const { store, bytes, database } = await partialImport()
  reply(302, { location: 'http://127.0.0.1/media' })
  await expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_REMOTE_URL_BLOCKED' })
  const resume = reply(206, { etag, ...suffix(bytes, 23) }, bytes.subarray(23, 30), true)
  const request = expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject(interrupted)
  const folder = join(store.home, 'tmp', 'media-imports')
  await savedOffset(folder, 30)
  resume.response.destroy()
  await request
  const next = reply(206, { etag, ...suffix(bytes, 30) }, bytes.subarray(29))
  await expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject(interrupted)
  expect(next.sent).toHaveBeenCalledWith({ range: 'bytes=30-', 'if-range': etag })
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
})

it('applies the byte limit to the entire object when the initial stream had no length', async () => {
  const { home, database, bytes } = await fixture()
  const store = new Store(database, home, Config({ remoteFetchMaxBytes: bytes.length - 1 }))
  const start = reply(200, { etag }, bytes.subarray(0, 23), true)
  const request = expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject(interrupted)
  const folder = join(home, 'tmp', 'media-imports')
  await savedOffset(folder, 23)
  start.response.destroy()
  await request
  reply(206, { etag, ...suffix(bytes, 23) }, bytes.subarray(23))
  await expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_TOO_LARGE' })
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
})

it('advances the video checkpoint, ignores an unsynced tail and publishes only the full digest', async () => {
  const { store, home } = await fixture()
  const folder = join(home, 'tmp', 'media-imports')
  const bytes = Buffer.alloc(5 * 1024 ** 2, 23)
  bytes.write('0000ftypmp42')
  const offset = 16 + 4 * 1024 ** 2
  const { response } = reply(200, { etag, 'content-type': 'video/mp4' }, bytes.subarray(0, 16), true)
  const request = expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject(interrupted)
  await savedOffset(folder, 16)
  response.push(bytes.subarray(16, offset))
  const { part } = await savedOffset(folder, offset)
  response.destroy()
  await request
  await appendFile(part, 'uncommitted tail')
  const resume = reply(206, { etag, ...suffix(bytes, offset) }, bytes.subarray(offset))
  store.ffmpeg = { async probe() {
    return { format: { format_name: 'mp4', duration: '10' }, streams: [{ codec_type: 'video', width: 1280, height: 720 }] }
  } }
  const video = await store.importUrl(remoteUrl, upload)
  expect(resume.sent).toHaveBeenCalledWith({ range: `bytes=${offset}-`, 'if-range': etag })
  expect(video).toMatchObject({ mime: 'video/mp4', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  expect(await readdir(folder)).toEqual([])
})

it('rejects a staged file changed after the streamed digest was computed', async () => {
  const { store, home, bytes, database } = await fixture()
  const folder = join(home, 'tmp', 'media-imports')
  const { response } = reply(200, { etag }, bytes.subarray(0, 23), true)
  const request = expect(store.importUrl(remoteUrl, upload)).rejects.toMatchObject({ code: 'HUA_MEDIA_UNAVAILABLE' })
  const { part } = await savedOffset(folder, 23)
  await writeFile(part, Buffer.alloc(23))
  response.push(bytes.subarray(23))
  response.push(null)
  await request
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
  expect(await readdir(folder)).toEqual([])
})

it('keeps fresh publications and isolates expired orphans for one more retention window', async () => {
  const { store, database, home, file, bytes } = await fixture()
  const orphaned = vi.fn()
  const temp = join(home, 'tmp', 'media-imports')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const path = join(home, 'media', hash.slice(0, 2), hash.slice(2, 4), hash + '.png')
  await expect(store.importFile(file, { ...upload, owner: { ...owner, kind: 'unknown' } })).rejects.toThrow('HUA_MEDIA_REFERENCE_CONFLICT')
  const scan = () => recover(database, home, 86400000, vi.fn(), orphaned)
  await scan()
  expect(await readFile(path)).toEqual(bytes)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 86400000)
  onTestFinished(() => { clock.mockRestore() })
  await scan()
  expect(orphaned).toHaveBeenCalledExactlyOnceWith(hash)
  expect(await readdir(temp)).toEqual([expect.stringMatching(/^orphan-/)])
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await scan()
  expect(await readdir(temp)).toEqual([])
  expect(database.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
})

it('serves visible thumbnails before recent imports, deduplicating repeated originals', async () => {
  const { store, database, bytes } = await fixture()
  const image = async (background: string) => {
    const data = await sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer()
    return store.importStream(stream(data), upload)
  }
  const [visible, recent, older] = await Promise.all([image('red'), image('green'), image('blue')])
  store.ffmpeg = frameSource(bytes)
  const video = await store.importStream(stream(Buffer.from('0000ftypmp42')), { purpose: 'generation_output' })
  const notifications: string[] = []
  const service = new Derivatives(store, event => {
    if (event.kind === 'thumb' && event.status === 'ready') notifications.push(event.mediaId)
  })
  onTestFinished(() => service.dispose())
  const pending = [visible, recent, older, video, recent].map(item => service.prewarm(item))
  await service.derive(visible.id, { kind: 'thumb' })
  await Promise.all(pending)
  expect(notifications).toEqual([visible.id, recent.id, video.id, older.id])
  expect(database.read(db => db.all("SELECT status FROM media_derivations WHERE kind='thumb' AND status='ready'"))).toHaveLength(4)
})

it('resumes queued previews and a stopped video decoder after restart', async () => {
  const { store, bytes, database } = await fixture()
  const ffmpeg = frameSource()
  store.ffmpeg = ffmpeg
  const image = await store.importStream(stream(bytes), upload)
  const video = await store.importStream(stream(Buffer.from('0000ftypmp42')), upload)
  const service = new Derivatives(store, vi.fn())
  const pending = Promise.all([service.prewarm(image), service.prewarm(video)])
  await ffmpeg.started.promise
  await service.dispose()
  await pending
  ffmpeg.frame = bytes
  const restart = new Derivatives(store, vi.fn())
  await restart.recover()
  expect(database.read(db => db.all("SELECT kind FROM media_derivations WHERE status='ready' ORDER BY kind")))
    .toEqual([{ kind: 'poster' }, { kind: 'thumb' }, { kind: 'thumb' }])
  await restart.dispose()
})

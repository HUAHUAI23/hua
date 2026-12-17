import type { ReadableStream } from 'node:stream/web'
import { createReadStream, lstatSync } from 'node:fs'
import { unlink, lstat, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { HuaDb, SqliteSession } from '@hua/db'
import { newMediaObjectId, type MediaObjectId } from '@hua/ids'
import { transfer } from './transfer.ts'
import { byteStream, checkLocation, errno, original, publish, stage } from './files.ts'
import { probe, type FfmpegProbe } from './probe.ts'
import { byHash, lookup, ready, References } from './records.ts'
import { MediaError, THUMB_REV, type ByteRange, type Config, type ImportOptions, type MediaObject, type MediaOwnerRef,
  type MediaStoreHost, type MediaVariant, type OpenedMedia } from './types.ts'

function failure(error: unknown, remote = false): never {
  if (error instanceof MediaError) throw error
  throw new MediaError(remote ? 'HUA_MEDIA_REMOTE_FETCH_FAILED' : 'HUA_MEDIA_IMPORT_FAILED')
}

/** Each caller commits its own owner even when a concurrent import publishes the same digest. */
export class Store extends References implements MediaStoreHost {
  readonly #pending = new Map<string, Promise<void>>()
  constructor(database: HuaDb, readonly home: string, readonly config: Config,
    public ffmpeg?: FfmpegProbe, private readonly imported?: (object: MediaObject) => void) {
    super(database)
  }

  async importFile(path: string, options: ImportOptions & { move?: boolean }): Promise<MediaObject> {
    try {
      const before = await lstat(path)
      if (!before.isFile()) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
      if (before.size > this.config.maxImportBytes) throw new MediaError('HUA_MEDIA_TOO_LARGE')
      const object = await this.ingest(byteStream(createReadStream(path)), options, 'file')
      if (options.move && resolve(path) !== original(this.home, object)) {
        const now = await lstat(path)
        if (now.dev !== before.dev || now.ino !== before.ino || now.ctimeMs !== before.ctimeMs) throw new MediaError('HUA_MEDIA_IMPORT_FAILED')
        await unlink(path)
      }
      return object
    } catch (error) { return failure(error) }
  }

  async importStream(stream: ReadableStream<Uint8Array>, options: ImportOptions & { mimeHint?: string }): Promise<MediaObject> {
    try {
      return await this.ingest(stream, options, 'stream', options.mimeHint)
    } catch (error) { return failure(error) }
  }

  async importUrl(url: string, options: ImportOptions & { headers?: Readonly<Record<string, string>> }): Promise<MediaObject> {
    const timeout = AbortSignal.timeout(this.config.remoteFetchTimeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    try {
      const result = await transfer(this.home, url, options.headers, this.config, signal,
        (path, sha256, bytes, hint) => this.commit(path, sha256, bytes, options, 'url', signal, hint))
      this.imported?.(result)
      return result
    } catch (error) { return failure(error, true) }
  }

  private async ingest(stream: ReadableStream<Uint8Array>, options: ImportOptions, source: 'file' | 'stream', hint?: string) {
    const signal = options.signal ?? new AbortController().signal
    const result = await stage(this.home, stream, this.config.maxImportBytes, signal,
      (path, sha256, bytes) => this.commit(path, sha256, bytes, options, source, signal, hint))
    this.imported?.(result)
    return result
  }

  private async commit(path: string, sha256: string, bytes: number, options: ImportOptions,
    source: MediaObject['sourceKind'], signal: AbortSignal, hint?: string) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.config.deriveTimeoutMs)])
    const meta = await probe(path, hint, this.ffmpeg, deadline)
    if (options.purpose === 'generation_output'
      && (meta.mime === 'text/plain' || meta.mime === 'text/markdown' || meta.mime === 'application/pdf')) {
      throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
    }
    if (options.maxDurationMs !== undefined && meta.durationMs !== null && meta.durationMs > options.maxDurationMs) {
      throw new MediaError('HUA_MEDIA_DURATION_LIMIT')
    }
    const identity = { ...meta, sha256, bytes }
    const target = original(this.home, identity)
    const existing = this.database.read(db => byHash(db, sha256))
    if (existing && existing.mime !== meta.mime) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    if (existing?.status === 'purging') throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
    let pending = this.#pending.get(sha256)
    if (!pending) {
      pending = publish(path, target, identity, signal).finally(() => { this.#pending.delete(sha256) })
      this.#pending.set(sha256, pending)
    }
    await pending
    signal.throwIfAborted()
    return this.database.transaction(db => {
      const prior = byHash(db, sha256)
      const id = prior?.id ?? newMediaObjectId()
      if (!prior) {
        db.writeSyncable('media_objects', { id, sha256, bytes, mime: meta.mime, width: meta.width,
          height: meta.height, fps: meta.fps, duration_ms: meta.durationMs, has_audio: Number(meta.hasAudio),
          purpose: options.purpose, source_kind: source, status: 'ready' })
      } else {
        if (prior.status === 'purging') throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
        if (prior.mime !== meta.mime || prior.bytes !== bytes) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
        if (prior.status === 'trashed' || (prior.fps === null && meta.fps !== null)) {
          db.writeSyncable('media_objects', { id, status: 'ready', fps: prior.fps ?? meta.fps })
        }
      }
      const now = Date.now()
      db.run(`INSERT INTO media_local_state(media_id,availability,last_verified_at,unreferenced_since,created_at,updated_at)
        VALUES(?,'available',?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET availability='available',
        last_verified_at=excluded.last_verified_at, updated_at=excluded.updated_at`, [id,now,now,now,now])
      if (options.owner) this.ref(id, options.owner, db)
      return ready(db, id)
    })
  }

  private check(object: MediaObject) {
    try {
      const path = original(this.home, object)
      checkLocation(this.home, path)
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size !== object.bytes) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    } catch (error) {
      throw new MediaError(errno(error, 'ENOENT') ? 'HUA_MEDIA_FILE_MISSING' : 'HUA_MEDIA_UNAVAILABLE')
    }
  }

  get(id: MediaObjectId) {
    const object = this.database.read(db => lookup(db, id))
    if (object?.status !== 'ready') return
    const availability = this.database.read(db => db.get('SELECT availability FROM media_local_state WHERE media_id=?', [id]))?.availability
    if (availability === 'corrupt' || availability === 'quarantined') throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    this.check(object)
    return object
  }

  pathFor(id: MediaObjectId) {
    const object = this.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    return original(this.home, object)
  }

  restore(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): MediaObject {
    if (!session) return this.database.transaction(db => this.restore(id, owner, db))
    const object = lookup(session, id)
    if (!object || (object.status !== 'ready' && object.status !== 'trashed')) throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
    const availability = this.database.read(db => db.get('SELECT availability FROM media_local_state WHERE media_id=?', [id]))?.availability
    if (availability === 'corrupt' || availability === 'quarantined') throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    this.check(object)
    if (object.status === 'trashed') session.writeSyncable('media_objects', { id, status: 'ready' })
    this.ref(id, owner, session)
    return ready(session, id)
  }

  async open(id: MediaObjectId, range?: ByteRange, signal?: AbortSignal): Promise<OpenedMedia> {
    const object = this.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    const { start, end } = range ?? { start: 0, end: object.bytes - 1 }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end >= object.bytes || start > end || signal?.aborted) {
      throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    }
    const handle = await open(original(this.home, object), 'r').catch(() => { throw new MediaError('HUA_MEDIA_UNAVAILABLE') })
    const stream = byteStream(handle.createReadStream({ start, end, signal }))
    return { object, stream, range: { start, end } }
  }

  urlFor(id: MediaObjectId, variant: MediaVariant = 'original') {
    return '/hua/media/' + encodeURIComponent(id) + (variant === 'original' ? '' : '?v=' + variant + (variant === 'thumb' ? '&rev=' + THUMB_REV : ''))
  }
}

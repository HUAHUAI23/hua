import { setImmediate } from 'node:timers/promises'
import { MediaObjectIdSchema } from '@hua/contracts'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import { z } from 'zod'
import type { Store } from './store.ts'
import { VIDEO_REV } from '@hua/media-derive'
import { paramsHash } from './thumbnail.ts'
import { resolveRecipe, type DeriveRequest, type Recipe, type Output } from './recipes.ts'
import { MediaError, THUMB_REV, type MediaMetadata, type MediaObject } from './types.ts'

export type { DeriveRequest } from './recipes.ts'

const derivationId = z.uuidv7().brand<'DerivationId'>()
const record = z.object({
  id: derivationId, mediaId: MediaObjectIdSchema, kind: z.enum(['thumb', 'poster', 'tail_frame', 'frames']),
  status: z.enum(['pending', 'running', 'ready', 'failed']),
  outputSha256: z.string().nullable(), errorCode: z.string().nullable(),
})
type RecordRow = z.output<typeof record>
const select = `SELECT id, media_id AS mediaId, kind, status, output_sha256 AS outputSha256, error_code AS errorCode,
  times_ms AS timesMs, params_hash AS paramsHash FROM media_derivations`
const current = `((kind='thumb' AND params_hash=? AND generator_version=?)
  OR (kind IN ('poster','tail_frame','frames') AND generator_version=?))`
const versions = [paramsHash, THUMB_REV, VIDEO_REV]

export type DerivationId = RecordRow['id']
export type DerivedEvent = Pick<RecordRow, 'mediaId' | 'id' | 'kind' | 'status' | 'errorCode'>
export type MediaDerivative = Output & { id: DerivationId; mediaId: MediaObjectId }
export interface MediaDerive {
  /** Read the measurements recorded during import without launching another process. */
  probe(id: MediaObjectId, signal?: AbortSignal): Promise<MediaMetadata>
  derive<R extends DeriveRequest>(id: MediaObjectId, request: R, signal?: AbortSignal):
    Promise<Extract<MediaDerivative, { kind: R['kind'] }>>
  get(id: DerivationId): RecordRow | undefined
}

interface BackgroundJob {
  mediaId: MediaObjectId
  request: DeriveRequest
}

interface Job {
  controller: AbortController
  result: Promise<MediaDerivative>
  consumers: number
}

const failed = () => new MediaError('HUA_MEDIA_DERIVE_FAILED')

/** One producer per source and current recipe. Each caller owns only its subscription. */
export class Derivatives implements MediaDerive {
  private readonly jobs = new Map<string, Job>()
  private readonly queue: (() => void)[] = []
  private active = 0
  private readonly backlog: BackgroundJob[] = []
  private readonly thumbnails = new Map<MediaObjectId, BackgroundJob>()
  private background: Promise<void> | undefined
  private readonly stop = new AbortController()

  constructor(private readonly store: Store, private readonly notify: (event: DerivedEvent) => void) {}

  async probe(id: MediaObjectId, signal?: AbortSignal): Promise<MediaMetadata> {
    signal?.throwIfAborted()
    this.stop.signal.throwIfAborted()
    await this.store.checks?.check(id)
    signal?.throwIfAborted()
    this.stop.signal.throwIfAborted()
    const object = this.store.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    const { mime, width, height, fps, durationMs, hasAudio } = object
    return Promise.resolve({ mime, width, height, fps, durationMs, hasAudio })
  }

  get(id: DerivationId) {
    const row = this.store.database.read(db => db.get(select + ' WHERE id=? AND ' + current, [id, ...versions]))
    return row && record.parse(row)
  }

  /** Imported originals are durable before optional preview work starts. */
  async prewarm({ id, mime }: Pick<MediaObject, 'id' | 'mime'>) {
    if (this.stop.signal.aborted || !(mime.startsWith('image/') || mime.startsWith('video/'))) return
    const now = Date.now()
    this.store.database.transaction(db => db.run(`INSERT INTO media_derivations
      (id,media_id,kind,params_hash,generator_version,status,created_at,updated_at)
      VALUES(?,?,'thumb',?,?,'pending',?,?) ON CONFLICT(media_id,kind,params_hash,generator_version)
      DO UPDATE SET status='pending', error_code=NULL, updated_at=excluded.updated_at
      WHERE status IN ('failed','pending')`, [uuidv7(), id, paramsHash, THUMB_REV, now, now]))
    this.enqueue({ mediaId: id, request: { kind: 'thumb' } })
    await this.drain()
  }

  private enqueue(job: BackgroundJob) {
    if (job.request.kind === 'thumb') this.thumbnails.set(job.mediaId, job)
    this.backlog.push(job)
  }

  async recover() {
    const { database, config } = this.store
    let cursor = ''
    for (;;) {
      this.stop.signal.throwIfAborted()
      // A foreground job may already own a running row. Join it through derive instead of resetting it.
      const rows = database.read(tx => tx.all(select + ` WHERE status IN ('running','pending','ready') AND ${current}
        AND id>? ORDER BY id LIMIT ?`, [...versions, cursor, config.gcBatchSize]))
      for (const row of rows) {
        if (this.stop.signal.aborted) return
        const { id, mediaId, kind } = record.parse(row)
        cursor = id
        await this.store.checks?.check(mediaId)
        this.stop.signal.throwIfAborted()
        let object: MediaObject | undefined
        try {
          object = this.store.get(mediaId)
        } catch (error) {
          if (error instanceof MediaError) continue
          throw error
        }
        if (!object) continue
        let request: DeriveRequest
        try {
          request = kind === 'frames'
            ? { kind, timesMs: z.array(z.int()).parse(JSON.parse(z.string().parse(row.timesMs))) }
            : { kind }
          if (resolveRecipe(this.store, object, request).paramsHash !== row.paramsHash) throw failed()
        } catch (error) {
          // Untrusted local parameters must never schedule a different recipe on startup.
          if (!(error instanceof SyntaxError || error instanceof z.ZodError || error instanceof RangeError
            || error instanceof MediaError)) throw error
          this.markFailed(id, mediaId, kind, failed())
          continue
        }
        this.enqueue({ mediaId, request })
      }
      if (this.backlog.length) await this.drain()
      if (rows.length < config.gcBatchSize) return
      await setImmediate()
    }
  }

  private drain() {
    return this.background ??= this.runBackground()
  }

  /** Only one speculative job. Foreground reads bypass the backlog and join an active producer. */
  private async runBackground() {
    try {
      while (this.backlog.length && !this.stop.signal.aborted) {
        await setImmediate()
        if (this.jobs.size) {
          await Promise.allSettled(Array.from(this.jobs.values(), job => job.result))
          continue
        }
        const next = this.backlog.pop()
        if (!next) break
        if (next.request.kind === 'thumb') {
          if (this.thumbnails.get(next.mediaId) !== next) continue
          this.thumbnails.delete(next.mediaId)
        }
        try {
          await this.derive(next.mediaId, next.request)
        } catch (error) {
          // Missing originals stay unavailable. Failed jobs retain their retryable status.
          if (!(error instanceof MediaError)) throw error
        }
      }
    } finally {
      this.background = undefined
    }
  }

  async dispose() {
    this.stop.abort()
    this.backlog.length = 0
    this.thumbnails.clear()
    await Promise.allSettled([this.background, ...Array.from(this.jobs.values(), job => job.result)])
  }

  derive<R extends DeriveRequest>(id: MediaObjectId, request: R, signal?: AbortSignal):
    Promise<Extract<MediaDerivative, { kind: R['kind'] }>>
  async derive(id: MediaObjectId, request: DeriveRequest, signal?: AbortSignal): Promise<MediaDerivative> {
    const stopped = () => signal?.aborted || this.stop.signal.aborted
    if (stopped()) throw failed()
    const check = this.store.checks?.check(id)
    if (check) {
      await check
      if (stopped()) throw failed()
    }
    const object = this.store.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    let recipe: Recipe
    try {
      recipe = resolveRecipe(this.store, object, request)
    } catch (error) {
      throw error instanceof MediaError ? error : failed()
    }
    const hash = [object.sha256, recipe.kind, recipe.paramsHash, recipe.generatorVersion].join(':')
    let job = this.jobs.get(hash)
    if (job?.controller.signal.aborted) {
      await Promise.allSettled([job.result])
      return this.derive(id, request, signal)
    }
    if (!job) {
      const controller = new AbortController()
      const result = this.start(object, recipe, controller.signal).finally(() => { this.jobs.delete(hash) })
      job = { controller, result, consumers: 0 }
      this.jobs.set(hash, job)
    }
    job.consumers++
    const waiter = Promise.withResolvers<MediaDerivative>()
    const cancel = () => { waiter.reject(failed()) }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      job.result.then(waiter.resolve, waiter.reject)
      const result = await waiter.promise
      if (recipe.kind === 'thumb') this.thumbnails.delete(id)
      return result
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (--job.consumers === 0) job.controller.abort()
    }
  }

  /** Resolve the poster of a video thumbnail before taking a slot, so a single slot can serve both. */
  private async start(object: MediaObject, recipe: Recipe, signal: AbortSignal) {
    if (recipe.kind !== 'thumb' || !object.mime.startsWith('video/')) return this.schedule(object, recipe, signal)
    const poster = await this.derive(object.id, { kind: 'poster' }, signal)
    return this.schedule(object, resolveRecipe(this.store, object, { kind: 'thumb' }, poster.bytes), signal)
  }

  private async schedule(object: MediaObject, recipe: Recipe, caller: AbortSignal) {
    if (this.active >= this.store.config.deriveConcurrency) {
      await new Promise<void>(resolve => this.queue.push(resolve))
    } else {
      this.active++
    }
    try {
      if (caller.aborted || this.stop.signal.aborted) throw failed()
      const signal = AbortSignal.any([caller, this.stop.signal, AbortSignal.timeout(this.store.config.deriveTimeoutMs)])
      return await this.produce(object, recipe, signal)
    } finally {
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }

  private markFailed(id: DerivationId, mediaId: MediaObjectId, kind: Recipe['kind'], reason: MediaError) {
    this.store.database.transaction(tx => tx.run(`UPDATE media_derivations SET status='failed', error_code=?,
      output_sha256=NULL, updated_at=? WHERE id=?`, [reason.code, Date.now(), id]))
    this.notify({ id, mediaId, kind, status: 'failed', errorCode: reason.code })
  }

  private async produce(object: MediaObject, recipe: Recipe, signal: AbortSignal): Promise<MediaDerivative> {
    const db = this.store.database
    const mediaId = object.id
    const { kind, generatorVersion, timesMs } = recipe
    const key = [mediaId, kind, recipe.paramsHash, generatorVersion]
    const prior = db.read(tx => tx.get(select + ' WHERE media_id=? AND kind=? AND params_hash=? AND generator_version=?', key))
    const row = prior && record.parse(prior)
    const id = row?.id ?? derivationId.parse(uuidv7())
    if (row?.status === 'ready' && row.outputSha256) {
      const hit = await recipe.cached(row.outputSha256, signal).catch(() => { throw failed() })
      if (hit) return { id, mediaId, ...hit }
    }
    if (signal.aborted) throw failed()
    const now = Date.now()
    db.transaction(tx => tx.run(`INSERT INTO media_derivations
      (id,media_id,kind,params_hash,generator_version,times_ms,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'running',?,?) ON CONFLICT(id) DO UPDATE SET
      status='running', times_ms=excluded.times_ms, error_code=NULL, output_sha256=NULL, updated_at=excluded.updated_at`,
      [id, ...key, kind === 'frames' ? JSON.stringify(timesMs) : null, now, now]))
    let result: Output
    try {
      result = await recipe.generate(signal)
    } catch (error) {
      const reason = error instanceof MediaError ? error : failed()
      // Shutdown leaves the running row for recovery on next start.
      if (!this.stop.signal.aborted) this.markFailed(id, mediaId, kind, reason)
      throw reason
    }
    db.transaction(tx => tx.run(`UPDATE media_derivations SET status='ready', output_sha256=?, updated_at=? WHERE id=?`,
      [result.sha256, Date.now(), id]))
    this.notify({ id, mediaId, kind, status: 'ready', errorCode: null })
    return { id, mediaId, ...result }
  }
}

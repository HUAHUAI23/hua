import { MediaObjectIdSchema } from '@hua/contracts'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import { z } from 'zod'
import type { Store } from './store.ts'
import { cached, generate, paramsHash, type Thumbnail } from './thumbnail.ts'
import { MediaError, THUMB_REV, type MediaMetadata, type MediaObject } from './types.ts'

const derivationId = z.uuidv7().brand<'DerivationId'>()
const record = z.object({
  id: derivationId, mediaId: MediaObjectIdSchema, kind: z.literal('thumb'),
  status: z.enum(['pending', 'running', 'ready', 'failed']),
  outputSha256: z.string().nullable(), errorCode: z.string().nullable(),
})
type RecordRow = z.output<typeof record>
const select = `SELECT id, media_id AS mediaId, kind, status, output_sha256 AS outputSha256, error_code AS errorCode
  FROM media_derivations WHERE kind='thumb' AND params_hash=? AND generator_version=?`
const key = [paramsHash, THUMB_REV]

export type DerivationId = RecordRow['id']
export type DerivedEvent = Pick<RecordRow, 'mediaId' | 'id' | 'kind' | 'status' | 'errorCode'>
export interface MediaDerivative extends Thumbnail { id: DerivationId; mediaId: MediaObjectId }
export interface MediaDerive {
  /** Read the measurements recorded during import without launching another process. */
  probe(id: MediaObjectId, signal?: AbortSignal): Promise<MediaMetadata>
  derive(id: MediaObjectId, request: { kind: 'thumb' }, signal?: AbortSignal): Promise<MediaDerivative>
  get(id: DerivationId): RecordRow | undefined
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
  private readonly stop = new AbortController()

  constructor(private readonly store: Store, private readonly notify: (event: DerivedEvent) => void) {}

  async probe(id: MediaObjectId, signal?: AbortSignal): Promise<MediaMetadata> {
    signal?.throwIfAborted()
    this.stop.signal.throwIfAborted()
    const object = this.store.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    const { mime, width, height, fps, durationMs, hasAudio } = object
    return Promise.resolve({ mime, width, height, fps, durationMs, hasAudio })
  }

  get(id: DerivationId) {
    const row = this.store.database.read(db => db.get(select + ' AND id=?', [...key, id]))
    return row && record.parse(row)
  }

  async recover() {
    const db = this.store.database
    db.transaction(tx => tx.run(`UPDATE media_derivations SET status='pending', updated_at=?
      WHERE kind='thumb' AND status='running'`, [Date.now()]))
    const rows = db.read(tx => tx.all(select + " AND status IN ('pending','ready')", key))
    for (const row of rows) {
      const { mediaId } = record.parse(row)
      try {
        await this.derive(mediaId, { kind: 'thumb' })
      } catch (error) {
        // Missing originals stay unavailable. Failed jobs retain their retryable status.
        if (!(error instanceof MediaError)) throw error
      }
    }
  }

  async dispose() {
    this.stop.abort()
    await Promise.allSettled(Array.from(this.jobs.values(), job => job.result))
  }

  async derive(id: MediaObjectId, request: { kind: 'thumb' }, signal?: AbortSignal): Promise<MediaDerivative> {
    if (signal?.aborted || this.stop.signal.aborted) throw failed()
    const object = this.store.get(id)
    if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    const hash = object.sha256
    let job = this.jobs.get(hash)
    if (job?.controller.signal.aborted) {
      await Promise.allSettled([job.result])
      return this.derive(id, request, signal)
    }
    if (!job) {
      const controller = new AbortController()
      const result = this.schedule(object, controller.signal).finally(() => { this.jobs.delete(hash) })
      job = { controller, result, consumers: 0 }
      this.jobs.set(hash, job)
    }
    job.consumers++
    const waiter = Promise.withResolvers<MediaDerivative>()
    const cancel = () => { waiter.reject(failed()) }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      job.result.then(waiter.resolve, waiter.reject)
      return await waiter.promise
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (--job.consumers === 0) job.controller.abort()
    }
  }

  private async schedule(object: MediaObject, caller: AbortSignal) {
    if (this.active >= this.store.config.deriveConcurrency) {
      await new Promise<void>(resolve => this.queue.push(resolve))
    } else {
      this.active++
    }
    try {
      if (caller.aborted || this.stop.signal.aborted) throw failed()
      const signal = AbortSignal.any([caller, this.stop.signal, AbortSignal.timeout(this.store.config.deriveTimeoutMs)])
      return await this.produce(object, signal)
    } finally {
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }

  private async produce(object: MediaObject, signal: AbortSignal): Promise<MediaDerivative> {
    const db = this.store.database
    const mediaId = object.id
    const prior = db.read(tx => tx.get(select + ' AND media_id=?', [...key, mediaId]))
    const row = prior && record.parse(prior)
    const id = row?.id ?? derivationId.parse(uuidv7())
    if (row?.status === 'ready' && row.outputSha256) {
      const hit = await cached(this.store, object, row.outputSha256, signal).catch(() => { throw failed() })
      if (hit) return { id, mediaId, ...hit }
    }
    if (signal.aborted) throw failed()
    const now = Date.now()
    db.transaction(tx => tx.run(`INSERT INTO media_derivations
      (id,media_id,kind,params_hash,generator_version,status,created_at,updated_at)
      VALUES(?,?,'thumb',?,?,'running',?,?) ON CONFLICT(id) DO UPDATE SET
      status='running', error_code=NULL, output_sha256=NULL, updated_at=excluded.updated_at`, [id, mediaId, ...key, now, now]))
    let result: Thumbnail
    try {
      result = await generate(this.store, object, signal)
    } catch (error) {
      const reason = error instanceof MediaError ? error : failed()
      db.transaction(tx => tx.run(`UPDATE media_derivations SET status='failed', error_code=?, updated_at=? WHERE id=?`,
        [reason.code, Date.now(), id]))
      this.notify({ id, mediaId, kind: 'thumb', status: 'failed', errorCode: reason.code })
      throw reason
    }
    db.transaction(tx => tx.run(`UPDATE media_derivations SET status='ready', output_sha256=?, updated_at=? WHERE id=?`,
      [result.sha256, Date.now(), id]))
    this.notify({ id, mediaId, kind: 'thumb', status: 'ready', errorCode: null })
    return { id, mediaId, ...result }
  }
}

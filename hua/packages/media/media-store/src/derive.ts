import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { ImageMarksSchema, MediaObjectIdSchema, type ImageMark } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { uuidv7, type MediaObjectId, type NodeId } from '@hua/ids'
import { z } from 'zod'
import type { Store } from './store.ts'
import {
  CropImageSpecSchema,
  ImageEditKindSchema,
  runImageEdit,
  processImage,
  planCollage,
  runCollage,
  type CollageOptions,
  type CollagePlan,
  waveform,
  VIDEO_REV,
  type CropAnchor,
  type CropAspectPreset,
  type CropRect,
  type ImageEditKind,
} from '@hua/media-derive'
import { checkLocation } from './files.ts'
import { paramsHash } from './thumbnail.ts'
import { resolveRecipe, type DeriveRequest, type Recipe, type Output } from './recipes.ts'
import { MediaError, THUMB_REV, type MediaMetadata, type MediaObject, type MediaOwnerRef } from './types.ts'

export type { DeriveRequest } from './recipes.ts'

const derivationId = z.uuidv7().brand<'DerivationId'>()
const imageEditId = z.uuidv7().brand<'ImageEditId'>()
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
const editRowSchema = z.object({
  id: imageEditId,
  outputMediaId: MediaObjectIdSchema,
  kind: ImageEditKindSchema,
  paramsJson: z.string(),
  createdAt: z.int(),
})

export type DerivationId = RecordRow['id']
/** Stable identifier of a persisted non-destructive image edit record. */
export type ImageEditId = z.output<typeof imageEditId>
export type DerivedEvent = Pick<RecordRow, 'mediaId' | 'id' | 'kind' | 'status' | 'errorCode'>
export type MediaDerivative = Output & { id: DerivationId; mediaId: MediaObjectId }

/** Persisted lineage entry linking a derived image back to its ordered source images and operation parameters. */
export interface ImageEditLineage {
  readonly id: ImageEditId
  readonly outputMediaId: MediaObjectId
  readonly sourceMediaIds: readonly MediaObjectId[]
  readonly kind: ImageEditKind
  readonly params: Readonly<Record<string, unknown>>
  readonly createdAt: number
}

/** Input for recording a derived image edit (single-source crop/annotate or multi-source collage). */
export interface ImageEditRecordInput {
  readonly outputMediaId: MediaObjectId
  readonly sourceMediaIds: readonly MediaObjectId[]
  readonly kind: ImageEditKind
  readonly params: Readonly<Record<string, unknown>>
}

/** Request payload for non-destructively deriving a new image from an existing image original. */
export type ImageEditRequest = ({
  readonly kind: 'annotate'
  readonly marks: ImageMark[]
} | {
  readonly kind: 'crop'
  readonly rect?: CropRect | undefined
  readonly aspect?: CropAspectPreset | undefined
  readonly anchor?: CropAnchor | undefined
}) & {
  readonly sourceMediaId: MediaObjectId
  readonly owner?: MediaOwnerRef | undefined
}

/** Committed output media object, lineage record, and resolved pixel rectangle from {@link MediaDerive.editImage}. */
export interface ImageEditResult {
  readonly media: MediaObject
  readonly lineage: ImageEditLineage
  readonly rect: CropRect
}

/** Ordered source identities and names. Omitting the target makes a metadata-only preview. */
export interface CollageRequest extends CollageOptions {
  sources: readonly { mediaId: MediaObjectId; name: string }[]
  target?: { nodeId: NodeId; sourceNodeIds: readonly NodeId[] }
}

export type CollageResult =
  | { status: 'count'; maxImages: number }
  | { status: 'size'; width: number; height: number; maxEdge: number; maxPixels: number }
  | { status: 'preview'; plan: CollagePlan }
  | { status: 'created'; media: MediaObject; width: number; height: number }

export interface MediaDerive {
  /**
   * Measure a collage or publish its lossless PNG with ordered lineage.
   * @param request - Ordered images, layout and optional result node.
   * @param signal - Caller cancellation.
   * @returns Preview geometry, exceeded limit or committed media.
   */
  collage(request: CollageRequest, signal?: AbortSignal): Promise<CollageResult>
  /** Read the measurements recorded during import without launching another process. */
  probe(id: MediaObjectId, signal?: AbortSignal): Promise<MediaMetadata>
  derive<R extends DeriveRequest>(id: MediaObjectId, request: R, signal?: AbortSignal):
    Promise<Extract<MediaDerivative, { kind: R['kind'] }>>
  get(id: DerivationId): RecordRow | undefined
  /**
   * Non-destructively edit an imported image and publish the derived media object with durable lineage.
   * @param request - Source media ID, edit operation parameters, and optional initial media owner.
   * @param signal - Optional cancellation signal.
   * @returns Committed derived media object, lineage record, and resolved crop rectangle.
   */
  editImage(request: ImageEditRequest, signal?: AbortSignal): Promise<ImageEditResult>
  /**
   * Persist a lineage record linking a derived image to one or more ordered source images.
   * @param input - Output media ID, ordered source media IDs, operation kind, and JSON parameters.
   * @param session - Optional active SQLite transaction to join.
   * @returns Committed lineage entry.
   */
  recordImageEdit(input: ImageEditRecordInput, session?: SqliteSession): ImageEditLineage
  /**
   * Look up the latest recorded derivation lineage for an edited image.
   * @param outputMediaId - Derived media object ID.
   * @param nodeId - Restrict to edits that produced this node, even when identical files share a media ID.
   * @returns Latest lineage entry or `undefined` when the image was not produced by an image edit.
   */
  imageLineage(outputMediaId: MediaObjectId, nodeId?: NodeId): ImageEditLineage | undefined
  /**
   * List all recorded image derivations that consumed a given source image, ordered newest first.
   * @param sourceMediaId - Source media object ID.
   * @returns Ordered lineage records referencing `sourceMediaId`.
   */
  derivedFrom(sourceMediaId: MediaObjectId): readonly ImageEditLineage[]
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

function retryableStillFailure(signal: AbortSignal, error: unknown): boolean {
  if (signal.aborted) return signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
  return error instanceof Error && 'code' in error
    && (error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'HUA_FFMPEG_FAILED')
}

/** One producer per source and current recipe. Each caller owns only its subscription. */
export class Derivatives implements MediaDerive {
  private readonly peaks = new Map<string, readonly number[]>()
  private readonly decoding = new Map<string, Promise<readonly number[]>>()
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

  /**
   * @param object - Original checked by the authenticated media route.
   * @returns A shared decode for simultaneous previews, cached by content until eviction or shutdown.
   */
  async audioPeaks(object: MediaObject): Promise<readonly number[]> {
    const { sha256, durationMs } = object
    if (!object.mime.startsWith('audio/') || !durationMs || this.stop.signal.aborted) throw failed()
    const cached = this.peaks.get(sha256) ?? this.decoding.get(sha256)
    if (cached) return cached
    const job = this.withSlot(undefined, async signal => {
      const ffmpeg = this.store.ffmpeg
      if (!ffmpeg?.run) throw new MediaError('HUA_MEDIA_UNAVAILABLE', 'FFMPEG_UNAVAILABLE')
      const values = await waveform(ffmpeg.run.bind(ffmpeg), this.store.pathFor(object.id), durationMs, signal)
      if (this.peaks.size >= 512) {
        const oldest = this.peaks.keys().next()
        if (!oldest.done) this.peaks.delete(oldest.value)
      }
      this.peaks.set(sha256, values)
      return values
    }).catch((error: unknown) => {
      throw error instanceof MediaError ? error : failed()
    }).finally(() => { this.decoding.delete(sha256) })
    this.decoding.set(sha256, job)
    return job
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
    await Promise.allSettled([this.background, ...this.decoding.values(), ...Array.from(this.jobs.values(), job => job.result)])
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

  private async withSlot<T>(caller: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.active >= this.store.config.deriveConcurrency) {
      await new Promise<void>(resolve => this.queue.push(resolve))
    } else {
      this.active++
    }
    try {
      if (caller?.aborted || this.stop.signal.aborted) throw failed()
      const signals = [this.stop.signal, AbortSignal.timeout(this.store.config.deriveTimeoutMs)]
      if (caller) signals.unshift(caller)
      return await work(AbortSignal.any(signals))
    } finally {
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }

  private async schedule(object: MediaObject, recipe: Recipe, caller: AbortSignal) {
    const still = recipe.kind === 'poster' || recipe.kind === 'tail_frame'
    const result = await this.withSlot(caller, signal => this.produce(object, recipe, signal, still))
    // Release the slot to queued work before the shared still gets a fresh deadline.
    if (result) return result
    return this.withSlot(caller, signal => this.produce(object, recipe, signal, false))
  }

  recordImageEdit(input: ImageEditRecordInput, session?: SqliteSession): ImageEditLineage {
    const outputMediaId = MediaObjectIdSchema.parse(input.outputMediaId)
    const sourceMediaIds = z.array(MediaObjectIdSchema).min(1).parse(input.sourceMediaIds)
    const kind = ImageEditKindSchema.parse(input.kind)
    const params = z.record(z.string(), z.unknown()).parse(input.params)
    const id = imageEditId.parse(uuidv7())
    const createdAt = Date.now()
    const paramsJson = JSON.stringify(params)
    const write = (tx: SqliteSession) => {
      tx.run(
        'INSERT INTO media_image_edits(id, output_media_id, kind, params_json, created_at) VALUES(?, ?, ?, ?, ?)',
        [id, outputMediaId, kind, paramsJson, createdAt],
      )
      sourceMediaIds.forEach((sourceId, ordinal) => {
        tx.run(
          'INSERT INTO media_image_edit_sources(edit_id, ordinal, source_media_id) VALUES(?, ?, ?)',
          [id, ordinal, sourceId],
        )
      })
    }
    if (session) write(session)
    else this.store.database.transaction(write)
    return { id, outputMediaId, sourceMediaIds, kind, params, createdAt }
  }

  private hydrateLineage(tx: SqliteSession, raw: unknown): ImageEditLineage {
    const parsed = editRowSchema.parse(raw)
    const sources = tx.all(
      'SELECT source_media_id AS sourceMediaId FROM media_image_edit_sources WHERE edit_id=? ORDER BY ordinal ASC',
      [parsed.id],
    ).map(item => MediaObjectIdSchema.parse(item.sourceMediaId))
    const params = z.record(z.string(), z.unknown()).parse(JSON.parse(parsed.paramsJson))
    return {
      id: parsed.id,
      outputMediaId: parsed.outputMediaId,
      sourceMediaIds: sources,
      kind: parsed.kind,
      params,
      createdAt: parsed.createdAt,
    }
  }

  imageLineage(outputMediaId: MediaObjectId, nodeId?: NodeId): ImageEditLineage | undefined {
    const targetId = MediaObjectIdSchema.parse(outputMediaId)
    return this.store.database.read(tx => {
      const row = tx.get(
        `SELECT id, output_media_id AS outputMediaId, kind, params_json AS paramsJson, created_at AS createdAt
         FROM media_image_edits WHERE output_media_id=?
           AND (? IS NULL OR json_extract(params_json, '$.nodeId')=?)
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [targetId, nodeId ?? null, nodeId ?? null],
      )
      return row ? this.hydrateLineage(tx, row) : undefined
    })
  }

  derivedFrom(sourceMediaId: MediaObjectId): readonly ImageEditLineage[] {
    const sourceId = MediaObjectIdSchema.parse(sourceMediaId)
    return this.store.database.read(tx => {
      const rows = tx.all(
        `SELECT DISTINCT e.id, e.output_media_id AS outputMediaId, e.kind, e.params_json AS paramsJson, e.created_at AS createdAt
         FROM media_image_edits e
         JOIN media_image_edit_sources s ON s.edit_id = e.id
         WHERE s.source_media_id = ?
         ORDER BY e.created_at DESC, e.id DESC`,
        [sourceId],
      )
      return rows.map(row => this.hydrateLineage(tx, row))
    })
  }

  async collage(request: CollageRequest, signal?: AbortSignal): Promise<CollageResult> {
    const { maxCollageImages: maxImages, maxCollageEdge: maxEdge, maxCollagePixels: maxPixels } = this.store.config
    const { sources, target, layout, gap, background, showNames } = request
    if (sources.length > maxImages) return { status: 'count', maxImages }
    if (sources.length < 2 || !Number.isSafeInteger(gap) || gap < 0 || gap > 512
      || !/^(?:transparent|#[a-f0-9]{6})$/iu.test(background)) throw failed()
    return this.withSlot<CollageResult>(signal, async slotSignal => {
      const inputs: string[] = []
      const images = []
      for (const { mediaId, name } of sources) {
        const source = await this.probe(mediaId, slotSignal)
        if (!source.mime.startsWith('image/')) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
        const path = this.store.pathFor(mediaId)
        const info = await processImage(this.store.imageRuntime, path, 'metadata', slotSignal).catch(() => { throw failed() })
        const height = info.pageHeight ?? info.height
        images.push(info.orientation && info.orientation >= 5
          ? { width: height, height: info.width, name } : { width: info.width, height, name })
        inputs.push(path)
      }
      const plan = planCollage(images, request)
      const { width, height } = plan
      if (width > maxEdge || height > maxEdge || width * height > maxPixels) {
        return { status: 'size', width, height, maxEdge, maxPixels }
      }
      if (!target) return { status: 'preview', plan }
      const stagingDir = join(this.store.home, 'tmp', 'media-imports')
      await mkdir(stagingDir, { recursive: true })
      checkLocation(this.store.home, stagingDir)
      const output = join(stagingDir, randomUUID())
      try {
        await runCollage(this.store.imageRuntime, {
          inputs, output, plan, background, timeoutSeconds: Math.ceil(this.store.config.deriveTimeoutMs / 1000),
        }, slotSignal).catch(() => { throw failed() })
        const media = await this.store.importFile(output, {
          purpose: 'derived', move: true, signal: slotSignal,
          onCommit: (object, tx) => {
            this.recordImageEdit({
              outputMediaId: object.id, sourceMediaIds: sources.map(item => item.mediaId),
              kind: 'collage', params: { ...target, layout, gap, background, showNames },
            }, tx)
          },
        })
        return { status: 'created', media, width, height }
      } finally {
        await rm(output, { force: true })
      }
    })
  }

  async editImage(request: ImageEditRequest, signal?: AbortSignal): Promise<ImageEditResult> {
    const stopped = () => signal?.aborted || this.stop.signal.aborted
    if (stopped()) throw failed()
    const sourceMediaId = MediaObjectIdSchema.parse(request.sourceMediaId)
    const check = this.store.checks?.check(sourceMediaId)
    if (check) {
      await check
      if (stopped()) throw failed()
    }
    const source = this.store.get(sourceMediaId)
    if (!source) throw new MediaError('HUA_MEDIA_NOT_FOUND')
    if (!source.mime.startsWith('image/')) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')

    const { sourceMediaId: _source, owner: _owner, ...operation } = request
    const parsedSpec = z.union([CropImageSpecSchema, z.strictObject({
      kind: z.literal('annotate'), marks: ImageMarksSchema,
    })]).safeParse(operation)
    if (!parsedSpec.success) throw failed()
    const spec = parsedSpec.data
    const binary = spec.kind === 'annotate' && spec.marks.some(mark => mark.kind === 'text')
      ? this.store.ffmpeg?.resolve?.().ffmpeg : undefined

    return this.withSlot(signal, async slotSignal => {
      const stagingDir = join(this.store.home, 'tmp', 'media-imports')
      await mkdir(stagingDir, { recursive: true })
      checkLocation(this.store.home, stagingDir)
      const tempPath = join(stagingDir, randomUUID())
      const timeoutSeconds = Math.max(1, Math.ceil(this.store.config.deriveTimeoutMs / 1000))
      try {
        const edited = await runImageEdit(this.store.imageRuntime, {
          ...spec,
          ...(binary && { fontfile: join(dirname(dirname(binary)), 'fonts', 'NotoSansCJK-Regular.ttc') }),
          inputPath: this.store.pathFor(source.id),
          outputPath: tempPath,
          timeoutSeconds,
        }, slotSignal).catch((error: unknown) => {
          if (error instanceof MediaError) throw error
          throw failed()
        })

        let lineage: ImageEditLineage | undefined
        const media = await this.store.importFile(tempPath, {
          purpose: 'derived',
          move: true,
          ...(request.owner !== undefined ? { owner: request.owner } : {}),
          signal: slotSignal,
          onCommit: (object, tx) => {
            lineage = this.recordImageEdit({
              outputMediaId: object.id,
              sourceMediaIds: [source.id],
              kind: spec.kind,
              params: {
                rect: edited.rect,
                ...(spec.kind === 'annotate' ? { marks: spec.marks } : {
                  ...(spec.aspect !== undefined && { aspect: spec.aspect }),
                  ...(spec.anchor !== undefined && { anchor: spec.anchor }),
                }),
                sourceWidth: edited.sourceWidth,
                sourceHeight: edited.sourceHeight,
              },
            }, tx)
          },
        })
        if (!lineage) throw failed()
        return { media, lineage, rect: edited.rect }
      } finally {
        await rm(tempPath, { force: true })
      }
    })
  }

  private markFailed(id: DerivationId, mediaId: MediaObjectId, kind: Recipe['kind'], reason: MediaError) {
    this.store.database.transaction(tx => tx.run(`UPDATE media_derivations SET status='failed', error_code=?,
      output_sha256=NULL, updated_at=? WHERE id=?`, [reason.code, Date.now(), id]))
    this.notify({ id, mediaId, kind, status: 'failed', errorCode: reason.code })
  }

  private produce(object: MediaObject, recipe: Recipe, signal: AbortSignal, retryStill: false): Promise<MediaDerivative>
  private produce(object: MediaObject, recipe: Recipe, signal: AbortSignal, retryStill: boolean): Promise<MediaDerivative | undefined>
  private async produce(object: MediaObject, recipe: Recipe, signal: AbortSignal, retryStill: boolean) {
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
      if (retryStill && retryableStillFailure(signal, error)) return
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

/**
 * Reference videos of an episode (docs/design/agent-plaza/11 §3): the source, its measured cuts and
 * stills, the breakdown read from it, and how the new video uses it. The model half of the analysis
 * lives in the `reference.analyze` chain; everything that touches the file is here.
 */
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import type { EpisodeReference, ReferenceBreakdown, ReferenceFocus, UpdateReferenceUse } from '@mina/contracts/modules/reference-video'
import type { MediaObject } from '@mina/contracts/modules/media/media-object'
import type { ViewingDetail } from '@mina/contracts/modules/media/viewing-detail'

import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import { ScratchSpaceError, ScratchUnavailableError, scratchSpaceFrom, type ScratchSpace } from '../../lib/process/scratch'
import {
  analysisImages, audioClip, detectCuts, detectSilence, overviewSheets, probeVideo, proxyClip, referenceClip, referenceFrame, sheetTimes, shotSheet, soundShare,
  type ProxyQuality, type ReferenceProbe,
} from './decompose'
import { ANALYSIS_FRAME_PLAN, framePlan, type FramePlan, type ReferenceCut } from './segments'
import { publicReference, type ReferenceRecord, type ReferenceRepository, type SegmentResult, type StoredCut } from './reference.repository'

export const REFERENCE_MAX_SECONDS = 600
/** Above this a proxy is sent by signed URL instead of inline. */
export const INLINE_VIDEO_BYTES = 15 * 1024 * 1024

export interface ReferenceMedia {
  getReadyMediaObject(accountId: string, mediaObjectId: string): Promise<MediaObject>
  readObjectStream(accountId: string, mediaObjectId: string, maxBytes: number, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
  readBody(accountId: string, mediaObjectId: string, maxBytes?: number): Promise<Uint8Array>
  createFromBuffer(input: {
    accountId: string; body: Uint8Array; kind: 'image' | 'video'; mimeType: string; origin: 'system_generated'; purpose: 'preview' | 'temporary'
    retention: 'project_scoped' | 'temporary'; parentMediaObjectId?: string; createdByUserId?: string; metadata?: Record<string, unknown>; signal?: AbortSignal
  }): Promise<MediaObject>
  createReadUrl(accountId: string, mediaObjectId: string, options?: { expiresInSeconds?: number }): Promise<string>
  discard(accountId: string, mediaObjectId: string): Promise<void>
}

export const referenceTooLong = () => new HttpError(422, 'REFERENCE_VIDEO_TOO_LONG', {
  fallbackMessage: `A reference video can be at most ${REFERENCE_MAX_SECONDS / 60} minutes long.`, messageKey: 'api_error_reference_video_too_long',
  params: { minutes: REFERENCE_MAX_SECONDS / 60 },
})
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`
const notFound = () => new HttpError(404, 'REFERENCE_VIDEO_NOT_FOUND', { fallbackMessage: 'The reference video was not found.', messageKey: 'api_error_reference_video_not_found' })
const notVideo = () => new HttpError(422, 'REFERENCE_VIDEO_INVALID', { fallbackMessage: 'A reference must be a video file.', messageKey: 'api_error_reference_video_invalid' })

/** Media analysis is CPU-bound ffmpeg work; a process runs this many at once and queues the rest. */
class Gate {
  #active = 0
  readonly #waiting: Array<() => void> = []
  constructor(private readonly limit: number) {}
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const go = () => { signal?.removeEventListener('abort', stop); resolve() }
        const stop = () => { const at = this.#waiting.indexOf(go); if (at >= 0) this.#waiting.splice(at, 1); reject(signal?.reason ?? new Error('aborted')) }
        this.#waiting.push(go)
        signal?.addEventListener('abort', stop, { once: true })
      })
    }
    this.#active += 1
    try { return await task() } finally { this.#active -= 1; this.#waiting.shift()?.() }
  }
}

export interface PreparedReference {
  record: ReferenceRecord
  probe: ReferenceProbe
  cuts: StoredCut[]
  /** The local copy, alive for the duration of the callback. */
  path: string
  workDir: string
}

export class ReferenceVideoService {
  readonly #gate: Gate

  constructor(private readonly deps: {
    repository: ReferenceRepository
    media: ReferenceMedia
    maxBytes: number
    concurrency?: number
    /** Local space for the copy of the source and what is cut from it. */
    scratch?: ScratchSpace
    /** The stills makers, replaceable in tests to exercise their fallbacks. */
    stills?: { shotSheet?: typeof shotSheet; overviewSheets?: typeof overviewSheets; analysisImages?: typeof analysisImages }
  }) {
    this.#gate = new Gate(Math.max(1, deps.concurrency ?? 1))
    this.#scratch = deps.scratch ?? scratchSpaceFrom({})
  }

  readonly #scratch: ScratchSpace

  /** A scratch directory sized for a local copy of the source and the clips and stills made from it. */
  async #withWorkDir<T>(accountId: string, sourceMediaObjectId: string, run: (dir: string) => Promise<T>): Promise<T> {
    const source = await this.deps.media.getReadyMediaObject(accountId, sourceMediaObjectId)
    const bytes = Math.min(source.byteSize ?? this.deps.maxBytes, this.deps.maxBytes) * 2 + 32 * 1024 ** 2
    try {
      return await this.#scratch.use('mina-reference-', bytes, dir => run(dir.path))
    } catch (error) {
      if (error instanceof ScratchSpaceError || error instanceof ScratchUnavailableError) {
        // The details (paths, users, volume settings) are for operators: logged here, never shown to the person.
        appLogger.error({ error, accountId, sourceMediaObjectId }, 'Reference video work has no usable scratch space.')
        throw new HttpError(507, 'REFERENCE_VIDEO_NO_SCRATCH_SPACE', { fallbackMessage: 'The server has no room to analyse this video right now. Please try again later.' })
      }
      throw error
    }
  }

  get repository(): ReferenceRepository { return this.deps.repository }

  async create(input: { accountId: string; userId?: string; projectId: string; episodeId: string; mediaObjectId: string; name: string; focus?: ReferenceFocus[] }): Promise<ReferenceRecord> {
    const media = await this.deps.media.getReadyMediaObject(input.accountId, input.mediaObjectId)
    if (media.kind !== 'video' && !(media.mimeType ?? '').startsWith('video/')) throw notVideo()
    if (media.byteSize !== undefined && media.byteSize > this.deps.maxBytes) throw new HttpError(413, 'MEDIA_UPLOAD_TOO_LARGE', { fallbackMessage: 'The reference video is too large.', messageKey: 'api_error_media_upload_too_large' })
    if (media.durationSeconds !== undefined && media.durationSeconds > REFERENCE_MAX_SECONDS + 1) throw referenceTooLong()
    return this.deps.repository.create({ id: createId('reference'), accountId: input.accountId, projectId: input.projectId, episodeId: input.episodeId,
      ...(input.userId ? { createdByUserId: input.userId } : {}), sourceMediaObjectId: media.id, sourceName: input.name.slice(0, 300), focus: input.focus ?? [] })
  }

  async get(accountId: string, id: string): Promise<ReferenceRecord> {
    const record = await this.deps.repository.find(accountId, id)
    if (!record) throw notFound()
    return record
  }

  async view(accountId: string, id: string): Promise<EpisodeReference> { return publicReference(await this.get(accountId, id)) }

  /** The reference the episode works from: the newest one that is not failed, else the newest. */
  async current(accountId: string, episodeId: string): Promise<ReferenceRecord | undefined> {
    const list = await this.deps.repository.listForEpisode(accountId, episodeId)
    return list.find(record => record.status !== 'failed') ?? list[0]
  }

  async currentForProject(accountId: string, projectId: string): Promise<ReferenceRecord | undefined> {
    const list = await this.deps.repository.listForProject(accountId, projectId)
    return list.find(record => record.status !== 'failed') ?? list[0]
  }

  async list(accountId: string, episodeId: string): Promise<EpisodeReference[]> {
    return (await this.deps.repository.listForEpisode(accountId, episodeId)).map(publicReference)
  }

  async setUse(accountId: string, id: string, use: UpdateReferenceUse): Promise<ReferenceRecord> {
    const record = await this.get(accountId, id)
    // Only the reference's subjects are decided; graphics the edit added are never made.
    const castIds = new Set(record.breakdown?.cast.map(cast => cast.id) ?? [])
    const castMapping = use.castMapping?.filter(item => castIds.has(item.castId))
    const saved = await this.deps.repository.setUse(accountId, id, { ...use, ...(castMapping ? { castMapping } : {}) })
    if (!saved) throw notFound()
    return saved
  }

  async saveBreakdown(accountId: string, id: string, breakdown: ReferenceBreakdown, expectedVersion: number): Promise<ReferenceRecord> {
    const saved = await this.deps.repository.saveBreakdown(accountId, id, breakdown, expectedVersion)
    if (saved) return saved
    await this.get(accountId, id)
    throw new HttpError(409, 'REFERENCE_VERSION_CONFLICT', { fallbackMessage: 'The breakdown changed since it was loaded. Reload and try again.', messageKey: 'api_error_reference_version_conflict' })
  }

  /** A span of the sound track for transcription; the local copy must be prepared (see {@link withPrepared}). */
  async audioClip(prepared: PreparedReference, span: { start: number; end: number }): Promise<Uint8Array> {
    return audioClip(prepared.path, span.start, span.end, prepared.workDir)
  }

  async remove(accountId: string, id: string): Promise<void> {
    const removed = await this.deps.repository.delete(accountId, id)
    if (!removed) throw notFound()
    const derived = [...removed.cuts.flatMap(cut => cut.sheetMediaId ? [cut.sheetMediaId] : []), ...removed.overviewSheetIds, ...Object.values(removed.clips)]
    await Promise.all(derived.map(media => this.deps.media.discard(accountId, media).catch(() => undefined)))
  }

  /**
   * Runs `work` on a local copy of the source with its cuts and stills measured, under the process
   * gate. Measurements are kept on the record, so analysing again (or a retry after a crash) does
   * not measure again.
   */
  async withPrepared<T>(accountId: string, id: string, work: (prepared: PreparedReference) => Promise<T>, options: { signal?: AbortSignal; onStage?(stage: string, done: number, total: number): Promise<void> | void } = {}): Promise<T> {
    const source = (await this.get(accountId, id)).sourceMediaObjectId
    return this.#gate.run(() => this.#withWorkDir(accountId, source, async workDir => {
      let record = await this.get(accountId, id)
      const path = join(workDir, 'source')
      const body = await this.deps.media.readObjectStream(accountId, record.sourceMediaObjectId, this.deps.maxBytes)
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(path), ...(options.signal ? [{ signal: options.signal }] : []))
      const probe = record.probe && record.cuts.length ? record.probe as ReferenceProbe : await probeVideo(path)
      if (probe.durationSeconds > REFERENCE_MAX_SECONDS + 1) throw referenceTooLong()
      if (!record.cuts.length || !record.cuts.every(cut => cut.sheetMediaId || cut.sheetFailed)) {
        await options.onStage?.('cuts', 0, 1)
        const cuts = await detectCuts(path, probe.durationSeconds)
        const silence = probe.silence ?? (probe.hasAudio ? await detectSilence(path, probe.durationSeconds).catch(() => []) : [])
        const stored: StoredCut[] = []
        const plan = framePlan(cuts)
        for (const cut of cuts) {
          options.signal?.throwIfAborted()
          const sound = probe.hasAudio ? { soundShare: soundShare(silence, cut.start, cut.end) } : { soundShare: 0 }
          // A sheet that cannot be cut falls back to the piece's middle still, and then to none: the piece is
          // read from the overview and its neighbours instead of failing the whole analysis.
          let made: { sheet: Uint8Array; times: number[] } | undefined
          for (const attempt of [cut, { ...cut, hold: true }]) {
            try { made = { sheet: await (this.deps.stills?.shotSheet ?? shotSheet)(path, attempt, workDir, plan), times: sheetTimes(attempt, plan) }; break } catch (error) {
              options.signal?.throwIfAborted()
              appLogger.warn({ error, referenceId: id, piece: cut.index }, 'A reference sheet could not be made.')
            }
          }
          if (!made) { stored.push({ ...cut, sheetFailed: true, ...sound }); continue }
          const media = await this.storeImage(record, made.sheet, { shot: cut.index }, options.signal)
          stored.push({ ...cut, sheetMediaId: media.id, frameTimes: made.times, ...sound })
          if (stored.length % 8 === 0) await options.onStage?.('sheets', stored.length, cuts.length)
        }
        // The overview is a help to the summary, not a requirement: without it the summary reads the shots alone.
        const sheets = await (this.deps.stills?.overviewSheets ?? overviewSheets)(path, cuts, workDir).catch(error => {
          options.signal?.throwIfAborted()
          appLogger.warn({ error, referenceId: id }, 'The reference overview could not be made.')
          return [] as Uint8Array[]
        })
        const overview = await Promise.all(sheets.map((sheet, index) => this.storeImage(record, sheet, { overview: index + 1 }, options.signal)))
        // Stills of an earlier, interrupted measurement are replaced: drop them.
        const stale = [...record.cuts.flatMap(cut => cut.sheetMediaId ? [cut.sheetMediaId] : []), ...record.overviewSheetIds]
        record = (await this.deps.repository.update(accountId, id, { probe: { ...probe, ...(probe.hasAudio ? { silence: silence.slice(0, 2_000) } : {}) }, cuts: stored, overviewSheetIds: overview.map(media => media.id), segments: {} }))!
        await Promise.all(stale.map(media => this.deps.media.discard(accountId, media).catch(() => undefined)))
      }
      return work({ record, probe: (record.probe as ReferenceProbe | undefined) ?? probe, cuts: record.cuts, path, workDir })
    }), options.signal)
  }

  /** A span of the source for a video model to watch, as a URL it can read: inline when small, signed otherwise. */
  async proxyUrl(prepared: PreparedReference, span: { start: number; end: number }, quality: ProxyQuality, mode: 'inline' | 'signed' | 'auto', signal?: AbortSignal): Promise<{ url: string; bytes: number; inline: boolean; mediaObjectId?: string }> {
    const body = await proxyClip(prepared.path, span.start, span.end, quality, prepared.workDir, prepared.probe.hasAudio)
    if (mode === 'inline' || (mode === 'auto' && body.byteLength <= INLINE_VIDEO_BYTES)) {
      return { url: `data:video/mp4;base64,${Buffer.from(body).toString('base64')}`, bytes: body.byteLength, inline: true }
    }
    const media = await this.deps.media.createFromBuffer({ accountId: prepared.record.accountId, body, kind: 'video', mimeType: 'video/mp4', origin: 'system_generated',
      purpose: 'temporary', retention: 'temporary', parentMediaObjectId: prepared.record.sourceMediaObjectId, metadata: { referenceId: prepared.record.id, proxy: quality }, ...(signal ? { signal } : {}) })
    return { url: await this.deps.media.createReadUrl(prepared.record.accountId, media.id, { expiresInSeconds: 3_600 }), bytes: body.byteLength, inline: false, mediaObjectId: media.id }
  }

  /** A signed proxy exists only for the call that reads it: removed as soon as the call ends. */
  async releaseProxy(accountId: string, mediaObjectId: string | undefined): Promise<void> {
    if (mediaObjectId) await this.deps.media.discard(accountId, mediaObjectId).catch(() => undefined)
  }

  /**
   * A piece's stills for one analysis, cut from the prepared source at the analysis density. Never
   * stored: the stored sheet stays what the panel shows, and every analysis reads at today's density.
   */
  async analysisImages(prepared: PreparedReference, cut: ReferenceCut, plan: FramePlan, detail: ViewingDetail): Promise<Array<{ data: Uint8Array; times: number[] }>> {
    return (this.deps.stills?.analysisImages ?? analysisImages)(prepared.path, cut, prepared.workDir, plan, detail, { width: prepared.probe.width, height: prepared.probe.height })
  }

  /**
   * Stills of some reference shots at the given detail, cut from the source now, for a reader that
   * compares picture with picture (a shot review). Shots whose stills cannot be cut are left out.
   */
  async shotImages(accountId: string, id: string, shots: readonly number[], detail: ViewingDetail, signal?: AbortSignal): Promise<Array<{ shot: number; images: Array<{ data: Uint8Array; times: number[] }> }>> {
    if (!shots.length) return []
    return this.withPrepared(accountId, id, async prepared => {
      const plan = framePlan(prepared.cuts, ANALYSIS_FRAME_PLAN)
      const out: Array<{ shot: number; images: Array<{ data: Uint8Array; times: number[] }> }> = []
      for (const cut of prepared.cuts.filter(item => shots.includes(item.index))) {
        signal?.throwIfAborted()
        const images = await this.analysisImages(prepared, cut, plan, detail).catch(error => {
          appLogger.warn({ error, referenceId: id, piece: cut.index }, 'Reference stills for a review could not be cut.')
          return []
        })
        if (images.length) out.push({ shot: cut.index, images })
      }
      return out
    }, signal ? { signal } : {})
  }

  async readImage(accountId: string, mediaObjectId: string): Promise<Uint8Array> {
    return this.deps.media.readBody(accountId, mediaObjectId, 8 * 1024 * 1024)
  }

  async saveSegment(record: ReferenceRecord, key: string, result: SegmentResult, progress?: { done: number; total: number; stage: string }): Promise<void> {
    await this.deps.repository.saveSegment(record.accountId, record.id, key, result, progress)
  }

  /**
   * A clip of the reference spanning the given shots, for a video model to follow (a reference
   * video). Cut once and kept; only when the person allowed reference media.
   */
  async clipFor(accountId: string, id: string, shots: readonly number[], signal?: AbortSignal): Promise<{ mediaObjectId: string; seconds: number } | undefined> {
    const record = await this.get(accountId, id)
    if (!record.allowMediaReference || !shots.length) return undefined
    const covered = record.cuts.filter(cut => shots.includes(cut.index))
    if (!covered.length) return undefined
    const start = Math.min(...covered.map(cut => cut.start)), end = Math.max(...covered.map(cut => cut.end))
    const key = `${covered[0]!.index}-${covered[covered.length - 1]!.index}`
    const known = record.clips[key]
    if (known) return { mediaObjectId: known, seconds: end - start }
    return this.#gate.run(() => this.#withWorkDir(accountId, record.sourceMediaObjectId, async workDir => {
      const path = join(workDir, 'source')
      const body = await this.deps.media.readObjectStream(accountId, record.sourceMediaObjectId, this.deps.maxBytes)
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(path), ...(signal ? [{ signal }] : []))
      const clip = await referenceClip(path, start, end, workDir, Boolean((record.probe as ReferenceProbe | undefined)?.hasAudio))
      const media = await this.deps.media.createFromBuffer({ accountId, body: clip, kind: 'video', mimeType: 'video/mp4', origin: 'system_generated', purpose: 'preview',
        retention: 'project_scoped', parentMediaObjectId: record.sourceMediaObjectId, metadata: { referenceId: record.id, shots: key }, ...(signal ? { signal } : {}) })
      const kept = await this.deps.repository.saveClip(accountId, id, key, media.id)
      if (kept !== media.id) await this.deps.media.discard(accountId, media.id).catch(() => undefined)
      return { mediaObjectId: kept, seconds: end - start }
    }), signal)
  }

  /**
   * One still from the middle of each given reference shot, as image files another picture can be
   * made from (docs/design/agent-plaza/34 §5.3): cut once per shot and kept. Shots that cannot be
   * cut are left out.
   */
  async framesFor(accountId: string, id: string, shots: readonly number[], signal?: AbortSignal): Promise<Array<{ shot: number; mediaObjectId: string }>> {
    const record = await this.get(accountId, id)
    const wanted = record.cuts.filter(cut => shots.includes(cut.index))
    const known = wanted.flatMap(cut => record.clips[`frame-${cut.index}`] ? [{ shot: cut.index, mediaObjectId: record.clips[`frame-${cut.index}`]! }] : [])
    const missing = wanted.filter(cut => !record.clips[`frame-${cut.index}`])
    if (!missing.length) return known
    const made = await this.withPrepared(accountId, id, async prepared => {
      const out: Array<{ shot: number; mediaObjectId: string }> = []
      for (const cut of missing) {
        signal?.throwIfAborted()
        const times = sheetTimes(cut)
        try {
          const body = await referenceFrame(prepared.path, times[Math.floor(times.length / 2)]!, prepared.workDir)
          const media = await this.storeImage(record, body, { frame: cut.index }, signal)
          const kept = await this.deps.repository.saveClip(accountId, id, `frame-${cut.index}`, media.id)
          if (kept !== media.id) await this.deps.media.discard(accountId, media.id).catch(() => undefined)
          out.push({ shot: cut.index, mediaObjectId: kept })
        } catch (error) {
          signal?.throwIfAborted()
          appLogger.warn({ error, referenceId: id, piece: cut.index }, 'A reference frame could not be cut.')
        }
      }
      return out
    }, signal ? { signal } : {})
    return [...known, ...made].sort((a, b) => a.shot - b.shot)
  }

  /**
   * One sheet of stills across a whole video (a rendered shot), cut the way a reference piece is:
   * the image itself and when each still was taken. Nothing is stored; the caller shows it to a model.
   */
  async stillsOf(accountId: string, mediaObjectId: string, signal?: AbortSignal): Promise<{ sheet: Uint8Array; seconds: number; times: number[] }> {
    return this.#gate.run(() => this.#withWorkDir(accountId, mediaObjectId, async workDir => {
      const path = join(workDir, 'video')
      const body = await this.deps.media.readObjectStream(accountId, mediaObjectId, this.deps.maxBytes)
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(path), ...(signal ? [{ signal }] : []))
      const probe = await probeVideo(path)
      const whole = { index: 0, start: 0, end: Math.max(0.5, probe.durationSeconds) }
      return { sheet: await (this.deps.stills?.shotSheet ?? shotSheet)(path, whole, workDir), seconds: probe.durationSeconds, times: sheetTimes(whole) }
    }))
  }

  /**
   * Stills across a whole video (a rendered shot) at the given detail, the way a reference piece is
   * read for analysis, so a review can set picture beside picture. Nothing is stored.
   */
  async videoImages(accountId: string, mediaObjectId: string, detail: ViewingDetail, signal?: AbortSignal): Promise<{ seconds: number; images: Array<{ data: Uint8Array; times: number[] }> }> {
    return this.#gate.run(() => this.#withWorkDir(accountId, mediaObjectId, async workDir => {
      const path = join(workDir, 'video')
      const body = await this.deps.media.readObjectStream(accountId, mediaObjectId, this.deps.maxBytes)
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(path), ...(signal ? [{ signal }] : []))
      const probe = await probeVideo(path)
      const whole = { index: 0, start: 0, end: Math.max(0.5, probe.durationSeconds) }
      const images = await (this.deps.stills?.analysisImages ?? analysisImages)(path, whole, workDir, ANALYSIS_FRAME_PLAN, detail, { width: probe.width, height: probe.height })
      return { seconds: probe.durationSeconds, images }
    }))
  }

  private storeImage(record: ReferenceRecord, body: Uint8Array, metadata: Record<string, unknown>, signal?: AbortSignal): Promise<MediaObject> {
    return this.deps.media.createFromBuffer({ accountId: record.accountId, body, kind: 'image', mimeType: 'image/jpeg', origin: 'system_generated', purpose: 'preview',
      retention: 'project_scoped', parentMediaObjectId: record.sourceMediaObjectId, metadata: { referenceId: record.id, ...metadata }, ...(signal ? { signal } : {}) })
  }
}

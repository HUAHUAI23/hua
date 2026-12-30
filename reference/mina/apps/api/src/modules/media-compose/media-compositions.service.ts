import { createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { CreateMediaComposition, MediaComposition } from '@mina/contracts/modules/media/composition'

import type { MinaDbTransaction } from '../../db/client'
import { digest } from '../../lib/content-digest'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import { ProcessMemoryLimitError } from '../../lib/process/run-command'
import { memoryBudget, type MemoryBudget } from '../../lib/process/resources'
import { ScratchSpaceError, ScratchUnavailableError, scratchSpaceFrom, type ScratchSpace } from '../../lib/process/scratch'
import type { MediaObjectService } from '../media/media-object.service'
import { composeClips } from './compose-engine'
import { lockCompositionOwner, type CompositionRecord, type MediaCompositionsRepository } from './media-compositions.repository'

const createId = (): string => `media_composition_${crypto.randomUUID()}`
const toDto = ({ accountId: _accountId, workflowId: _workflowId, createdByUserId: _user, attemptCount: _attempt, ...item }: CompositionRecord): MediaComposition => item
const MiB = 1024 ** 2

export interface MediaCompositionLimits {
  /** Bytes of input one composition may read. */
  maxInputBytes: number
  /** Bytes the result may have. */
  maxOutputBytes: number
  /** One whole attempt: reading the clips, joining them and storing the result. */
  attemptTimeoutMs: number
  /** How long a lease lasts; a running attempt renews it, so only a lost worker lets it run out. */
  leaseMs: number
  heartbeatMs: number
  maxAttempts: number
  /** Slowest transfer still accepted, which sets each file's deadline from its size. */
  minTransferBytesPerSecond: number
  /** A transfer that receives nothing for this long has stalled. */
  transferIdleMs: number
  /** Threads one ffmpeg run may use. */
  ffmpegThreads: number
  /** Memory one ffmpeg run may hold; never more than the container can spare at the start. */
  maxProcessMemoryBytes: number
  /** No attempt starts while the container has less memory free than this. */
  minFreeMemoryBytes: number
  /** Scratch space reserved beyond the clips and the result. */
  diskReserveBytes: number
  /** Niceness of ffmpeg, so the API's own requests come first on a small CPU. */
  niceness: number
}

const DEFAULT_LIMITS: MediaCompositionLimits = {
  maxInputBytes: 1024 ** 3, maxOutputBytes: 1024 ** 3, attemptTimeoutMs: 20 * 60_000, leaseMs: 2 * 60_000, heartbeatMs: 20_000, maxAttempts: 2,
  minTransferBytesPerSecond: 256 * 1024, transferIdleMs: 60_000, ffmpegThreads: 2, maxProcessMemoryBytes: 768 * MiB,
  minFreeMemoryBytes: 512 * MiB, diskReserveBytes: 16 * MiB, niceness: 10,
}

/** Longest a composition can take over all its attempts, for callers that wait on one. */
export const compositionWorstCaseMs = (limits: Partial<MediaCompositionLimits> = {}): number => {
  const { attemptTimeoutMs, leaseMs, maxAttempts } = { ...DEFAULT_LIMITS, ...limits }
  return maxAttempts * (attemptTimeoutMs + leaseMs)
}

export type MediaCompositionObserver = (event: { id: string; accountId: string; ownerRef: string; status: 'succeeded' | 'failed' | 'cancelled' }) => void

/** Why an attempt failed: a code for the record and the agent, whether another attempt can help. */
export class CompositionFailure extends Error {
  override readonly name = 'CompositionFailure'
  constructor(readonly code: string, message: string, readonly retryable = true) { super(message) }
}

/** The attempt no longer owns its composition: it was cancelled, or another worker took it over. Nothing to record. */
class AttemptReleased extends Error {
  override readonly name = 'AttemptReleased'
}

const describeError = (error: unknown): string => {
  if (error instanceof Error) return `${error.name === 'Error' ? '' : `${error.name}: `}${error.message}`.slice(0, 600)
  return String(error).slice(0, 600)
}

/** The failure an error stands for, given the step it happened in. */
export const classifyFailure = (error: unknown, stage: string): CompositionFailure => {
  if (error instanceof CompositionFailure) return error
  if (error instanceof HttpError) return new CompositionFailure(error.code, describeError(error), false)
  if (error instanceof ProcessMemoryLimitError) return new CompositionFailure('MEDIA_COMPOSITION_OUT_OF_MEMORY', describeError(error))
  // More scratch space only comes from the deployment; another attempt would not find it.
  if (error instanceof ScratchSpaceError || error instanceof ScratchUnavailableError) return new CompositionFailure('MEDIA_COMPOSITION_NO_DISK', error.message, false)
  const code = stage.startsWith('downloading') || stage.startsWith('checking') ? 'MEDIA_COMPOSITION_DOWNLOAD_FAILED'
    : stage.startsWith('uploading') ? 'MEDIA_COMPOSITION_UPLOAD_FAILED'
      : stage.startsWith('composing') ? 'MEDIA_COMPOSITION_ENCODE_FAILED' : 'MEDIA_COMPOSITION_FAILED'
  return new CompositionFailure(code, describeError(error))
}

export interface MediaCompositionResources {
  memory(): Promise<MemoryBudget | undefined>
}

const systemResources: MediaCompositionResources = {
  memory: () => memoryBudget().catch(() => undefined),
}

/**
 * Compositions are queued rows worked off by the scheduler, one at a time per process: ffmpeg is
 * CPU work on the API host, so it is never started from a request. Every step has a deadline, a running
 * attempt keeps its lease alive, and a failure is recorded with the step it happened in. A process that
 * dies mid-way stops renewing; another worker then takes the row over and records that the worker was lost.
 */
export class MediaCompositionsService {
  #busy = false
  #active: { id: string; controller: AbortController } | undefined
  #lastResourceWarning = 0
  readonly #limits: MediaCompositionLimits
  readonly #logger: AppLogger
  readonly #resources: MediaCompositionResources
  readonly #scratch: ScratchSpace

  constructor(
    private readonly repository: MediaCompositionsRepository,
    private readonly media: Pick<MediaObjectService, 'getReadyMediaObject' | 'readObjectStream' | 'createFromFile'>,
    private readonly options: { limits?: Partial<MediaCompositionLimits>; observers?: readonly MediaCompositionObserver[]; logger?: AppLogger;
      resources?: MediaCompositionResources; scratch?: ScratchSpace } = {},
  ) {
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits }
    this.#logger = options.logger ?? appLogger
    this.#resources = options.resources ?? systemResources
    this.#scratch = options.scratch ?? scratchSpaceFrom({})
  }

  /** Validate each use, but charge disk space and download only once per immutable object. */
  private async sources(accountId: string, timeline: CompositionRecord['timeline']) {
    const videos = new Set(timeline.clips.map(clip => clip.mediaObjectId))
    const sources = new Map<string, number>()
    const durations = new Map<string, number>()
    let total = 0
    const audible = (timeline.audioRegions ?? []).filter(region => !region.mute)
    const needed = new Set([...videos, ...audible.map(region => region.mediaObjectId)])
    for (const id of new Set([...needed, ...(timeline.audioRegions ?? []).map(region => region.mediaObjectId)])) {
      const media = await this.media.getReadyMediaObject(accountId, id)
      if (media.kind !== 'video' && (videos.has(id) || media.kind !== 'audio')) {
        throw new HttpError(422, 'MEDIA_COMPOSITION_CLIP_INVALID', 'Invalid video or audio source.')
      }
      if (needed.has(id)) {
        sources.set(id, media.byteSize)
        if (media.durationSeconds) durations.set(id, media.durationSeconds * 1000)
        total += media.byteSize
      }
    }
    if (total > this.#limits.maxInputBytes) throw new HttpError(413, 'MEDIA_COMPOSITION_TOO_LARGE', { fallbackMessage: 'These clips are too large to join in one pass.', messageKey: 'api_error_media_composition_too_large' })
    // A repeated clip costs one download but each occurrence adds frames to the output.
    const outputBytes = timeline.clips.reduce((bytes, clip) => {
      const duration = durations.get(clip.mediaObjectId)
      const length = (clip.trimEndMs ?? duration ?? 0) - (clip.trimStartMs ?? 0)
      const fraction = duration ? Math.max(0, Math.min(1, length / duration)) : 1
      return bytes + Math.max(sources.get(clip.mediaObjectId)! * fraction, Math.max(0, length) * 192)
    }, 0)
    return { sources, total, audible, outputBytes: Math.min(outputBytes, this.#limits.maxOutputBytes) }
  }

  private async prepareInput(accountId: string, userId: string | undefined, input: CreateMediaComposition) {
    await this.sources(accountId, input.timeline)
    return {
      id: createId(), accountId, ownerRef: input.ownerRef, timeline: input.timeline, ...(userId ? { userId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}), ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
    }
  }

  async create(accountId: string, userId: string | undefined, input: CreateMediaComposition): Promise<MediaComposition> {
    const { record } = await this.repository.create(await this.prepareInput(accountId, userId, input))
    return toDto(record)
  }

  /** All media lookup and size checks happen before the caller's short admission transaction. */
  async prepare(accountId: string, userId: string | undefined, input: CreateMediaComposition) {
    const prepared = await this.prepareInput(accountId, userId, structuredClone(input))
    return async (tx: MinaDbTransaction, clientRequestId: string, validate: (tx: MinaDbTransaction) => Promise<boolean>) => {
      if (!this.repository.insert || !clientRequestId) throw new Error('Atomic composition admission unavailable.')
      await lockCompositionOwner(tx, accountId, prepared.ownerRef)
      if (!await validate(tx)) throw new HttpError(409, 'MEDIA_COMPOSITION_INPUT_CHANGED', 'The selected clips have changed.')
      const { record } = await this.repository.insert({ ...prepared, clientRequestId }, tx)
      if (record.ownerRef !== prepared.ownerRef || record.workflowId !== prepared.workflowId || digest(record.timeline) !== digest(prepared.timeline)) {
        throw new HttpError(409, 'MEDIA_COMPOSITION_INPUT_CHANGED', 'This request refers to a different edit.')
      }
      return toDto(record)
    }
  }

  async get(accountId: string, id: string): Promise<MediaComposition> {
    const record = await this.repository.find(accountId, id)
    if (!record) throw new HttpError(404, 'MEDIA_COMPOSITION_NOT_FOUND', { fallbackMessage: 'Composition not found.', messageKey: 'api_error_media_composition_not_found' })
    return toDto(record)
  }

  /** State of one composition whoever owns it; for trusted callers that already hold its id. */
  async status(id: string): Promise<MediaComposition['status'] | undefined> { return (await this.repository.findById(id))?.status }

  async findByRequestId(accountId: string, requestId: string): Promise<string | undefined> {
    return (await this.repository.findByClientRequestId(accountId, requestId))?.id
  }

  async list(accountId: string, ownerRef: string, limit: number): Promise<MediaComposition[]> {
    return (await this.repository.listForOwner(accountId, ownerRef, limit)).map(toDto)
  }

  async cancel(accountId: string, id: string): Promise<MediaComposition> {
    const cancelled = await this.repository.cancel(accountId, id)
    if (cancelled) {
      if (this.#active?.id === id) this.#active.controller.abort(new AttemptReleased('The composition was cancelled.'))
      this.notify(cancelled, 'cancelled')
    }
    return this.get(accountId, id)
  }

  /** Scheduler phase: works off one composition if this process is free and has the memory for it. */
  async advance(): Promise<void> {
    if (this.#busy) return
    this.#busy = true
    try {
      const memory = await this.#resources.memory()
      if (memory && memory.availableBytes < this.#limits.minFreeMemoryBytes) {
        this.#warnResources(memory)
        return
      }
      const outcome = await this.repository.claim({ now: new Date(), leaseMs: this.#limits.leaseMs, maxAttempts: this.#limits.maxAttempts })
      const taken = outcome.claimed ?? outcome.failed
      if (outcome.lostAttempt !== undefined && taken) {
        this.#logger.warn({ compositionId: taken.id, lostAttempt: outcome.lostAttempt }, 'Media composition attempt lost its worker; another worker took the composition over.')
      }
      if (outcome.failed) {
        this.#logger.error({ compositionId: outcome.failed.id, errorCode: outcome.failed.errorCode }, 'Media composition failed: no attempts left.')
        this.notify(outcome.failed, 'failed')
      }
      if (outcome.claimed) await this.#runBounded(outcome.claimed, memory)
    } finally { this.#busy = false }
  }

  #warnResources(memory: MemoryBudget): void {
    const now = Date.now()
    if (now - this.#lastResourceWarning < 5 * 60_000) return
    this.#lastResourceWarning = now
    this.#logger.warn({ availableMiB: Math.round(memory.availableBytes / MiB), limitMiB: Math.round(memory.limitBytes / MiB), source: memory.source },
      'Media compositions wait: the container has too little memory free to start one.')
  }

  /** An attempt that ignores its own deadline (an await that cannot be aborted) still frees this worker. */
  async #runBounded(record: CompositionRecord, memory: MemoryBudget | undefined): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const abandoned = new Promise<'abandoned'>(resolve => { timer = setTimeout(() => resolve('abandoned'), this.#limits.attemptTimeoutMs + Math.min(60_000, this.#limits.leaseMs)) })
    try {
      const outcome = await Promise.race([this.run(record, memory).then(() => 'done' as const), abandoned])
      if (outcome === 'abandoned') {
        this.#logger.error({ compositionId: record.id, attempt: record.attemptCount }, 'Media composition attempt did not stop after its deadline; this worker moves on without it.')
      }
    } finally { clearTimeout(timer) }
  }

  private async run(record: CompositionRecord, memory: MemoryBudget | undefined): Promise<void> {
    const limits = this.#limits
    const attempt = record.attemptCount
    const log = { compositionId: record.id, attempt }
    const controller = new AbortController()
    const started = Date.now()
    let stage = 'starting'
    const enter = (next: string) => {
      stage = next
      this.#logger.info({ ...log, stage }, 'Media composition step.')
    }
    this.#active = { id: record.id, controller }
    const heartbeat = setInterval(() => {
      void this.repository.renew(record.id, attempt, new Date(Date.now() + limits.leaseMs)).then(owned => {
        if (!owned) controller.abort(new AttemptReleased('The composition was cancelled or taken over.'))
      }, error => this.#logger.warn({ ...log, error }, 'Media composition lease could not be renewed.'))
    }, limits.heartbeatMs)
    const deadline = setTimeout(() => {
      // Past the deadline the lease is no longer renewed, so even a stuck attempt lets another worker take over.
      clearInterval(heartbeat)
      controller.abort(new CompositionFailure('MEDIA_COMPOSITION_TIMED_OUT', `the attempt passed its ${Math.round(limits.attemptTimeoutMs / 60_000)}-minute limit`))
    }, limits.attemptTimeoutMs)
    try {
      enter('checking clips')
      const { sources, total: inputBytes, audible, outputBytes } = await this.sources(record.accountId, record.timeline)
      // The clips and the result side by side (encoded parts replace the clips one by one), with room to spare.
      const reserve = Math.ceil(inputBytes + 1.5 * Math.max(inputBytes, outputBytes)) + limits.diskReserveBytes
      await this.#scratch.use('mina-compose-', reserve, async dir => {
        const stopWatch = dir.watch(used => controller.abort(new CompositionFailure('MEDIA_COMPOSITION_NO_DISK',
          `the work files reached ${Math.round(used / MiB)} MiB, over the ${Math.round(reserve / MiB)} MiB reserved for them`, false)))
        try {
          const paths = new Map<string, string>()
          for (const [id, size] of sources) {
            enter(`downloading clip ${paths.size + 1}/${sources.size}`)
            const path = join(dir.path, `source-${paths.size}.media`)
            await this.#download(record.accountId, id, size, path, controller.signal)
            paths.set(id, path)
          }
          const layers = audible.map(region => ({ ...region, path: paths.get(region.mediaObjectId)! }))
          const inputs = []
          for (const clip of record.timeline.clips) {
            const path = paths.get(clip.mediaObjectId)!
            inputs.push({ path, ...(clip.audio ? { audio: clip.audio } : {}), ...(clip.trimStartMs !== undefined ? { trimStartMs: clip.trimStartMs } : {}), ...(clip.trimEndMs !== undefined ? { trimEndMs: clip.trimEndMs } : {}),
              ...(clip.reframe ? { reframe: clip.reframe } : {}), ...(clip.speed !== undefined ? { speed: clip.speed } : {}), ...(clip.holdMs !== undefined ? { holdMs: clip.holdMs } : {}),
              ...(clip.audioShiftMs !== undefined ? { audioShiftMs: clip.audioShiftMs } : {}), ...(clip.dissolveMs !== undefined ? { dissolveMs: clip.dissolveMs } : {}) })
          }
          const output = join(dir.path, 'output.mp4')
          const maxRssBytes = Math.max(256 * MiB, Math.min(limits.maxProcessMemoryBytes, memory ? memory.availableBytes - 256 * MiB : limits.maxProcessMemoryBytes))
          enter('composing')
          const result = await composeClips(inputs, output, {
            layers, workDir: dir.path, ...(record.timeline.sourceEdit ? { advanced: true } : {}), ...(record.timeline.audioCrossfadeMs !== undefined ? { audioCrossfadeMs: record.timeline.audioCrossfadeMs } : {}), signal: controller.signal, threads: limits.ffmpegThreads, maxRssBytes, niceness: limits.niceness, removeInputs: true,
            onStage: step => enter(`composing: ${step}`),
          })
          const { size } = await stat(output)
          if (size > limits.maxOutputBytes) throw new CompositionFailure('MEDIA_COMPOSITION_TOO_LARGE', `the result has ${Math.round(size / MiB)} MiB, over the limit`, false)
          enter('uploading')
          const stored = await this.media.createFromFile({
            accountId: record.accountId, path: output, byteSize: size, kind: 'video', mimeType: 'video/mp4', origin: 'system_generated',
            purpose: 'task_output', retention: 'project_scoped', signal: controller.signal, width: result.width, height: result.height,
            durationSeconds: result.durationMs / 1000, requestTimeoutMs: this.#transferDeadlineMs(8 * MiB),
            ...(record.createdByUserId ? { createdByUserId: record.createdByUserId } : {}), ...(record.workflowId ? { workflowId: record.workflowId } : {}),
            metadata: { compositionId: record.id, ownerRef: record.ownerRef, clips: record.timeline.clips.length, method: result.method, ...(record.timeline.sourceEdit ? { sourceEdit: record.timeline.sourceEdit } : {}) },
          })
          enter('saving')
          const finished = await this.repository.finish(record.id, attempt, { status: 'succeeded', method: result.method, outputMediaObjectId: stored.id, durationMs: result.durationMs })
          this.#logger.info({ ...log, method: result.method, clips: inputs.length, inputMiB: Math.round(inputBytes / MiB), outputMiB: Math.round(size / MiB),
            wallMs: Date.now() - started, ...(result.peakRssBytes ? { ffmpegPeakMiB: Math.round(result.peakRssBytes / MiB) } : {}) }, 'Media composition finished.')
          if (finished) this.notify(finished, 'succeeded')
          else this.#logger.warn(log, 'Media composition finished after this attempt lost the composition; the result was not recorded.')
        } finally { stopWatch() }
      })
    } catch (error) {
      const reason = controller.signal.aborted ? controller.signal.reason : error
      if (reason instanceof AttemptReleased) {
        this.#logger.warn({ ...log, stage }, `Media composition attempt stopped: ${reason.message}`)
        return
      }
      const failure = classifyFailure(reason, stage)
      const line = `[${failure.code}] attempt ${attempt} failed while ${stage}: ${failure.message}`
      this.#logger.error({ ...log, stage, errorCode: failure.code, error: reason, wallMs: Date.now() - started }, 'Media composition failed.')
      try {
        if (failure.retryable && attempt < limits.maxAttempts) {
          if (!await this.repository.requeue(record.id, attempt, line)) this.#logger.warn({ ...log, line }, 'Media composition failure was not recorded: the attempt no longer owns it.')
          return
        }
        const finished = await this.repository.finish(record.id, attempt, { status: 'failed', errorCode: failure.code, errorDebugMessage: line })
        if (finished) this.notify(finished, 'failed')
        else this.#logger.warn({ ...log, line }, 'Media composition failure was not recorded: the attempt no longer owns it.')
      } catch (recordError) {
        this.#logger.error({ ...log, error: recordError, line }, 'Media composition failure could not be recorded.')
      }
    } finally {
      clearTimeout(deadline)
      clearInterval(heartbeat)
      if (this.#active?.controller === controller) this.#active = undefined
    }
  }

  /** Time one transfer of this size may take at the slowest acceptable rate. */
  #transferDeadlineMs(bytes: number): number {
    return 30_000 + Math.ceil(bytes / this.#limits.minTransferBytesPerSecond) * 1000
  }

  /** One clip to disk, failing when it stalls or falls below the slowest acceptable rate. */
  async #download(accountId: string, mediaObjectId: string, byteSize: number, path: string, parent: AbortSignal): Promise<void> {
    const step = new AbortController()
    const forward = () => step.abort(parent.reason)
    if (parent.aborted) forward()
    else parent.addEventListener('abort', forward, { once: true })
    const timeoutMs = this.#transferDeadlineMs(byteSize)
    const total = setTimeout(() => step.abort(new CompositionFailure('MEDIA_COMPOSITION_DOWNLOAD_FAILED', `the clip did not arrive within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)
    let idle: ReturnType<typeof setTimeout> | undefined
    const stalled = () => step.abort(new CompositionFailure('MEDIA_COMPOSITION_DOWNLOAD_FAILED', `no data for ${Math.round(this.#limits.transferIdleMs / 1000)} s`))
    const watch = () => { clearTimeout(idle); idle = setTimeout(stalled, this.#limits.transferIdleMs) }
    try {
      watch()
      const body = await this.media.readObjectStream(accountId, mediaObjectId, byteSize, step.signal)
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), new Transform({
        transform(chunk, _encoding, done) { watch(); done(null, chunk) },
      }), createWriteStream(path), { signal: step.signal })
    } catch (error) {
      throw step.signal.aborted && step.signal.reason instanceof Error ? step.signal.reason : error
    } finally {
      clearTimeout(total)
      clearTimeout(idle)
      parent.removeEventListener('abort', forward)
    }
  }

  private notify(record: CompositionRecord, status: 'succeeded' | 'failed' | 'cancelled'): void {
    for (const observer of this.options.observers ?? []) {
      try { observer({ id: record.id, accountId: record.accountId, ownerRef: record.ownerRef, status }) } catch { /* An observer never affects the composition. */ }
    }
  }
}

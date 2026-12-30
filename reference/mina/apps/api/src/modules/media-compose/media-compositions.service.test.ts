import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CompositionTimeline } from '@mina/contracts/modules/media/composition'

import type { AppLogger } from '../../lib/logger/logger'
import type { MemoryBudget } from '../../lib/process/resources'
import { ScratchSpace } from '../../lib/process/scratch'
import type { MediaObject } from '../media/media-object'
import type { ClaimOutcome, CompositionRecord, MediaCompositionsRepository } from './media-compositions.repository'
import { WORKER_LOST } from './media-compositions.repository'
import { MediaCompositionsService, compositionWorstCaseMs, type MediaCompositionLimits } from './media-compositions.service'

const MiB = 1024 ** 2

/** The repository's claim, lease and ownership rules, in memory. */
class MemoryRepository implements MediaCompositionsRepository {
  rows = new Map<string, CompositionRecord & { leaseUntil?: number; debug: string[] }>()
  renewals = 0
  renewOwned = true

  add(id: string, clips: CompositionTimeline['clips']): void {
    this.rows.set(id, { id, accountId: 'a1', ownerRef: 'episode:1', status: 'queued', timeline: { clips }, attemptCount: 0, createdAt: new Date().toISOString(), debug: [] })
  }

  async create(): Promise<never> { throw new Error('unused') }
  async find(_accountId: string, id: string) { return this.rows.get(id) }
  async findByClientRequestId() { return undefined }
  async findById(id: string) { return this.rows.get(id) }
  async listForOwner() { return [...this.rows.values()] }

  async claim(input: { now: Date; leaseMs: number; maxAttempts: number }): Promise<ClaimOutcome> {
    const row = [...this.rows.values()].find(item => item.status === 'queued' || item.status === 'running' && (item.leaseUntil ?? 0) < input.now.getTime())
    if (!row) return {}
    const lostAttempt = row.status === 'running' ? row.attemptCount : undefined
    if (lostAttempt !== undefined) row.debug.push(`[${WORKER_LOST}] attempt ${lostAttempt}`)
    if (row.attemptCount >= input.maxAttempts) {
      Object.assign(row, { status: 'failed', errorCode: lostAttempt !== undefined ? WORKER_LOST : 'MEDIA_COMPOSITION_FAILED', leaseUntil: undefined })
      return { failed: row, ...(lostAttempt !== undefined ? { lostAttempt } : {}) }
    }
    Object.assign(row, { status: 'running', attemptCount: row.attemptCount + 1, leaseUntil: input.now.getTime() + input.leaseMs })
    return { claimed: { ...row }, ...(lostAttempt !== undefined ? { lostAttempt } : {}) }
  }

  async renew(id: string, attempt: number, leaseUntil: Date) {
    const row = this.rows.get(id)
    if (!row || row.status !== 'running' || row.attemptCount !== attempt || !this.renewOwned) return false
    this.renewals += 1
    row.leaseUntil = leaseUntil.getTime()
    return true
  }

  async finish(id: string, attempt: number, input: Parameters<MediaCompositionsRepository['finish']>[2]) {
    const row = this.rows.get(id)
    if (!row || row.status !== 'running' || row.attemptCount !== attempt) return undefined
    if (input.errorDebugMessage) row.debug.push(input.errorDebugMessage)
    Object.assign(row, { status: input.status, leaseUntil: undefined, ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.method ? { method: input.method } : {}), ...(input.outputMediaObjectId ? { outputMediaObjectId: input.outputMediaObjectId } : {}) })
    return { ...row }
  }

  async requeue(id: string, attempt: number, line: string) {
    const row = this.rows.get(id)
    if (!row || row.status !== 'running' || row.attemptCount !== attempt) return false
    row.debug.push(line)
    Object.assign(row, { status: 'queued', leaseUntil: undefined })
    return true
  }

  async cancel(_accountId: string, id: string) {
    const row = this.rows.get(id)
    if (!row || !['queued', 'running'].includes(row.status)) return undefined
    row.status = 'cancelled'
    return { ...row }
  }
}

const silentLogger = (): AppLogger & { lines: { level: string; msg: string; data: Record<string, unknown> }[] } => {
  const lines: { level: string; msg: string; data: Record<string, unknown> }[] = []
  const at = (level: string) => (data: Record<string, unknown> | string, msg?: string) => {
    lines.push(typeof data === 'string' ? { level, msg: data, data: {} } : { level, msg: msg ?? '', data })
  }
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug'), fatal: at('fatal'), trace: at('trace'), child: () => silentLogger() } as never
}

const plenty: MemoryBudget = { limitBytes: 2048 * MiB, usedBytes: 512 * MiB, availableBytes: 1536 * MiB, source: 'cgroup-v2' }

/** A stream that opens and then never sends a byte, and (optionally) ignores being told to stop. */
const silentStream = (): ReadableStream<Uint8Array> => new ReadableStream({ start() { /* never enqueues */ } })

const setup = (input: {
  stream?: (signal?: AbortSignal) => Promise<ReadableStream<Uint8Array>>
  limits?: Partial<MediaCompositionLimits>
  memory?: MemoryBudget
  scratchLimit?: number
  file?: string
} = {}) => {
  const repository = new MemoryRepository()
  const logger = silentLogger()
  const stored: { path: string; byteSize: number; width?: number }[] = []
  const settled: string[] = []
  const service = new MediaCompositionsService(repository, {
    getReadyMediaObject: async (_accountId: string, id: string) => ({ id, kind: 'video', byteSize: input.file ? readFileSync(input.file).byteLength : 4 * MiB }) as MediaObject,
    readObjectStream: async (_accountId: string, _id: string, _max: number, signal?: AbortSignal) =>
      input.stream ? input.stream(signal) : new Blob([readFileSync(input.file!)]).stream(),
    createFromFile: async file => { stored.push({ path: file.path, byteSize: file.byteSize, ...(file.width ? { width: file.width } : {}) }); return { id: 'media_out' } as MediaObject },
  }, {
    logger, observers: [event => settled.push(`${event.id}:${event.status}`)],
    limits: { heartbeatMs: 20, leaseMs: 200, transferIdleMs: 60_000, attemptTimeoutMs: 60_000, ...input.limits },
    resources: { memory: async () => input.memory ?? plenty },
    scratch: new ScratchSpace(tmpdir(), input.scratchLimit ?? 1024 * MiB, true),
  })
  return { repository, logger, service, stored, settled }
}

describe('media composition attempts', () => {
  test('a clip download that stalls fails with the step it stalled in, is retried once, then fails for good', async () => {
    const { repository, service, settled, logger } = setup({ stream: async () => silentStream(), limits: { transferIdleMs: 40 } })
    repository.add('c1', [{ mediaObjectId: 'm1' }, { mediaObjectId: 'm2' }])
    await service.advance()
    const row = repository.rows.get('c1')!
    expect(row.status).toBe('queued')
    expect(row.debug[0]).toMatch(/^\[MEDIA_COMPOSITION_DOWNLOAD_FAILED\] attempt 1 failed while downloading clip 1\/2: .*no data for 0 s/)
    await service.advance()
    expect(row.status).toBe('failed')
    expect(row.errorCode).toBe('MEDIA_COMPOSITION_DOWNLOAD_FAILED')
    expect(row.debug).toHaveLength(2)
    expect(settled).toEqual(['c1:failed'])
    expect(logger.lines.some(line => line.level === 'error' && line.msg === 'Media composition failed.' && line.data.stage === 'downloading clip 1/2')).toBe(true)
  })

  test('the whole attempt has a deadline, and the lease is kept alive until then', async () => {
    const { repository, service } = setup({ stream: async () => silentStream(), limits: { attemptTimeoutMs: 150, maxAttempts: 1 } })
    repository.add('c2', [{ mediaObjectId: 'm1' }])
    await service.advance()
    const row = repository.rows.get('c2')!
    expect(row.status).toBe('failed')
    expect(row.errorCode).toBe('MEDIA_COMPOSITION_TIMED_OUT')
    expect(row.debug[0]).toContain('while downloading clip 1/1')
    expect(repository.renewals).toBeGreaterThan(0)
  })

  test('an attempt that cannot be stopped still frees the worker, and stops renewing so another can take over', async () => {
    const { repository, service, logger } = setup({ stream: () => new Promise(() => {}), limits: { attemptTimeoutMs: 100, leaseMs: 100, maxAttempts: 1 } })
    repository.add('c3', [{ mediaObjectId: 'm1' }])
    const started = Date.now()
    await service.advance()
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(logger.lines.some(line => line.msg.includes('did not stop after its deadline'))).toBe(true)
    const renewals = repository.renewals
    await Bun.sleep(120)
    expect(repository.renewals).toBe(renewals)
    // The lease ran out: the next claim records the lost worker and, out of attempts, fails the composition.
    await service.advance()
    expect(repository.rows.get('c3')).toMatchObject({ status: 'failed', errorCode: WORKER_LOST })
  })

  test('nothing starts while the container is short of memory, or without the scratch space it needs', async () => {
    const low = setup({ memory: { ...plenty, availableBytes: 100 * MiB } })
    low.repository.add('c4', [{ mediaObjectId: 'm1' }])
    await low.service.advance()
    expect(low.repository.rows.get('c4')!.status).toBe('queued')
    expect(low.logger.lines.some(line => line.level === 'warn' && line.msg.includes('too little memory'))).toBe(true)

    // Not retried: more space only comes from the deployment.
    const disk = setup({ scratchLimit: 10 * MiB })
    disk.repository.add('c5', [{ mediaObjectId: 'm1' }])
    await disk.service.advance()
    expect(disk.repository.rows.get('c5')).toMatchObject({ status: 'failed', errorCode: 'MEDIA_COMPOSITION_NO_DISK' })
    expect(disk.repository.rows.get('c5')!.debug[0]).toContain('MiB of scratch space')
  })

  test('an attempt whose lease is no longer its own stops without recording anything', async () => {
    const { repository, service, settled } = setup({ stream: async () => silentStream(), limits: { maxAttempts: 1 } })
    repository.add('c6', [{ mediaObjectId: 'm1' }])
    repository.renewOwned = false
    await service.advance()
    expect(repository.rows.get('c6')).toMatchObject({ status: 'running', debug: [] })
    expect(settled).toEqual([])
  })

  test('the longest wait covers every attempt and its lease', () => {
    expect(compositionWorstCaseMs()).toBe(2 * (20 + 2) * 60_000)
  })
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0

describe.skipIf(!hasFfmpeg)('media composition with ffmpeg', () => {
  let dir = ''
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mina-composition-service-'))
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'a.mp4')])
    if (result.status !== 0) throw new Error(String(result.stderr))
  })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

  test('split audio, repeated clips and muted layers share storage without changing the cut', async () => {
    const file = join(dir, 'a.mp4')
    let downloads = 0
    const { repository, service } = setup({ file, limits: { maxInputBytes: readFileSync(file).length },
      stream: async () => { downloads++; return new Blob([readFileSync(file)]).stream() } })
    repository.add('shared', [{ mediaObjectId: 'm' }, { mediaObjectId: 'm' }])
    const row = repository.rows.get('shared')!
    row.timeline.audioRegions = [false, false, true].map((mute, index) => ({
      id: String(index), trackId: 'a', mediaObjectId: mute ? 'silent' : 'm', mute, gainDb: 0,
      sourceInMs: 0, sourceOutMs: 400, startMs: index * 500, fadeInMs: 0, fadeOutMs: 0,
    }))
    await service.prepare('a1', undefined, { ownerRef: row.ownerRef, timeline: row.timeline })
    await service.advance()
    expect(repository.rows.get('shared')?.status).toBe('succeeded')
    expect(downloads).toBe(1)
  }, 60_000)

  test('clips are read, joined and stored from disk, and each step is logged', async () => {
    const { repository, service, stored, settled, logger } = setup({ file: join(dir, 'a.mp4') })
    repository.add('c7', [{ mediaObjectId: 'm1' }, { mediaObjectId: 'm2' }])
    await service.advance()
    expect(repository.rows.get('c7')).toMatchObject({ status: 'succeeded', method: 'copy', outputMediaObjectId: 'media_out' })
    expect(stored[0]!.byteSize).toBeGreaterThan(0)
    expect(stored[0]!.width).toBe(320)
    expect(settled).toEqual(['c7:succeeded'])
    const steps = logger.lines.filter(line => line.msg === 'Media composition step.').map(line => line.data.stage)
    expect(steps).toEqual(['checking clips', 'downloading clip 1/2', 'downloading clip 2/2', 'composing', 'composing: reading clips', 'composing: joining by copy', 'uploading', 'saving'])
  }, 60_000)
})

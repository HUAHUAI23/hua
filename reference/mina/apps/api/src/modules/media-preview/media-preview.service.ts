import { createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { and, eq, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { mediaObjects } from '../../db/schema'
import { appLogger } from '../../lib/logger/logger'
import { runBoundedCommand } from '../../lib/process/run-command'
import type { ScratchSpace } from '../../lib/process/scratch'
import type { MediaObjectService } from '../media/media-object.service'
import { probeClip } from '../media-compose/compose-engine'
import type { OperationGuard } from '../security/operation-guard'
import { MEDIA_LEASE_MS, MediaJobsRepository, type MediaJob } from './media-jobs.repository'

export const PREVIEW_SPEC = 'edit-v1'
const MAX_SOURCE_BYTES = 512 * 1024 ** 2

/** One bounded worker per process. Durable leases allow other replicas to resume abandoned work. */
export class MediaPreviewService {
  private running = false
  private readonly jobs: MediaJobsRepository
  constructor(private readonly deps: { db: MinaDbClient; media: MediaObjectService; scratch: ScratchSpace; guard: Pick<OperationGuard, 'assertActorAllowed'> }) {
    this.jobs = new MediaJobsRepository(deps.db)
  }

  async ensure(accountId: string, userId: string, workflowId: string, ids: string[]) {
    // Bulk callers already authorized these ready takes. Queue insertion does no encoding or download.
    for (const mediaObjectId of new Set(ids)) await this.jobs.enqueue({ accountId, mediaObjectId, userId, workflowId, key: `${accountId}:${mediaObjectId}:${PREVIEW_SPEC}`, kind: 'preview' })
  }

  async advance() {
    if (this.running) return
    this.running = true
    try {
      const job = await this.jobs.claim('preview')
      if (job) await this.run(job)
    } finally { this.running = false }
  }

  /** Probe only missing metadata, with a bounded internal read. Persist it for every future caller. */
  async duration(accountId: string, id: string): Promise<number> {
    const source = await this.deps.media.getReadyMediaObject(accountId, id)
    if (source.durationSeconds) return Math.round(source.durationSeconds * 1000)
    return this.source(accountId, id, async (path, signal) => {
      const measured = await probeClip(path, signal)
      await this.metadata(accountId, id, measured.durationMs, measured.frameRate)
      return measured.durationMs
    })
  }

  private async metadata(accountId: string, id: string, durationMs: number, frameRate: string) {
    const [numerator, denominator = 1] = frameRate.split('/').map(Number)
    const fps = (numerator ?? 30) / (denominator || 1)
    await this.deps.db.update(mediaObjects).set({ durationSeconds: String(durationMs / 1000), metadata: sql`coalesce(${mediaObjects.metadata}, '{}'::jsonb) || ${JSON.stringify({ fps })}::jsonb`, updatedAt: new Date() })
      .where(and(eq(mediaObjects.id, id), eq(mediaObjects.accountId, accountId)))
  }

  private async source<T>(accountId: string, id: string, run: (path: string, signal: AbortSignal, dir: string) => Promise<T>, outerSignal?: AbortSignal) {
    const source = await this.deps.media.getReadyMediaObject(accountId, id)
    if (source.kind !== 'video' || source.byteSize > MAX_SOURCE_BYTES) throw new Error('This material cannot be prepared for preview.')
    return this.deps.scratch.use('mina-preview-', Math.min(MAX_SOURCE_BYTES, source.byteSize) + 96 * 1024 ** 2, async dir => {
      const controller = new AbortController(), signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000), ...(outerSignal ? [outerSignal] : [])])
      const stop = dir.watch(() => controller.abort(new Error('The preview exceeded its scratch reservation.')))
      try {
        const path = join(dir.path, 'source')
        await pipeline(Readable.fromWeb(await this.deps.media.readObjectStream(accountId, id, MAX_SOURCE_BYTES, signal) as never), createWriteStream(path), { signal })
        return await run(path, signal, dir.path)
      } finally { stop() }
    })
  }

  private async run(job: MediaJob) {
    const controller = new AbortController(), created: string[] = [], started = Date.now()
    let renewing = false
    const heartbeat = setInterval(() => {
      if (renewing) return
      renewing = true
      void this.jobs.renew(job).then(ok => { if (!ok) controller.abort(new Error('Preview cancelled or lease lost.')) })
        .catch(error => controller.abort(error)).finally(() => { renewing = false })
    }, MEDIA_LEASE_MS / 3)
    heartbeat.unref()
    try {
      if (job.attempt > 3 || !job.mediaObjectId) throw new Error('The preview could not finish after three attempts.')
      const existing = await this.deps.db.select({ id: mediaObjects.id, metadata: mediaObjects.metadata }).from(mediaObjects).where(and(eq(mediaObjects.parentMediaObjectId, job.mediaObjectId), eq(mediaObjects.accountId, job.accountId), eq(mediaObjects.status, 'ready'), sql`${mediaObjects.deletedAt} is null`, sql`${mediaObjects.metadata}->>'previewSpec'=${PREVIEW_SPEC}`))
      const previewKinds = new Set(existing.map(row => row.metadata?.previewKind).filter((kind): kind is string => typeof kind === 'string'))
      if (previewKinds.has('proxy') && previewKinds.has('sprite')) { await this.jobs.finish(job); return }
      // A previous worker may have published only one child before losing its
      // lease. Remove that incomplete set before creating a fresh pair so the
      // parent never accumulates stale previews or ambiguous “latest” rows.
      for (const preview of existing) await this.deps.media.discard(job.accountId, preview.id)
      const bytes = await this.source(job.accountId, job.mediaObjectId, async (path, signal, dir) => {
        const probe = await probeClip(path, signal)
        await this.metadata(job.accountId, job.mediaObjectId!, probe.durationMs, probe.frameRate)
        const seconds = probe.durationMs / 1000
        // A single sprite is bounded even for a long clip, preserving 160px frames and its time index.
        const frames = Math.min(600, Math.max(1, Math.ceil(seconds))), intervalMs = Math.max(1000, Math.ceil(probe.durationMs / frames))
        const columns = Math.min(10, frames), rows = Math.ceil(frames / columns)
        const width = Number.isFinite(probe.width) && probe.width > 0 ? probe.width : 16
        const height = Number.isFinite(probe.height) && probe.height > 0 ? probe.height : 9
        const thumbHeight = Math.max(2, Math.round(160 * height / width / 2) * 2)
        const proxy = join(dir, 'proxy.mp4'), sprite = join(dir, 'sprite.jpg')
        const limits = { signal, timeoutMs: 60_000 + probe.durationMs * 8, maxRssBytes: 384 * 1024 ** 2, niceness: 10 }
        await runBoundedCommand('ffmpeg', ['-nostdin', '-y', '-threads', '2', '-i', path, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='if(gte(iw,ih),-2,360)':'if(gte(iw,ih),360,-2)'", '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '400k', '-maxrate', '500k', '-bufsize', '800k', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-threads', '2', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', proxy], limits)
        await runBoundedCommand('ffmpeg', ['-nostdin', '-y', '-threads', '1', '-i', path, '-vf', `fps=1000/${intervalMs},scale=160:${thumbHeight},tile=${columns}x${rows}:padding=0:margin=0`, '-frames:v', '1', '-q:v', '5', '-threads', '1', sprite], limits)
        const sizes = await Promise.all([stat(proxy), stat(sprite)]), total = sizes.reduce((sum, info) => sum + info.size, 0)
        await this.deps.guard.assertActorAllowed({ actorAccountId: job.accountId, action: 'media_upload', byteSize: total })
        signal.throwIfAborted()
        const common = { accountId: job.accountId, ...(job.userId ? { createdByUserId: job.userId } : {}), ...(job.workflowId ? { workflowId: job.workflowId } : {}),
          parentMediaObjectId: job.mediaObjectId!, origin: 'system_generated' as const, purpose: 'preview' as const, retention: 'project_scoped' as const, signal }
        const p = await this.deps.media.createFromFile({ ...common, path: proxy, byteSize: sizes[0]!.size, kind: 'video', mimeType: 'video/mp4', durationSeconds: seconds, metadata: { previewSpec: PREVIEW_SPEC, previewKind: 'proxy' } })
        created.push(p.id)
        const s = await this.deps.media.createFromFile({ ...common, path: sprite, byteSize: sizes[1]!.size, kind: 'image', mimeType: 'image/jpeg', width: columns * 160, height: rows * thumbHeight,
          metadata: { previewSpec: PREVIEW_SPEC, previewKind: 'sprite', sprite: { width: 160, height: thumbHeight, columns, intervalMs, frames } } })
        created.push(s.id)
        return total
      }, controller.signal)
      controller.signal.throwIfAborted()
      // Recheck the parent: a source moved to the bin while encoding must not gain live children.
      await this.deps.media.getReadyMediaObject(job.accountId, job.mediaObjectId)
      if (!await this.jobs.finish(job, undefined, { bytes, elapsedMs: Date.now() - started })) throw new Error('Preview lease lost before publishing.')
      appLogger.info({ mediaObjectId: job.mediaObjectId, bytes, elapsedMs: Date.now() - started }, 'Media preview prepared.')
    } catch (error) {
      for (const id of created) await this.deps.media.discard(job.accountId, id).catch(() => {})
      await this.jobs.finish(job, error instanceof Error ? error.message : 'Preview preparation failed.')
      appLogger.warn({ error, jobId: job.id }, 'Media preview preparation failed; the original remains available.')
    } finally { clearInterval(heartbeat) }
  }
}

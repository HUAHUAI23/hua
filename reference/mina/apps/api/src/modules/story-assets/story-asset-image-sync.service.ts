import type { Task } from '@mina/contracts/modules/tasks'
import { appLogger } from '../../lib/logger/logger'
import { StoryAssetImageSyncFailure, integrityViolation, type StoryAssetImageSyncStore } from './story-asset-image-sync.store'
import type { StoryAssetWorkflowEventPublisher } from './story-asset-workflow-event-publisher'

type Store = Pick<StoryAssetImageSyncStore, 'promoteCompletedTasks' | 'syncNext' | 'deferFailure' | 'cleanup'> & Partial<Pick<StoryAssetImageSyncStore, 'candidates' | 'dismiss' | 'adopt' | 'keptChoices' | 'skipConflict' | 'retrySync' | 'observeSettled' | 'jobState'>>
export const IMAGE_SYNC_JOB_RETENTION_DAYS = 7
const RECOVERY_INTERVAL_MS = 30_000

export class StoryAssetImageSyncService {
  private stopped = false
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight: Promise<void> | undefined
  private readonly notifications = new Set<Promise<void>>()
  private nextRecoveryAt = 0
  private nextCleanupAt = 0

  constructor(private readonly store: Store, private readonly events: StoryAssetWorkflowEventPublisher,
    private readonly now: () => number = Date.now) {}

  start() {
    if (this.timer) return
    this.stopped = false
    const tick = () => { void this.advance().catch(error => appLogger.error({ error }, 'Image synchronization recovery failed.')) }
    this.timer = setInterval(tick, 1500)
    tick()
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = undefined }
  async drain() { await Promise.allSettled([...this.notifications]); await this.inFlight }

  /** Best effort wake-up; the durable queue is recovered independently of notifications. */
  notifyTasksSettled(tasks: readonly Task[]): void {
    if (this.stopped) return
    const ids = tasks.filter(task => task.kind === 'image_generation' && ['succeeded', 'failed', 'cancelled'].includes(task.status)).map(task => task.id)
    if (!ids.length) return
    const pending = this.store.promoteCompletedTasks(ids).then(() => this.advance())
      .catch(error => appLogger.error({ error }, 'Image synchronization wake-up failed; recovery will retry.'))
      .finally(() => { this.notifications.delete(pending) })
    this.notifications.add(pending)
  }

  /** Told which attachment jobs reached their end, after commit (an agent's job may be waiting on them). */
  observeSettled(listener: (jobIds: number[]) => void): void { this.store.observeSettled?.(listener) }

  /** Where one attachment job stands, for an agent's job waiting on it. */
  jobState(accountId: string, id: number) { return this.store.jobState?.(accountId, id) ?? Promise.resolve(undefined) }

  /** Rendered images that wait because the person's own image was kept (see the store). */
  candidates(accountId: string, variantIds: readonly string[]) { return this.store.candidates?.(accountId, variantIds) ?? Promise.resolve([]) }

  /** States whose main image the person chose; generated images wait as candidates there. */
  keptChoices(accountId: string, variantIds: readonly string[]) { return this.store.keptChoices?.(accountId, variantIds) ?? Promise.resolve([]) }

  async dismiss(accountId: string, assetId: string, candidateId: string) {
    const changed = await this.store.dismiss?.(accountId, assetId, candidateId)
    if (changed) await this.events.publishChanged(changed).catch(error => appLogger.warn({ error }, 'Image dismissal notification failed.'))
    return !!changed
  }

  async retrySync(accountId: string, assetId: string, candidateId: string) {
    return await this.store.retrySync?.(accountId, assetId, Number(candidateId.split('.')[0])) ?? false
  }

  /** Adopts a candidate and tells open canvases and panels, as an attached image does. */
  async adopt(accountId: string, candidateId: string, commit?: import('../../db/client').CommitWrite): Promise<boolean> {
    const changed = await this.store.adopt?.(accountId, candidateId, commit)
    if (changed) await this.events.publishChanged(changed).catch(error => appLogger.warn({ error }, 'Image adoption notification failed.'))
    return Boolean(changed)
  }

  advance(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.inFlight) return this.inFlight
    this.inFlight = this.syncBatch().finally(() => { this.inFlight = undefined })
    return this.inFlight
  }
  private async syncBatch() {
    if (this.now() >= this.nextRecoveryAt) {
      this.nextRecoveryAt = this.now() + RECOVERY_INTERVAL_MS
      await this.store.promoteCompletedTasks()
      if (this.now() >= this.nextCleanupAt) {
        const removed = await this.store.cleanup(new Date(this.now() - IMAGE_SYNC_JOB_RETENTION_DAYS * 86_400_000))
        // Drain a backlog at the recovery cadence. Avoid rescanning retained fences when caught up.
        this.nextCleanupAt = this.now() + (removed >= 500 ? RECOVERY_INTERVAL_MS : 15 * 60_000)
      }
    }
    for (let index = 0; index < 20 && !this.stopped; index++) {
      let changed
      try { changed = await this.store.syncNext() }
      catch (error) {
        if (!(error instanceof StoryAssetImageSyncFailure)) throw error
        // A constraint the attachment breaks fails the same way every time: end it, the image waits as a candidate.
        const conflict = integrityViolation(error.cause)
        if (conflict && this.store.skipConflict) {
          appLogger.error({ error, jobId: error.jobId, ...conflict }, 'Image synchronization hit a constraint; the image waits as a candidate.')
          await this.store.skipConflict(error.jobId)
        } else {
          appLogger.error({ error, jobId: error.jobId }, 'Image synchronization failed. The generated file remains in task history.')
          const notice = await this.store.deferFailure(error.jobId)
          if (notice) await this.events.publishChanged(notice).catch(error => appLogger.warn({ error }, 'Image candidate notification failed.'))
        }
        continue
      }
      if (changed === undefined) return
      if (changed) await this.events.publishChanged(changed).catch(error => appLogger.warn({ error }, 'Image synchronization notification failed.'))
    }
  }
}

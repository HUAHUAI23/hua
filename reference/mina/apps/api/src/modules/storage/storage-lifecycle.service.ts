import type {
  StorageCleanupPreview,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageCleanupScope,
  StorageCleanupTrigger,
  StorageDeleteOrigin,
  StorageMutationResult,
  StorageObjectListQuery,
  StorageObjectListResponse,
  StorageObjectUsage,
  StorageOrphanScanInput,
  StorageOverage,
  StorageOrphanScanResult,
  StorageRetentionPolicyView,
  StorageUsage,
  UpdateStorageRetentionPolicyInput,
} from '@mina/contracts/modules/storage'

import type { AppLogger } from '../../lib/logger/logger'
import { HttpError } from '../../lib/http/http-error'
import { PRIVATE_CONTENT_CACHE_CONTROL, PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS } from '../../lib/http/private-content-redirect'
import type { ObjectStorage } from '../../lib/storage/object-storage'
import {
  addDays,
  DEFAULT_STORAGE_RETENTION_POLICY,
  STORAGE_CLEANUP_RUN_TIMEOUT_MINUTES,
  subtractDays,
} from './storage-policy'
import type { AccountStorageOverview } from '@mina/contracts/modules/accounts'

import type { CanvasMediaReference } from './canvas-media-references'
import { PLATFORM_STORAGE_QUOTA_BYTES } from './storage-entitlement'
import type { StorageOverageStore } from './storage-overage'
import type { StorageRepository } from './storage.repository'
import type { RuntimeRetentionService } from './runtime-retention.service'
import type { UpdateRuntimeRetentionPolicyInput } from '@mina/contracts/modules/storage'

export interface StorageAccountOverviewReader {
  (accountId: string): Promise<AccountStorageOverview>
}

export interface StorageLifecycleOptions {
  runtimeRetention?: RuntimeRetentionService
  /** Without it accounts can still go over their quota, but nothing marks or clears it. */
  overage?: StorageOverageStore
  /** The default the per-account quota resolution falls back to; the platform-wide check uses the same. */
  platformQuotaBytes?: number
  now?: () => number
}

export interface StorageMutationInput {
  accountId: string
  actorUserId: string
  ids: string[]
  origin: StorageDeleteOrigin
}

export interface RunStorageCleanupInput {
  accountId?: string
  limit?: number
  reason?: string
  requestedByUserId?: string
  scope: StorageCleanupScope
  trigger: StorageCleanupTrigger
}

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** Deleting one file per round trip is slow; deleting all of them at once is a burst. */
const DELETE_CONCURRENCY = 8

/** Enough keys to recognise what a scan found, without printing a bucket. */
const ORPHAN_SAMPLE_LIMIT = 10

const isUniqueViolation = (error: unknown): boolean => {
  const cause = error && typeof error === 'object' && 'cause' in error ? (error as { cause?: unknown }).cause : error
  return Boolean(cause && typeof cause === 'object' && 'code' in cause && (cause as { code?: unknown }).code === '23505')
}

const cleanupAlreadyRunning = (): HttpError =>
  new HttpError(409, 'STORAGE_CLEANUP_ALREADY_RUNNING', {
    fallbackMessage: 'A storage cleanup is already running.',
    messageKey: 'api_error_storage_cleanup_already_running',
  })

const DAY_MS = 86_400_000

const restoreOverQuota = (): HttpError =>
  new HttpError(413, 'STORAGE_RESTORE_OVER_QUOTA', {
    fallbackMessage: 'Restoring these files would put the account over its storage quota.',
    messageKey: 'api_error_storage_restore_over_quota',
  })

const policyConflict = (): HttpError =>
  new HttpError(409, 'STORAGE_POLICY_CONFLICT', {
    fallbackMessage: 'The retention policy changed. Reload before saving again.',
    messageKey: 'api_error_storage_policy_conflict',
  })

/**
 * Owns what happens to a stored file after someone deletes it: the recycle bin,
 * the point of no return, and the sweep that finally takes the bytes out of the
 * bucket. Quota accounting stays where it was — a trashed object stops counting
 * immediately, which is what makes "delete" feel like it did something — so the
 * platform's exposure is bounded by this service rather than by the user.
 */
export class StorageLifecycleService {
  private runtimeRetention() {
    if (!this.options.runtimeRetention) throw new HttpError(503, 'RUNTIME_RETENTION_UNAVAILABLE', 'Runtime retention is not configured.')
    return this.options.runtimeRetention
  }

  getRuntimeRetention() { return this.runtimeRetention().get() }
  updateRuntimeRetention(actorUserId: string, input: UpdateRuntimeRetentionPolicyInput) { return this.runtimeRetention().update(actorUserId, input) }
  previewRuntimeRetention() { return this.runtimeRetention().preview() }
  listRuntimeRetentionRuns() { return this.runtimeRetention().listRuns() }
  async sweepRuntimeRetention() { return this.options.runtimeRetention?.sweep() }
  private scheduledSweepStats = { scanned: 0, empty: 0, lastScannedAt: undefined as string | undefined }

  getScheduledSweepStats() { return { ...this.scheduledSweepStats } }

  constructor(
    private readonly repository: StorageRepository,
    private readonly storage: ObjectStorage,
    private readonly readAccountOverview: StorageAccountOverviewReader,
    private readonly logger?: AppLogger,
    private readonly options: StorageLifecycleOptions = {},
  ) {}

  #now(): number { return (this.options.now ?? Date.now)() }

  async resolvePolicy(): Promise<StorageRetentionPolicyView> {
    const stored = await this.repository.getPolicy()
    return stored
      ? { policy: stored.policy, revision: stored.revision, source: 'database', updatedAt: stored.updatedAt }
      : { policy: { ...DEFAULT_STORAGE_RETENTION_POLICY }, revision: 0, source: 'default' }
  }

  async updatePolicy(actorUserId: string, input: UpdateStorageRetentionPolicyInput): Promise<StorageRetentionPolicyView> {
    const { expectedRevision, ...policy } = input
    const saved = await this.repository.savePolicy({
      actorUserId,
      expectedRevision,
      policy,
      revision: expectedRevision + 1,
      updatedAt: nowIso(),
    })
    if (!saved) throw policyConflict()
    return this.resolvePolicy()
  }

  async getUsage(accountId: string): Promise<StorageUsage> {
    const [overview, totals, { policy }] = await Promise.all([
      this.readAccountOverview(accountId),
      this.repository.getUsage(accountId),
      this.resolvePolicy(),
    ])
    const overage = await this.#reconcileOverage(accountId, overview, totals.usedBytes, policy)
    return {
      byKind: totals.byKind,
      byPurpose: totals.byPurpose,
      graceDays: policy.trashGraceDays,
      objectCount: totals.objectCount,
      pendingPurgeBytes: totals.pendingPurgeBytes,
      pendingPurgeObjectCount: totals.pendingPurgeObjectCount,
      planName: overview.planName,
      purgeAfterDays: policy.purgeAfterDays,
      quotaBytes: overview.quotaBytes,
      quotaSource: overview.quotaSource ?? 'platform',
      baseQuotaBytes: overview.baseQuotaBytes ?? overview.quotaBytes,
      ...(overview.fallback ? { fallback: overview.fallback } : {}),
      ...(overage ? { overage } : {}),
      ...(policy.overageCleanupEnabled ? { overageGraceDays: policy.overageGraceDays, overageRestoreDays: policy.overageRestoreDays } : {}),
      trashBytes: totals.trashBytes,
      trashObjectCount: totals.trashObjectCount,
      usedBytes: totals.usedBytes,
    }
  }

  /**
   * Notices an overage the moment its owner looks, rather than at the next sweep, so the deadline
   * on screen starts when the account went over — and clears it the moment they are back within.
   */
  async #reconcileOverage(accountId: string, overview: AccountStorageOverview, usedBytes: number,
    policy: StorageRetentionPolicyView['policy']): Promise<StorageOverage | undefined> {
    const over = usedBytes > overview.quotaBytes
    let since = overview.overQuotaSince ? new Date(overview.overQuotaSince) : undefined
    if (this.options.overage && over !== Boolean(since)) since = await this.options.overage.markOverQuota(accountId, over)
    if (!over) return undefined
    since ??= new Date(this.#now())
    return {
      since: since.toISOString(),
      excessBytes: usedBytes - overview.quotaBytes,
      ...(policy.overageCleanupEnabled ? { cleanupAt: new Date(since.getTime() + policy.overageGraceDays * DAY_MS).toISOString() } : {}),
    }
  }

  async listObjects(accountId: string, query: StorageObjectListQuery): Promise<StorageObjectListResponse> {
    const { items, totalBytes, totalCount } = await this.repository.listObjects(accountId, query)
    return { items, limit: query.limit, offset: query.offset, totalBytes, totalCount }
  }

  async createObjectReadUrl(accountId: string, mediaObjectId: string): Promise<string> {
    const object = await this.repository.findObject(accountId, mediaObjectId)
    if (!object || !['ready', 'deleted'].includes(object.status) || !['live', 'trashed'].includes(object.lifecycleState)) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.', messageKey: 'api_error_media_object_not_found',
      })
    }
    return this.storage.createPresignedGetUrl({
      accountId, key: object.storageKey,
      expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
      responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
    })
  }

  /**
   * What breaks if this file goes. Canvas nodes hold their media ids inside Yjs
   * updates rather than in a table, so the count is marked approximate instead
   * of reporting a confident zero for the one surface that cannot be joined.
   */
  async getObjectUsage(accountId: string, mediaObjectId: string): Promise<StorageObjectUsage> {
    if (!(await this.repository.findObject(accountId, mediaObjectId))) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    const references = await this.repository.countReferences(mediaObjectId)
    return {
      canvasReferencesApproximate: true,
      mediaObjectId,
      references,
      totalReferenceCount: references.reduce((total, reference) => total + reference.count, 0),
    }
  }

  /** Moves files into the recycle bin and freezes their restore deadline. */
  async trash(input: StorageMutationInput): Promise<StorageMutationResult> {
    const protectedObjects = input.origin === 'system' ? [] : await Promise.all(input.ids.map(async id => ({ id, references: await this.repository.countReferences(id) })))
    // Platform images other people see: they leave through the page that shows them, never from the file list.
    const surfaces = protectedObjects.flatMap(item => item.references.map(reference => reference.surface))
    if (surfaces.includes('style_library')) throw new HttpError(409, 'STORAGE_OBJECT_IN_USE', {
      fallbackMessage: 'This image is used by a style template. Remove it from the template before deleting the image.',
      messageKey: 'api_error_storage_object_in_use',
    })
    if (surfaces.includes('community')) throw new HttpError(409, 'STORAGE_OBJECT_IN_USE', {
      fallbackMessage: 'This image is shown on the community page. Replace it there before deleting it.',
      messageKey: 'api_error_storage_object_in_use_community',
    })
    if (surfaces.includes('workspace_promotion')) throw new HttpError(409, 'STORAGE_OBJECT_IN_USE', {
      fallbackMessage: 'This image is shown in a workspace promotion. Replace it in the promotion settings before deleting it.',
      messageKey: 'api_error_storage_object_in_use_promotion',
    })
    if (surfaces.includes('market_listing')) throw new HttpError(409, 'STORAGE_OBJECT_IN_USE', {
      fallbackMessage: 'This image is used by a market listing. Replace or remove its cover in the creator center first.',
      messageKey: 'api_error_storage_object_in_use_market',
    })
    const { policy } = await this.resolvePolicy()
    const timestamp = nowIso()
    const outcome = await this.repository.trash({
      accountId: input.accountId,
      deletedByUserId: input.actorUserId,
      ids: input.ids,
      origin: input.origin,
      restorableUntilIso: addDays(timestamp, policy.trashGraceDays),
      timestamp,
    })
    await this.enforceTrashCeiling(input.accountId, policy.maxTrashRatio)
    return this.resultOf(input.ids, outcome)
  }

  /**
   * A trashed file stops counting against the quota immediately, which is what
   * makes deleting feel like it did something. Without a ceiling that is also a
   * way to hold unbounded real storage: delete, upload again, repeat. When the
   * bin goes past its share of the quota the oldest deletions lose the rest of
   * their grace, which is the only fair order — they are the ones their owner
   * is least likely to still be looking for.
   */
  private async enforceTrashCeiling(accountId: string, ratio: number): Promise<void> {
    if (ratio <= 0) return
    const [overview, totals] = await Promise.all([
      this.readAccountOverview(accountId),
      this.repository.getUsage(accountId),
    ])
    const ceiling = Math.floor(overview.quotaBytes * ratio)
    // Overage-moved files are inside `trashBytes` but outside the ceiling; the repository counts without them.
    if (totals.trashBytes <= ceiling) return
    const outcome = await this.repository.expireOldestTrashed({
      accountId,
      maxTrashBytes: ceiling,
      timestamp: nowIso(),
    })
    this.logger?.info(
      { accountId, byteSize: outcome.byteSize, objectCount: outcome.affectedIds.length },
      'Recycle bin exceeded its ceiling; the oldest deletions were queued for cleanup.',
    )
  }


  /**
   * An owner restores only what fits: otherwise moving files back would undo the overage cleanup and
   * start the account's grace period over. An administrator may restore past the quota (`ignoreQuota`).
   */
  async restore(input: Omit<StorageMutationInput, 'origin'> & { ignoreQuota?: boolean }): Promise<StorageMutationResult> {
    if (this.options.overage && !input.ignoreQuota) {
      const [overview, bytes] = await Promise.all([
        this.readAccountOverview(input.accountId),
        this.options.overage.measureRestorable(input.accountId, input.ids, nowIso()),
      ])
      if (bytes > 0 && overview.usedBytes + bytes > overview.quotaBytes) throw restoreOverQuota()
    }
    const outcome = await this.repository.restore({
      accountId: input.accountId,
      ids: input.ids,
      timestamp: nowIso(),
    })
    return this.resultOf(input.ids, outcome)
  }

  /**
   * "Delete permanently" ends the grace window; it does not reach into object
   * storage. The bytes leave on the platform's own schedule, which is the only
   * place that decides how long a deleted file is paid for.
   */
  async expire(input: Omit<StorageMutationInput, 'origin'>): Promise<StorageMutationResult> {
    const outcome = await this.repository.expireNow({
      accountId: input.accountId,
      ids: input.ids,
      timestamp: nowIso(),
    })
    return this.resultOf(input.ids, outcome)
  }

  async emptyTrash(accountId: string): Promise<StorageMutationResult> {
    const outcome = await this.repository.expireAllTrashed({ accountId, timestamp: nowIso() })
    return { affectedCount: outcome.affectedIds.length, byteSize: outcome.byteSize, skippedIds: [] }
  }

  /**
   * Bytes in the bucket with no row behind them. They come from an upload whose
   * database record failed to commit after the object was written, so nothing
   * will ever reclaim them: the purge sweep only walks rows.
   *
   * Recent objects are skipped by default because an upload in flight looks
   * exactly like an orphan, and a key the database does not know about is the
   * one case where deleting the wrong thing cannot be undone.
   */
  async scanOrphans(accountId: string, input: StorageOrphanScanInput): Promise<StorageOrphanScanResult> {
    const known = await this.repository.listKnownStorageKeys(accountId)
    const cutoff = Date.now() - input.minimumAgeMinutes * 60_000
    const orphans: { byteSize: number; key: string }[] = []
    let scannedCount = 0
    let cursor: string | undefined

    do {
      const page = await this.storage.listObjects({
        accountId,
        ...(cursor ? { cursor } : {}),
        prefix: 'media/',
      })
      for (const entry of page.items) {
        scannedCount += 1
        if (known.has(entry.key)) continue
        if (entry.lastModified && new Date(entry.lastModified).getTime() > cutoff) continue
        orphans.push({ byteSize: entry.byteSize, key: entry.key })
      }
      cursor = page.nextCursor
    } while (cursor)

    if (input.deleteOrphans) {
      for (let index = 0; index < orphans.length; index += DELETE_CONCURRENCY) {
        const chunk = orphans.slice(index, index + DELETE_CONCURRENCY)
        await Promise.allSettled(chunk.map((orphan) =>
          this.storage.deleteObject({ accountId, key: orphan.key })))
      }
    }

    return {
      byteSize: orphans.reduce((total, orphan) => total + orphan.byteSize, 0),
      deleted: input.deleteOrphans,
      orphanCount: orphans.length,
      samples: orphans.slice(0, ORPHAN_SAMPLE_LIMIT).map((orphan) => orphan.key),
      scannedCount,
    }
  }

  /**
   * Refreshes which canvas nodes point at which file. Called by the
   * collaboration room once a snapshot is durable, because that is the moment
   * the document it describes stops being only in memory.
   */
  async projectCanvasReferences(input: { references: CanvasMediaReference[]; workflowId: string }): Promise<void> {
    await this.repository.replaceCanvasReferences(input.workflowId, input.references)
  }

  async previewCleanup(accountId?: string): Promise<StorageCleanupPreview> {
    const { policy } = await this.resolvePolicy()
    const preview = await this.repository.previewPurge({
      ...(accountId ? { accountId } : {}),
      cutoffIso: subtractDays(nowIso(), policy.purgeAfterDays),
    })
    return { ...preview, policy }
  }

  async listCleanupRuns(query: StorageCleanupRunListQuery): Promise<{
    items: StorageCleanupRun[]
    limit: number
    offset: number
    totalCount: number
  }> {
    const { items, totalCount } = await this.repository.listCleanupRuns(query)
    return { items, limit: query.limit, offset: query.offset, totalCount }
  }

  /**
   * The scheduler's entry point. It reaps runs whose process died holding the
   * mutex, then starts one if the platform is set to clean up on its own. A
   * cleanup an operator started by hand owns the same mutex, so a tick landing
   * mid-run stands down rather than competing with it.
   */
  async sweep(): Promise<StorageCleanupRun | undefined> {
    await this.repository.failStaleCleanupRuns(
      new Date(Date.now() - STORAGE_CLEANUP_RUN_TIMEOUT_MINUTES * 60_000).toISOString(),
      nowIso(),
    )
    const { policy } = await this.resolvePolicy()
    if (!policy.autoPurgeEnabled) return undefined
    this.scheduledSweepStats.scanned++
    this.scheduledSweepStats.lastScannedAt = nowIso()
    // This operation reads candidates. runCleanup still acquires the durable
    // cleanup mutex before deleting anything; no full count is needed here.
    const candidates = await this.repository.claimPurgeBatch({ cutoffIso: subtractDays(nowIso(), policy.purgeAfterDays), limit: 1 })
    if (!candidates.length) {
      this.scheduledSweepStats.empty++
      return undefined
    }
    try {
      return await this.runCleanup({ scope: 'platform', trigger: 'scheduled' })
    } catch (error) {
      if (error instanceof HttpError && error.code === 'STORAGE_CLEANUP_ALREADY_RUNNING') return undefined
      throw error
    }
  }

  /**
   * The scheduler's overage pass: brings every account's overage mark up to date, then, for the
   * accounts whose grace period has run out, moves the newest files into the recycle bin until the
   * rest fits. With cleanup switched off the marks are still kept, so the deadline is honest the
   * moment it is switched back on.
   */
  async sweepOverage(): Promise<{ overCount: number; cleanedAccounts: number; byteSize: number } | undefined> {
    const store = this.options.overage
    if (!store) return undefined
    const { policy } = await this.resolvePolicy()
    const over = await store.reconcileAll(this.options.platformQuotaBytes ?? PLATFORM_STORAGE_QUOTA_BYTES)
    if (!policy.overageCleanupEnabled) return { overCount: over.length, cleanedAccounts: 0, byteSize: 0 }
    const now = this.#now()
    let cleanedAccounts = 0
    let byteSize = 0
    for (const account of over) {
      if (account.since.getTime() + policy.overageGraceDays * DAY_MS > now) continue
      // The quota is read again here, so a membership bought a moment ago is honoured.
      const overview = await this.readAccountOverview(account.accountId)
      if (overview.usedBytes <= overview.quotaBytes) continue
      const timestampIso = new Date(now).toISOString()
      const outcome = await store.trashOverage({
        accountId: account.accountId,
        quotaBytes: overview.quotaBytes,
        restorableUntilIso: addDays(timestampIso, policy.overageRestoreDays),
        timestampIso,
      })
      if (!outcome.affectedIds.length) continue
      cleanedAccounts += 1
      byteSize += outcome.byteSize
      this.logger?.info(
        { accountId: account.accountId, byteSize: outcome.byteSize, objectCount: outcome.affectedIds.length, quotaBytes: overview.quotaBytes },
        'Storage overage grace ended; the newest files were moved into the recycle bin.',
      )
    }
    return { overCount: over.length, cleanedAccounts, byteSize }
  }

  async runCleanup(input: RunStorageCleanupInput): Promise<StorageCleanupRun> {
    const { policy } = await this.resolvePolicy()
    const startedAt = nowIso()
    const cutoffIso = subtractDays(startedAt, policy.purgeAfterDays)

    let run: StorageCleanupRun
    try {
      run = await this.repository.createCleanupRun({
        ...(input.accountId ? { accountId: input.accountId } : {}),
        graceDays: policy.trashGraceDays,
        id: createId('storage_cleanup'),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.requestedByUserId ? { requestedByUserId: input.requestedByUserId } : {}),
        retentionDays: policy.purgeAfterDays,
        scope: input.scope,
        startedAt,
        trigger: input.trigger,
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw cleanupAlreadyRunning()
      throw error
    }

    let byteSize = 0
    let failureCount = 0
    let objectCount = 0
    let remaining = input.limit ?? Number.POSITIVE_INFINITY
    let errorMessage: string | undefined

    try {
      while (remaining > 0) {
        const limit = Math.min(policy.sweepBatchSize, remaining)
        const batch = await this.repository.claimPurgeBatch({
          ...(input.accountId ? { accountId: input.accountId } : {}),
          cutoffIso,
          limit,
        })
        if (batch.length === 0) break

        const purged: typeof batch = []
        for (let index = 0; index < batch.length; index += DELETE_CONCURRENCY) {
          const chunk = batch.slice(index, index + DELETE_CONCURRENCY)
          const results = await Promise.allSettled(
            chunk.map((candidate) =>
              this.storage.deleteObject({ accountId: candidate.accountId, key: candidate.storageKey }),
            ),
          )
          results.forEach((result, offset) => {
            const candidate = chunk[offset]
            if (!candidate) return
            if (result.status === 'fulfilled') {
              purged.push(candidate)
              return
            }
            failureCount += 1
            this.logger?.error(
              { error: result.reason, mediaObjectId: candidate.id, runId: run.id },
              'Storage cleanup could not delete a stored object.',
            )
          })
        }

        // The bytes go first. A crash between the two leaves a row that still
        // says "not purged", and deleting an object that is already gone is a
        // no-op — the other order would silently strand the bytes forever.
        await this.repository.markPurged(purged.map((candidate) => candidate.id), nowIso())
        objectCount += purged.length
        byteSize += purged.reduce((total, candidate) => total + candidate.byteSize, 0)

        // Failures stay at the head of the queue, so a batch that deleted
        // nothing would otherwise be claimed again on the next pass forever.
        if (purged.length === 0) break
        remaining -= batch.length
        if (batch.length < limit) break
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error)
      failureCount += 1
    }

    const status = errorMessage && objectCount === 0 ? 'failed' : failureCount > 0 ? 'partial' : 'succeeded'
    await this.repository.finishCleanupRun({
      byteSize,
      ...(errorMessage ? { errorMessage } : {}),
      failureCount,
      finishedAt: nowIso(),
      id: run.id,
      objectCount,
      status,
    })
    return { ...run, byteSize, failureCount, finishedAt: nowIso(), objectCount, status }
  }

  private resultOf(requestedIds: string[], outcome: { affectedIds: string[]; byteSize: number }): StorageMutationResult {
    const affected = new Set(outcome.affectedIds)
    return {
      affectedCount: outcome.affectedIds.length,
      byteSize: outcome.byteSize,
      skippedIds: requestedIds.filter((id) => !affected.has(id)),
    }
  }
}

import type {
  StorageBreakdown,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageObject,
  StorageObjectListQuery,
  StorageObjectStateFilter,
  StorageReference,
} from '@mina/contracts/modules/storage'

import type { MediaObject } from '../../../modules/media/media-object'
import type { CanvasMediaReference } from '../../../modules/storage/canvas-media-references'
import { lifecycleStateOf } from '../../../modules/storage/storage-policy'
import type {
  CreateStorageCleanupRunInput,
  FinishStorageCleanupRunInput,
  StorageMutationOutcome,
  StorageObjectIdsInput,
  StorageObjectListResult,
  StoragePurgeCandidate,
  StoragePurgePreview,
  StoragePurgeScope,
  StorageRepository,
  StorageUsageTotals,
  StoredStoragePolicy,
  TrashStorageObjectsInput,
} from '../../../modules/storage/storage.repository'
import type { FakeMediaObjectRepository } from '../media/fake-media-object.repository'

const matches = (haystack: string | undefined, needle: string): boolean =>
  Boolean(haystack?.toLowerCase().includes(needle))

const breakdownOf = (objects: MediaObject[], keyOf: (object: MediaObject) => string): StorageBreakdown[] => {
  const buckets = new Map<string, StorageBreakdown>()
  for (const object of objects) {
    const key = keyOf(object)
    const current = buckets.get(key) ?? { byteSize: 0, key, objectCount: 0 }
    buckets.set(key, { byteSize: current.byteSize + object.byteSize, key, objectCount: current.objectCount + 1 })
  }
  return [...buckets.values()].sort((left, right) => right.byteSize - left.byteSize)
}

const deadlineOf = (object: MediaObject): string | undefined =>
  object.deletedAt ? (object.restorableUntil ?? object.deletedAt) : undefined

/**
 * Drives the storage lifecycle over the media double, so a file a route test
 * uploaded can be trashed, restored and purged exactly as it would be in
 * PostgreSQL — including the derived frames that follow their source.
 */
export class FakeStorageRepository implements StorageRepository {
  readonly #canvasReferences = new Map<string, CanvasMediaReference[]>()
  readonly #runs: StorageCleanupRun[] = []
  #policy: StoredStoragePolicy | undefined

  constructor(
    private readonly media: FakeMediaObjectRepository,
    /** Joinable references; the doubles that have none report an empty list. */
    private readonly readReferences: (mediaObjectId: string) => Promise<StorageReference[]> = async () => [],
  ) {}

  async getUsage(accountId: string): Promise<StorageUsageTotals> {
    const nowIso = new Date().toISOString()
    const owned = this.accountObjects(accountId)
    const live = owned.filter((object) => object.status === 'ready' && !object.deletedAt)
    const inBin = owned.filter((object) => object.deletedAt && !object.purgedAt)
    const trashed = inBin.filter((object) => lifecycleStateOf(object, nowIso) === 'trashed')
    const pending = inBin.filter((object) => lifecycleStateOf(object, nowIso) === 'pending_purge')
    const sum = (objects: MediaObject[]): number => objects.reduce((total, object) => total + object.byteSize, 0)

    return {
      byKind: breakdownOf(live, (object) => object.kind),
      byPurpose: breakdownOf(live, (object) => object.purpose),
      objectCount: live.length,
      pendingPurgeBytes: sum(pending),
      pendingPurgeObjectCount: pending.length,
      trashBytes: sum(trashed),
      trashObjectCount: trashed.length,
      usedBytes: sum(live),
    }
  }

  async listObjects(accountId: string, query: StorageObjectListQuery): Promise<StorageObjectListResult> {
    const nowIso = new Date().toISOString()
    const needle = query.search?.toLowerCase()
    const matched = this.accountObjects(accountId)
      .filter((object) => this.matchesState(object, query, nowIso))
      .filter((object) =>
        (!query.kind || object.kind === query.kind)
        && (!query.origin || object.origin === query.origin)
        && (!query.purpose || object.purpose === query.purpose)
        && (!query.status || object.status === query.status)
        && (query.minBytes === undefined || object.byteSize >= query.minBytes)
        && (!needle
          || matches(object.id, needle)
          || matches(object.storageKey, needle)
          || matches(object.mimeType, needle)
          || matches(object.sourceTaskId, needle)))
      .sort(comparatorFor(query.sort))

    return {
      items: matched.slice(query.offset, query.offset + query.limit).map((object) => toStorageObject(object, nowIso)),
      totalBytes: matched.reduce((total, object) => total + object.byteSize, 0),
      totalCount: matched.length,
    }
  }

  async findObject(accountId: string, mediaObjectId: string): Promise<StorageObject | undefined> {
    const object = this.accountObjects(accountId).find((item) => item.id === mediaObjectId)
    return object ? toStorageObject(object, new Date().toISOString()) : undefined
  }

  async trash(input: TrashStorageObjectsInput): Promise<StorageMutationOutcome> {
    return this.cascade(input.accountId, input.ids, (object) =>
      object.status === 'ready' && !object.deletedAt
        ? {
            ...object,
            deleteOrigin: input.origin,
            deletedAt: input.timestamp,
            deletedByUserId: input.deletedByUserId,
            restorableUntil: input.restorableUntilIso,
            status: 'deleted',
            updatedAt: input.timestamp,
          }
        : undefined)
  }

  async restore(input: StorageObjectIdsInput): Promise<StorageMutationOutcome> {
    return this.cascade(input.accountId, input.ids, (object) => {
      const deadline = deadlineOf(object)
      if (object.status !== 'deleted' || object.purgedAt || !deadline || deadline <= input.timestamp) {
        return undefined
      }
      const { deleteOrigin: _origin, deletedAt: _deleted, deletedByUserId: _by, restorableUntil: _until, ...rest } = object
      return { ...rest, status: 'ready', updatedAt: input.timestamp }
    })
  }

  async expireNow(input: StorageObjectIdsInput): Promise<StorageMutationOutcome> {
    const affectedIds: string[] = []
    let byteSize = 0
    let frontier = input.ids

    for (let depth = 0; depth < 4 && frontier.length > 0; depth += 1) {
      const current = frontier
      const outcome = this.expire(input.accountId, input.timestamp, (object) =>
        depth === 0
          ? current.includes(object.id)
          : Boolean(object.parentMediaObjectId && current.includes(object.parentMediaObjectId)))
      affectedIds.push(...outcome.affectedIds)
      byteSize += outcome.byteSize
      frontier = outcome.affectedIds
    }

    return { affectedIds, byteSize }
  }

  async expireAllTrashed(input: { accountId: string; timestamp: string }): Promise<StorageMutationOutcome> {
    return this.expire(input.accountId, input.timestamp, () => true)
  }

  async claimPurgeBatch(scope: StoragePurgeScope & { limit: number }): Promise<StoragePurgeCandidate[]> {
    return this.eligible(scope)
      .slice(0, scope.limit)
      .map((object) => ({
        accountId: object.accountId,
        byteSize: object.byteSize,
        id: object.id,
        storageKey: object.storageKey,
      }))
  }

  async markPurged(ids: string[], timestamp: string): Promise<void> {
    for (const object of this.media.listAllForTest()) {
      if (ids.includes(object.id) && !object.purgedAt) {
        this.media.writeForTest({ ...object, purgedAt: timestamp, status: 'deleted', updatedAt: timestamp })
      }
    }
  }

  async previewPurge(scope: StoragePurgeScope): Promise<StoragePurgePreview> {
    const nowIso = new Date().toISOString()
    const eligible = this.eligible(scope)
    const inBin = this.media
      .listAllForTest()
      .filter((object) => (!scope.accountId || object.accountId === scope.accountId) && object.deletedAt && !object.purgedAt)
    const trashed = inBin.filter((object) => lifecycleStateOf(object, nowIso) === 'trashed')
    const pending = inBin.filter((object) => lifecycleStateOf(object, nowIso) === 'pending_purge')
    const sum = (objects: MediaObject[]): number => objects.reduce((total, object) => total + object.byteSize, 0)
    const nextEligible = inBin
      .map(deadlineOf)
      .filter((deadline): deadline is string => Boolean(deadline && deadline > scope.cutoffIso))
      .sort()[0]

    return {
      eligibleBytes: sum(eligible),
      eligibleObjectCount: eligible.length,
      ...(nextEligible ? { nextEligibleAt: nextEligible } : {}),
      pendingPurgeBytes: sum(pending),
      pendingPurgeObjectCount: pending.length,
      trashedBytes: sum(trashed),
      trashedObjectCount: trashed.length,
    }
  }

  async replaceCanvasReferences(workflowId: string, references: CanvasMediaReference[]): Promise<void> {
    this.#canvasReferences.set(workflowId, references.map((reference) => ({ ...reference })))
  }

  /** Every projected canvas reference, for the doubles that assert on them. */
  listCanvasReferencesForTest(workflowId: string): CanvasMediaReference[] {
    return (this.#canvasReferences.get(workflowId) ?? []).map((reference) => ({ ...reference }))
  }

  async listKnownStorageKeys(accountId: string): Promise<Set<string>> {
    return new Set(this.accountObjects(accountId).map((object) => object.storageKey))
  }

  async expireOldestTrashed(input: {
    accountId: string
    maxTrashBytes: number
    timestamp: string
  }): Promise<StorageMutationOutcome> {
    const trashed = this.accountObjects(input.accountId)
      .filter((object) => lifecycleStateOf(object, input.timestamp) === 'trashed' && object.deleteOrigin !== 'overage')
      .sort((left, right) => (left.deletedAt ?? '').localeCompare(right.deletedAt ?? ''))

    let held = trashed.reduce((total, object) => total + object.byteSize, 0)
    const affectedIds: string[] = []
    let byteSize = 0
    for (const object of trashed) {
      if (held <= input.maxTrashBytes) break
      this.media.writeForTest({ ...object, restorableUntil: input.timestamp, updatedAt: input.timestamp })
      affectedIds.push(object.id)
      byteSize += object.byteSize
      held -= object.byteSize
    }
    return { affectedIds, byteSize }
  }

  async countReferences(mediaObjectId: string): Promise<StorageReference[]> {
    return this.readReferences(mediaObjectId)
  }

  async getPolicy(): Promise<StoredStoragePolicy | undefined> {
    return this.#policy ? { ...this.#policy, policy: { ...this.#policy.policy } } : undefined
  }

  async savePolicy(input: {
    actorUserId: string
    expectedRevision: number
    policy: StoredStoragePolicy['policy']
    revision: number
    updatedAt: string
  }): Promise<boolean> {
    if ((this.#policy?.revision ?? 0) !== input.expectedRevision) {
      return false
    }
    this.#policy = { policy: { ...input.policy }, revision: input.revision, updatedAt: input.updatedAt }
    return true
  }

  async createCleanupRun(input: CreateStorageCleanupRunInput): Promise<StorageCleanupRun> {
    if (this.#runs.some((run) => run.status === 'running')) {
      throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' })
    }
    const run: StorageCleanupRun = {
      ...(input.accountId ? { accountId: input.accountId } : {}),
      byteSize: 0,
      failureCount: 0,
      graceDays: input.graceDays,
      id: input.id,
      objectCount: 0,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.requestedByUserId ? { requestedByUserId: input.requestedByUserId } : {}),
      retentionDays: input.retentionDays,
      scope: input.scope,
      startedAt: input.startedAt,
      status: 'running',
      trigger: input.trigger,
    }
    this.#runs.push(run)
    return { ...run }
  }

  async finishCleanupRun(input: FinishStorageCleanupRunInput): Promise<void> {
    const index = this.#runs.findIndex((run) => run.id === input.id)
    const current = this.#runs[index]
    if (index < 0 || !current) {
      return
    }
    this.#runs[index] = {
      ...current,
      byteSize: input.byteSize,
      failureCount: input.failureCount,
      finishedAt: input.finishedAt,
      objectCount: input.objectCount,
      status: input.status,
    }
  }

  async failStaleCleanupRuns(staleBeforeIso: string, finishedAt: string): Promise<number> {
    let failed = 0
    this.#runs.forEach((run, index) => {
      if (run.status === 'running' && run.startedAt <= staleBeforeIso) {
        this.#runs[index] = { ...run, finishedAt, status: 'failed' }
        failed += 1
      }
    })
    return failed
  }

  async listCleanupRuns(query: StorageCleanupRunListQuery): Promise<{ items: StorageCleanupRun[]; totalCount: number }> {
    const ordered = [...this.#runs].sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    return {
      items: ordered.slice(query.offset, query.offset + query.limit).map((run) => ({ ...run })),
      totalCount: ordered.length,
    }
  }

  private eligible(scope: StoragePurgeScope): MediaObject[] {
    return this.media
      .listAllForTest()
      .filter((object) => {
        const deadline = deadlineOf(object)
        return (!scope.accountId || object.accountId === scope.accountId)
          && Boolean(deadline)
          && !object.purgedAt
          && (deadline as string) <= scope.cutoffIso
      })
      .sort((left, right) => (deadlineOf(left) ?? '').localeCompare(deadlineOf(right) ?? ''))
  }

  private expire(
    accountId: string,
    timestamp: string,
    selector: (object: MediaObject) => boolean,
  ): StorageMutationOutcome {
    const affectedIds: string[] = []
    let byteSize = 0
    for (const object of this.accountObjects(accountId)) {
      const deadline = deadlineOf(object)
      if (!selector(object) || object.purgedAt || !deadline || deadline <= timestamp) {
        continue
      }
      this.media.writeForTest({ ...object, restorableUntil: timestamp, updatedAt: timestamp })
      affectedIds.push(object.id)
      byteSize += object.byteSize
    }
    return { affectedIds, byteSize }
  }

  /** Walks derived children the way the real cascade does. */
  private cascade(
    accountId: string,
    ids: string[],
    apply: (object: MediaObject) => MediaObject | undefined,
  ): StorageMutationOutcome {
    const affectedIds: string[] = []
    let byteSize = 0
    let frontier = ids

    for (let depth = 0; depth < 4 && frontier.length > 0; depth += 1) {
      const current = frontier
      const next: string[] = []
      for (const object of this.accountObjects(accountId)) {
        const selected = depth === 0
          ? current.includes(object.id)
          : Boolean(object.parentMediaObjectId && current.includes(object.parentMediaObjectId))
        if (!selected) {
          continue
        }
        const updated = apply(object)
        if (!updated) {
          continue
        }
        this.media.writeForTest(updated)
        affectedIds.push(object.id)
        byteSize += object.byteSize
        next.push(object.id)
      }
      frontier = next
    }

    return { affectedIds, byteSize }
  }

  private matchesState(object: MediaObject, query: StorageObjectListQuery, nowIso: string): boolean {
    const state: StorageObjectStateFilter | undefined = query.state
    if (!state) {
      return query.includeDeleted || !object.deletedAt
    }
    const lifecycle = lifecycleStateOf(object, nowIso)
    if (state === 'all') return true
    if (state === 'in_bin') return lifecycle === 'trashed' || lifecycle === 'pending_purge'
    return lifecycle === state
  }

  private accountObjects(accountId: string): MediaObject[] {
    return this.media.listAllForTest().filter((object) => object.accountId === accountId)
  }
}

const toStorageObject = (object: MediaObject, nowIso: string): StorageObject => ({
  byteSize: object.byteSize,
  createdAt: object.createdAt,
  ...(object.deletedAt ? { deletedAt: object.deletedAt } : {}),
  ...(object.deleteOrigin ? { deleteOrigin: object.deleteOrigin } : {}),
  ...(object.durationSeconds === undefined ? {} : { durationSeconds: object.durationSeconds }),
  ...(object.height === undefined ? {} : { height: object.height }),
  id: object.id,
  kind: object.kind,
  lifecycleState: lifecycleStateOf(object, nowIso),
  ...(object.mimeType ? { mimeType: object.mimeType } : {}),
  origin: object.origin,
  ...(object.purgedAt ? { purgedAt: object.purgedAt } : {}),
  purpose: object.purpose,
  ...(object.restorableUntil ? { restorableUntil: object.restorableUntil } : {}),
  ...(object.sourceTaskId ? { sourceTaskId: object.sourceTaskId } : {}),
  status: object.status,
  storageKey: object.storageKey,
  ...(object.width === undefined ? {} : { width: object.width }),
  ...(object.workflowId ? { workflowId: object.workflowId } : {}),
})

const comparatorFor =
  (sort: StorageObjectListQuery['sort']) => (left: MediaObject, right: MediaObject): number => {
    switch (sort) {
      case 'created_asc':
        return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
      case 'size_asc':
        return left.byteSize - right.byteSize || left.id.localeCompare(right.id)
      case 'size_desc':
        return right.byteSize - left.byteSize || right.id.localeCompare(left.id)
      case 'deleted_asc':
        return (left.deletedAt ?? '').localeCompare(right.deletedAt ?? '') || left.id.localeCompare(right.id)
      case 'deleted_desc':
        return (right.deletedAt ?? '').localeCompare(left.deletedAt ?? '') || right.id.localeCompare(left.id)
      default:
        return right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
    }
  }

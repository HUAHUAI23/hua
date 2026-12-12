import type { CanvasMediaReference } from './canvas-media-references'
import type {
  StorageBreakdown,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageCleanupScope,
  StorageDeleteOrigin,
  StorageObject,
  StorageObjectListQuery,
  StorageReference,
  StorageRetentionPolicy,
} from '@mina/contracts/modules/storage'

export interface StorageUsageTotals {
  byKind: StorageBreakdown[]
  byPurpose: StorageBreakdown[]
  objectCount: number
  /** Unrecoverable but still occupying the bucket. */
  pendingPurgeBytes: number
  pendingPurgeObjectCount: number
  trashBytes: number
  trashObjectCount: number
  usedBytes: number
}

export interface StorageObjectListResult {
  items: StorageObject[]
  /** Bytes across the whole filtered set, not only the page on screen. */
  totalBytes: number
  totalCount: number
}

export interface TrashStorageObjectsInput {
  accountId: string
  deletedByUserId: string
  ids: string[]
  origin: StorageDeleteOrigin
  /** Frozen deadline, computed once from the policy in force right now. */
  restorableUntilIso: string
  timestamp: string
}

export interface StorageObjectIdsInput {
  accountId: string
  ids: string[]
  timestamp: string
}

export interface StorageMutationOutcome {
  affectedIds: string[]
  byteSize: number
}

export interface StoragePurgeCandidate {
  accountId: string
  byteSize: number
  id: string
  storageKey: string
}

export interface StoragePurgeScope {
  accountId?: string
  /** Objects that stopped being restorable at or before this instant. */
  cutoffIso: string
}

export interface StoragePurgePreview {
  eligibleBytes: number
  eligibleObjectCount: number
  nextEligibleAt?: string
  pendingPurgeBytes: number
  pendingPurgeObjectCount: number
  trashedBytes: number
  trashedObjectCount: number
}

export interface StoredStoragePolicy {
  policy: StorageRetentionPolicy
  revision: number
  updatedAt: string
}

export interface CreateStorageCleanupRunInput {
  accountId?: string
  graceDays: number
  id: string
  reason?: string
  requestedByUserId?: string
  retentionDays: number
  scope: StorageCleanupScope
  startedAt: string
  trigger: StorageCleanupRun['trigger']
}

export interface FinishStorageCleanupRunInput {
  byteSize: number
  errorMessage?: string
  failureCount: number
  finishedAt: string
  id: string
  objectCount: number
  status: Exclude<StorageCleanupRun['status'], 'running'>
}

export interface StorageRepository {
  /** Rejects with a recognisable unique violation when a run is already live. */
  createCleanupRun(input: CreateStorageCleanupRunInput): Promise<StorageCleanupRun>
  finishCleanupRun(input: FinishStorageCleanupRunInput): Promise<void>
  listCleanupRuns(query: StorageCleanupRunListQuery): Promise<{ items: StorageCleanupRun[]; totalCount: number }>
  /** Fails runs whose process died holding the mutex, so the sweep can resume. */
  failStaleCleanupRuns(staleBeforeIso: string, finishedAt: string): Promise<number>

  claimPurgeBatch(scope: StoragePurgeScope & { limit: number }): Promise<StoragePurgeCandidate[]>
  markPurged(ids: string[], timestamp: string): Promise<void>
  previewPurge(scope: StoragePurgeScope & { accountId?: string }): Promise<StoragePurgePreview>

  countReferences(mediaObjectId: string): Promise<StorageReference[]>
  /** Replaces a workflow's projected canvas references with the current set. */
  replaceCanvasReferences(workflowId: string, references: CanvasMediaReference[]): Promise<void>
  /** Storage keys this account has rows for, live or tombstoned. */
  listKnownStorageKeys(accountId: string): Promise<Set<string>>
  /** Ends the grace window on the oldest deletions until the bin fits again. */
  expireOldestTrashed(input: {
    accountId: string
    maxTrashBytes: number
    timestamp: string
  }): Promise<StorageMutationOutcome>
  /** Account-scoped, and spans every lifecycle state including tombstones. */
  findObject(accountId: string, mediaObjectId: string): Promise<StorageObject | undefined>
  getPolicy(): Promise<StoredStoragePolicy | undefined>
  getUsage(accountId: string): Promise<StorageUsageTotals>
  listObjects(accountId: string, query: StorageObjectListQuery): Promise<StorageObjectListResult>
  /** Compare-and-swap; false means the caller read a stale revision. */
  savePolicy(input: {
    actorUserId: string
    expectedRevision: number
    policy: StorageRetentionPolicy
    revision: number
    updatedAt: string
  }): Promise<boolean>

  /** Moves objects, and everything derived from them, into the recycle bin. */
  trash(input: TrashStorageObjectsInput): Promise<StorageMutationOutcome>
  restore(input: StorageObjectIdsInput): Promise<StorageMutationOutcome>
  /** Ends the grace window now, which is what "delete permanently" means. */
  expireNow(input: StorageObjectIdsInput): Promise<StorageMutationOutcome>
  /** Every object of an account whose grace window is still open. */
  expireAllTrashed(input: { accountId: string; timestamp: string }): Promise<StorageMutationOutcome>
}

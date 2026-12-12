/**
 * Storage space management: the lifecycle a stored file moves through, the
 * lists both the owner and an administrator read it from, and the retention
 * policy that decides when its bytes actually leave the bucket.
 *
 * One vocabulary is shared by the account and administration surfaces on
 * purpose: they are two views of the same `media_objects` rows, and a second
 * set of names would let the two drift.
 */
import { z } from 'zod'
export * from './runtime-retention.schemas'

import {
  MediaObjectKindSchema,
  MediaObjectOriginSchema,
  MediaObjectPurposeSchema,
  MediaObjectStatusSchema,
} from '../media/media-object.schemas'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * Where a stored object is in its life, resolved on the server. The client is
 * never asked to compare its own clock against a deadline: a browser an hour
 * behind would otherwise offer "restore" on a file the purge sweep has already
 * stopped protecting.
 */
export const StorageLifecycleStateSchema = z.enum([
  /** Counts against the quota and can be read. */
  'live',
  /** In the recycle bin and restorable by its owner until `restorableUntil`. */
  'trashed',
  /** Past the grace window: no longer restorable, bytes not yet reclaimed. */
  'pending_purge',
  /** Bytes are gone from object storage; the row survives as a tombstone. */
  'purged',
])

/** Who moved the object out of the live set. */
export const StorageDeleteOriginSchema = z.enum(['user', 'admin', 'system', 'overage'])

export const StorageObjectSchema = z.object({
  byteSize: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.optional(),
  deleteOrigin: StorageDeleteOriginSchema.optional(),
  /** The asset-library name when the object has one, for a human-readable row. */
  displayName: z.string().min(1).optional(),
  durationSeconds: z.number().nonnegative().optional(),
  height: z.number().int().positive().optional(),
  id: z.string().min(1),
  kind: MediaObjectKindSchema,
  lifecycleState: StorageLifecycleStateSchema,
  mimeType: z.string().min(1).optional(),
  origin: MediaObjectOriginSchema,
  purgedAt: IsoDateTimeSchema.optional(),
  purpose: MediaObjectPurposeSchema,
  /** Frozen when the object was trashed, so a policy change cannot move it. */
  restorableUntil: IsoDateTimeSchema.optional(),
  sourceTaskId: z.string().min(1).optional(),
  status: MediaObjectStatusSchema,
  storageKey: z.string().min(1),
  width: z.number().int().positive().optional(),
  workflowId: z.string().min(1).optional(),
})

/** How much of one media class an account is holding. */
export const StorageBreakdownSchema = z.object({
  byteSize: z.number().int().nonnegative(),
  key: z.string().min(1),
  objectCount: z.number().int().nonnegative(),
})

export const StorageObjectSortSchema = z.enum([
  'created_desc',
  'created_asc',
  'size_desc',
  'size_asc',
  'deleted_desc',
  'deleted_asc',
])

/**
 * `in_bin` is what a person means by "the recycle bin": everything deleted
 * whose bytes are still there, restorable or not. `all` spans every state
 * including tombstones; the default is the live set.
 */
export const StorageObjectStateFilterSchema = z.enum([
  'live',
  'trashed',
  'pending_purge',
  'in_bin',
  'purged',
  'all',
])

/**
 * A query string carries booleans as text, and `Boolean("false")` is `true` —
 * so the flag is read from the literal, never coerced.
 */
const QueryBooleanSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0', ''])])
  .transform((value) => (typeof value === 'boolean' ? value : value === 'true' || value === '1'))

export const StorageObjectListQuerySchema = z.object({
  /** Retained for the administration console's original boolean filter. */
  includeDeleted: QueryBooleanSchema.default(false),
  kind: MediaObjectKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  minBytes: z.coerce.number().int().nonnegative().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  origin: MediaObjectOriginSchema.optional(),
  purpose: MediaObjectPurposeSchema.optional(),
  /** Matches media object id, storage key, mime type and source task id. */
  search: z.string().trim().min(1).max(200).optional(),
  sort: StorageObjectSortSchema.default('created_desc'),
  state: StorageObjectStateFilterSchema.optional(),
  status: MediaObjectStatusSchema.optional(),
})

export const StorageObjectListResponseSchema = z.object({
  items: z.array(StorageObjectSchema),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  /** Bytes across the whole filtered set, not only the page on screen. */
  totalBytes: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
})

/**
 * Where an account's quota comes from: an administrator's explicit ceiling on the account, the
 * membership tier it is on (or the default tier), or the platform default.
 */
export const StorageQuotaSourceSchema = z.enum(['account', 'tier', 'platform'])

/**
 * An account whose live files are over its quota — usually a membership that ran out, or a quota
 * that was lowered. Uploads and new generations stop at once; when the grace period ends the
 * newest files go into the recycle bin until what is left fits, so what the account keeps is what
 * it had first.
 */
export const StorageOverageSchema = z.object({
  since: IsoDateTimeSchema,
  excessBytes: z.number().int().positive(),
  /** Absent while the platform's overage cleanup is switched off. */
  cleanupAt: IsoDateTimeSchema.optional(),
})

/**
 * Everything the storage screens need in one read: what counts against the
 * quota, what is waiting in the bin, and what is already unrecoverable but
 * still occupying the bucket.
 */
export const StorageUsageSchema = z.object({
  byKind: z.array(StorageBreakdownSchema),
  byPurpose: z.array(StorageBreakdownSchema),
  /** How long a deletion stays restorable, so the UI can say it up front. */
  graceDays: z.number().int().nonnegative(),
  objectCount: z.number().int().nonnegative(),
  /** Unrecoverable, bytes still held until the cleanup sweep reaches them. */
  pendingPurgeBytes: z.number().int().nonnegative(),
  pendingPurgeObjectCount: z.number().int().nonnegative(),
  planName: z.string().min(1),
  purgeAfterDays: z.number().int().nonnegative(),
  quotaBytes: z.number().int().nonnegative(),
  quotaSource: StorageQuotaSourceSchema,
  /**
   * The quota once the current membership ends, when that is smaller than today's: what the
   * account falls back to, so the membership page can say so before it happens.
   */
  fallback: z.object({ quotaBytes: z.number().int().nonnegative(), at: IsoDateTimeSchema }).optional(),
  /** The space without a membership: the account's own ceiling, else the default tier's, else the platform's. */
  baseQuotaBytes: z.number().int().nonnegative(),
  /** Present while the live files are over the quota. */
  overage: StorageOverageSchema.optional(),
  /** How long an account may stay over its quota before the sweep clears the excess; absent while that cleanup is off. */
  overageGraceDays: z.number().int().positive().optional(),
  /** How long files that cleanup moves stay restorable; absent while it is off. */
  overageRestoreDays: z.number().int().positive().optional(),
  trashBytes: z.number().int().nonnegative(),
  trashObjectCount: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
})

export const StorageUsageResponseSchema = z.object({ item: StorageUsageSchema })

/**
 * Bulk selection is the normal case on a storage screen, so every mutation
 * takes a list. The ceiling keeps one request from locking an unbounded number
 * of rows behind the purge sweep.
 */
export const StorageObjectIdsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
})

export const StorageMutationResultSchema = z.object({
  affectedCount: z.number().int().nonnegative(),
  /** Bytes moved by this operation, for the "freed 1.2 GB" confirmation. */
  byteSize: z.number().int().nonnegative(),
  /** Ids the request asked for that were not in an eligible state. */
  skippedIds: z.array(z.string().min(1)),
})

export const StorageMutationResponseSchema = z.object({ item: StorageMutationResultSchema })

/** Which product surface still points at a stored object. */
export const StorageReferenceSurfaceSchema = z.enum([
  'asset_library',
  'story_asset_image',
  'story_asset_voice',
  'chat_attachment',
  'task_resource',
  'canvas_node',
  'style_library',
  'market_listing',
  'community',
  'workspace_promotion',
])

export const StorageReferenceSchema = z.object({
  count: z.number().int().nonnegative(),
  /** A few human-readable names, enough to recognise what breaks. */
  samples: z.array(z.string().min(1)),
  surface: StorageReferenceSurfaceSchema,
})

export const StorageObjectUsageSchema = z.object({
  mediaObjectId: z.string().min(1),
  references: z.array(StorageReferenceSchema),
  /**
   * True when canvas references could not be counted exactly, which is the
   * case until the canvas reference projection has caught up.
   */
  canvasReferencesApproximate: z.boolean(),
  totalReferenceCount: z.number().int().nonnegative(),
})

export const StorageObjectUsageResponseSchema = z.object({ item: StorageObjectUsageSchema })

/**
 * Two independent knobs. `trashGraceDays` is a promise to the user and is
 * frozen onto each row when it is deleted; `purgeAfterDays` is a platform cost
 * policy measured from the moment the object stopped being restorable, and
 * applies to whatever is still queued when it changes.
 */
export const StorageRetentionPolicySchema = z.object({
  autoPurgeEnabled: z.boolean(),
  /**
   * How much of an account's quota its recycle bin may hold, as a fraction.
   * A trashed file stops counting against the quota, so without a ceiling an
   * account can hold unbounded real storage by deleting and re-uploading. When
   * the bin goes over, the oldest deletions lose their remaining grace. `0`
   * turns the ceiling off. Files the overage cleanup moved neither count
   * towards it nor lose their grace to it.
   */
  maxTrashRatio: z.number().min(0).max(10),
  purgeAfterDays: z.number().int().min(0).max(3650),
  /** Rows claimed per sweep, so one tick cannot hold the table. */
  sweepBatchSize: z.number().int().min(1).max(5000),
  trashGraceDays: z.number().int().min(0).max(365),
  /**
   * Over-quota cleanup. An account over its quota for `overageGraceDays` has its newest live files
   * moved into the recycle bin (their own grace still applies) until the rest fits. Off: accounts
   * may stay over indefinitely, only blocked from adding more.
   */
  overageCleanupEnabled: z.boolean().default(true),
  overageGraceDays: z.number().int().min(1).max(365).default(30),
  /**
   * How long files the overage cleanup moved stay restorable — the owner's chance to renew and take
   * them back. Separate from `trashGraceDays`, and outside the recycle-bin ceiling, so the owner's
   * own deletions can never cut it short.
   */
  overageRestoreDays: z.number().int().min(1).max(365).default(7),
})

export const StorageRetentionPolicyViewSchema = z.object({
  policy: StorageRetentionPolicySchema,
  revision: z.number().int().nonnegative(),
  source: z.enum(['database', 'default']),
  updatedAt: IsoDateTimeSchema.optional(),
})

export const StorageRetentionPolicyResponseSchema = z.object({
  item: StorageRetentionPolicyViewSchema,
})

export const UpdateStorageRetentionPolicySchema = StorageRetentionPolicySchema.extend({
  expectedRevision: z.number().int().nonnegative(),
})

export const StorageCleanupTriggerSchema = z.enum(['scheduled', 'manual'])
export const StorageCleanupScopeSchema = z.enum(['platform', 'account'])
export const StorageCleanupRunStatusSchema = z.enum(['running', 'succeeded', 'partial', 'failed'])

export const StorageCleanupRunSchema = z.object({
  accountId: z.string().min(1).optional(),
  /** Bytes actually removed from object storage by this run. */
  byteSize: z.number().int().nonnegative(),
  failureCount: z.number().int().nonnegative(),
  finishedAt: IsoDateTimeSchema.optional(),
  graceDays: z.number().int().nonnegative(),
  id: z.string().min(1),
  objectCount: z.number().int().nonnegative(),
  reason: z.string().min(1).optional(),
  requestedByUserId: z.string().min(1).optional(),
  /** The retention the run was decided by, kept so history stays readable. */
  retentionDays: z.number().int().nonnegative(),
  scope: StorageCleanupScopeSchema,
  startedAt: IsoDateTimeSchema,
  status: StorageCleanupRunStatusSchema,
  trigger: StorageCleanupTriggerSchema,
})

export const StorageCleanupRunResponseSchema = z.object({ item: StorageCleanupRunSchema })

export const StorageCleanupRunListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
})

export const StorageCleanupRunListResponseSchema = z.object({
  items: z.array(StorageCleanupRunSchema),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
})

/** What a cleanup would remove right now, so the button is never a guess. */
export const StorageCleanupPreviewSchema = z.object({
  eligibleBytes: z.number().int().nonnegative(),
  eligibleObjectCount: z.number().int().nonnegative(),
  /** When the next not-yet-eligible object becomes eligible. */
  nextEligibleAt: IsoDateTimeSchema.optional(),
  pendingPurgeBytes: z.number().int().nonnegative(),
  pendingPurgeObjectCount: z.number().int().nonnegative(),
  policy: StorageRetentionPolicySchema,
  trashedBytes: z.number().int().nonnegative(),
  trashedObjectCount: z.number().int().nonnegative(),
})

export const StorageCleanupPreviewResponseSchema = z.object({ item: StorageCleanupPreviewSchema })

/**
 * A file in the bucket with no row behind it: an upload whose record failed to
 * commit. Reported before anything is deleted, because a key the database does
 * not know about is exactly the case where a mistake is unrecoverable.
 */
export const StorageOrphanScanSchema = z.object({
  /** False reports what would be removed without touching the bucket. */
  deleteOrphans: z.boolean().default(false),
  /** Ignores objects written within this window, which may still be in flight. */
  minimumAgeMinutes: z.number().int().min(0).max(10_080).default(60),
})

export const StorageOrphanScanResultSchema = z.object({
  byteSize: z.number().int().nonnegative(),
  deleted: z.boolean(),
  /** A few keys, enough to recognise what the scan found. */
  samples: z.array(z.string().min(1)),
  scannedCount: z.number().int().nonnegative(),
  orphanCount: z.number().int().nonnegative(),
})

export const StorageOrphanScanResponseSchema = z.object({ item: StorageOrphanScanResultSchema })

export const StartStorageCleanupSchema = z.object({
  /** Caps one manual run; the remainder is picked up by the next one. */
  limit: z.number().int().min(1).max(20_000).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  userId: z.string().min(1).optional(),
}).superRefine((value, context) => {
  if (value.userId !== undefined && value.userId.trim() === '') {
    context.addIssue({ code: 'custom', message: 'A user id is required for an account cleanup.', path: ['userId'] })
  }
})

export type StartStorageCleanupInput = z.infer<typeof StartStorageCleanupSchema>
export type StorageBreakdown = z.infer<typeof StorageBreakdownSchema>
export type StorageCleanupPreview = z.infer<typeof StorageCleanupPreviewSchema>
export type StorageCleanupPreviewResponse = z.infer<typeof StorageCleanupPreviewResponseSchema>
export type StorageCleanupRunListResponse = z.infer<typeof StorageCleanupRunListResponseSchema>
export type StorageCleanupRunResponse = z.infer<typeof StorageCleanupRunResponseSchema>
export type StorageMutationResponse = z.infer<typeof StorageMutationResponseSchema>
export type StorageObjectUsageResponse = z.infer<typeof StorageObjectUsageResponseSchema>
export type StorageOverage = z.infer<typeof StorageOverageSchema>
export type StorageQuotaSource = z.infer<typeof StorageQuotaSourceSchema>
export type StorageRetentionPolicyResponse = z.infer<typeof StorageRetentionPolicyResponseSchema>
export type StorageUsageResponse = z.infer<typeof StorageUsageResponseSchema>
export type StorageCleanupRun = z.infer<typeof StorageCleanupRunSchema>
export type StorageCleanupRunListQuery = z.infer<typeof StorageCleanupRunListQuerySchema>
export type StorageCleanupRunStatus = z.infer<typeof StorageCleanupRunStatusSchema>
export type StorageCleanupScope = z.infer<typeof StorageCleanupScopeSchema>
export type StorageCleanupTrigger = z.infer<typeof StorageCleanupTriggerSchema>
export type StorageDeleteOrigin = z.infer<typeof StorageDeleteOriginSchema>
export type StorageLifecycleState = z.infer<typeof StorageLifecycleStateSchema>
export type StorageMutationResult = z.infer<typeof StorageMutationResultSchema>
export type StorageObject = z.infer<typeof StorageObjectSchema>
export type StorageObjectIdsInput = z.infer<typeof StorageObjectIdsSchema>
export type StorageObjectListQuery = z.infer<typeof StorageObjectListQuerySchema>
export type StorageObjectListResponse = z.infer<typeof StorageObjectListResponseSchema>
export type StorageObjectSort = z.infer<typeof StorageObjectSortSchema>
export type StorageObjectStateFilter = z.infer<typeof StorageObjectStateFilterSchema>
export type StorageObjectUsage = z.infer<typeof StorageObjectUsageSchema>
export type StorageOrphanScanInput = z.infer<typeof StorageOrphanScanSchema>
export type StorageOrphanScanResponse = z.infer<typeof StorageOrphanScanResponseSchema>
export type StorageOrphanScanResult = z.infer<typeof StorageOrphanScanResultSchema>
export type StorageReference = z.infer<typeof StorageReferenceSchema>
export type StorageReferenceSurface = z.infer<typeof StorageReferenceSurfaceSchema>
export type StorageRetentionPolicy = z.infer<typeof StorageRetentionPolicySchema>
export type StorageRetentionPolicyView = z.infer<typeof StorageRetentionPolicyViewSchema>
export type StorageUsage = z.infer<typeof StorageUsageSchema>
export type UpdateStorageRetentionPolicyInput = z.infer<typeof UpdateStorageRetentionPolicySchema>

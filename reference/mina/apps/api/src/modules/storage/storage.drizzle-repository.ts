import type {
  StorageBreakdown,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageObject,
  StorageObjectListQuery,
  StorageObjectStateFilter,
  StorageReference,
  StorageReferenceSurface,
  StorageRetentionPolicy,
} from '@mina/contracts/modules/storage'
import { StorageCleanupRunSchema, StorageObjectSchema, StorageRetentionPolicySchema } from '@mina/contracts/modules/storage'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import {
  assetLibraryItems,
  canvasMediaReferences,
  chatMessageAttachments,
  mediaObjects,
  storageCleanupRuns,
  storageSettings,
  storyAssetImages,
  storyAssetVoices,
  styleLibraryTemplateMedia,
  marketListingVersions,
  marketListings,
  styleLibraryTemplates,
  systemSettings,
  taskResources,
} from '../../db/schema'
import { COMMUNITY_SETTING_KEY } from '../community/community.service'
import { WORKSPACE_PROMOTIONS_SETTING_KEY } from '../workspace-promotions/workspace-promotions.service'
import type { CanvasMediaReference } from './canvas-media-references'
import { lifecycleStateOf, STORAGE_SETTINGS_ID } from './storage-policy'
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
} from './storage.repository'

const toIso = (value: Date): string => value.toISOString()
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`)

/**
 * The end of the grace window. Rows written before the recycle bin existed have
 * no deadline of their own, so they fall back to their deletion instant, which
 * places them straight into the purge queue instead of resurrecting them.
 */
const deadline = sql`coalesce(${mediaObjects.restorableUntil}, ${mediaObjects.deletedAt})`

/**
 * A raw `Date` interpolated into a `sql` template reaches the driver without
 * a column encoder to convert it, so instants are bound as text and cast here.
 */
const instant = (value: Date | string): SQL =>
  sql`${typeof value === 'string' ? value : value.toISOString()}::timestamptz`

/** Live means "counts against the quota": ready, undeleted bytes. */
const liveCondition = and(eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt))
const inBin = and(isNotNull(mediaObjects.deletedAt), isNull(mediaObjects.purgedAt))

type BreakdownRow = { byteSize: string | number | null; key: string | null; objectCount: number | string }

const breakdownFromRows = (rows: BreakdownRow[]): StorageBreakdown[] =>
  rows
    .filter((row): row is BreakdownRow & { key: string } => Boolean(row.key))
    .map((row) => ({
      byteSize: Number(row.byteSize ?? 0),
      key: row.key,
      objectCount: Number(row.objectCount),
    }))
    .sort((left, right) => right.byteSize - left.byteSize)

/** The asset-library name, when the object has one, without multiplying rows. */
const displayNameExpression = sql<string | null>`(
  select ${assetLibraryItems.displayName}
  from ${assetLibraryItems}
  where ${assetLibraryItems.mediaObjectId} = ${mediaObjects.id}
    and ${assetLibraryItems.deletedAt} is null
  order by ${assetLibraryItems.createdAt}
  limit 1
)`

const stateCondition = (state: StorageObjectStateFilter, now: Date): SQL | undefined => {
  switch (state) {
    case 'live':
      return isNull(mediaObjects.deletedAt)
    case 'trashed':
      return and(inBin, sql`${deadline} > ${instant(now)}`)
    case 'pending_purge':
      return and(inBin, sql`${deadline} <= ${instant(now)}`)
    case 'in_bin':
      return inBin
    case 'purged':
      return isNotNull(mediaObjects.purgedAt)
    default:
      return undefined
  }
}

export class DrizzleStorageRepository implements StorageRepository {
  constructor(private readonly db: MinaDbClient) {}

  async getUsage(accountId: string): Promise<StorageUsageTotals> {
    const now = instant(new Date())
    const byteSize = sql<string>`coalesce(sum(${mediaObjects.byteSize}), 0)`
    const objectCount = sql<number>`count(*)::int`
    const live = and(eq(mediaObjects.accountId, accountId), liveCondition)

    const [totals, byKind, byPurpose] = await Promise.all([
      this.db
        .select({
          objectCount: sql<number>`count(*) filter (where ${mediaObjects.status} = 'ready' and ${mediaObjects.deletedAt} is null)::int`,
          pendingPurgeBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${mediaObjects.deletedAt} is not null and ${mediaObjects.purgedAt} is null and ${deadline} <= ${now}), 0)`,
          pendingPurgeObjectCount: sql<number>`count(*) filter (where ${mediaObjects.deletedAt} is not null and ${mediaObjects.purgedAt} is null and ${deadline} <= ${now})::int`,
          trashBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${mediaObjects.deletedAt} is not null and ${mediaObjects.purgedAt} is null and ${deadline} > ${now}), 0)`,
          trashObjectCount: sql<number>`count(*) filter (where ${mediaObjects.deletedAt} is not null and ${mediaObjects.purgedAt} is null and ${deadline} > ${now})::int`,
          usedBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${mediaObjects.status} = 'ready' and ${mediaObjects.deletedAt} is null), 0)`,
        })
        .from(mediaObjects)
        .where(eq(mediaObjects.accountId, accountId)),
      this.db
        .select({ byteSize, key: mediaObjects.kind, objectCount })
        .from(mediaObjects)
        .where(live)
        .groupBy(mediaObjects.kind),
      this.db
        .select({ byteSize, key: mediaObjects.purpose, objectCount })
        .from(mediaObjects)
        .where(live)
        .groupBy(mediaObjects.purpose),
    ])

    return {
      byKind: breakdownFromRows(byKind),
      byPurpose: breakdownFromRows(byPurpose),
      objectCount: Number(totals[0]?.objectCount ?? 0),
      pendingPurgeBytes: Number(totals[0]?.pendingPurgeBytes ?? 0),
      pendingPurgeObjectCount: Number(totals[0]?.pendingPurgeObjectCount ?? 0),
      trashBytes: Number(totals[0]?.trashBytes ?? 0),
      trashObjectCount: Number(totals[0]?.trashObjectCount ?? 0),
      usedBytes: Number(totals[0]?.usedBytes ?? 0),
    }
  }

  async listObjects(accountId: string, query: StorageObjectListQuery): Promise<StorageObjectListResult> {
    const now = new Date()
    const where = buildObjectFilter(accountId, query, now)
    const [totals] = await this.db
      .select({
        totalBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}), 0)`,
        totalCount: sql<number>`count(*)::int`,
      })
      .from(mediaObjects)
      .where(where)

    const rows = await this.db
      .select({ displayName: displayNameExpression, media: mediaObjects })
      .from(mediaObjects)
      .where(where)
      .orderBy(...listOrderBy(query.sort))
      .limit(query.limit)
      .offset(query.offset)

    const nowIso = toIso(now)
    return {
      items: rows.map((row) => storageObjectFromRow(row.media, row.displayName, nowIso)),
      totalBytes: Number(totals?.totalBytes ?? 0),
      totalCount: totals?.totalCount ?? 0,
    }
  }

  /**
   * Trashing walks down `parentMediaObjectId`: a video's cover and its extracted
   * frames are separate rows with their own storage keys, and leaving them live
   * would keep billing the account for pieces of a file it just deleted.
   */
  async trash(input: TrashStorageObjectsInput): Promise<StorageMutationOutcome> {
    const timestamp = new Date(input.timestamp)
    const restorableUntil = new Date(input.restorableUntilIso)
    const affectedIds: string[] = []
    let byteSize = 0
    let frontier = input.ids

    for (let depth = 0; depth < MAX_DERIVED_DEPTH && frontier.length > 0; depth += 1) {
      const rows = await this.db
        .update(mediaObjects)
        .set({
          deleteOrigin: input.origin,
          deletedAt: timestamp,
          deletedByUserId: input.deletedByUserId,
          restorableUntil,
          status: 'deleted',
          updatedAt: timestamp,
        })
        .where(
          and(
            eq(mediaObjects.accountId, input.accountId),
            depth === 0
              ? inArray(mediaObjects.id, frontier)
              : inArray(mediaObjects.parentMediaObjectId, frontier),
            eq(mediaObjects.status, 'ready'),
            isNull(mediaObjects.deletedAt),
          ),
        )
        .returning({ byteSize: mediaObjects.byteSize, id: mediaObjects.id })

      for (const row of rows) {
        affectedIds.push(row.id)
        byteSize += row.byteSize
      }
      frontier = rows.map((row) => row.id)
    }

    return { affectedIds, byteSize }
  }

  async restore(input: StorageObjectIdsInput): Promise<StorageMutationOutcome> {
    const timestamp = new Date(input.timestamp)
    const affectedIds: string[] = []
    let byteSize = 0
    let frontier = input.ids

    for (let depth = 0; depth < MAX_DERIVED_DEPTH && frontier.length > 0; depth += 1) {
      const rows = await this.db
        .update(mediaObjects)
        .set({
          deleteOrigin: null,
          deletedAt: null,
          deletedByUserId: null,
          restorableUntil: null,
          status: 'ready',
          updatedAt: timestamp,
        })
        .where(
          and(
            eq(mediaObjects.accountId, input.accountId),
            depth === 0
              ? inArray(mediaObjects.id, frontier)
              : inArray(mediaObjects.parentMediaObjectId, frontier),
            eq(mediaObjects.status, 'deleted'),
            isNull(mediaObjects.purgedAt),
            // Past the deadline the bytes are already queued for deletion, and
            // may be gone before this row is read again. Restoring then would
            // hand the owner a file that resolves to nothing.
            sql`${deadline} > ${instant(timestamp)}`,
          ),
        )
        .returning({ byteSize: mediaObjects.byteSize, id: mediaObjects.id })

      for (const row of rows) {
        affectedIds.push(row.id)
        byteSize += row.byteSize
      }
      frontier = rows.map((row) => row.id)
    }

    return { affectedIds, byteSize }
  }

  /**
   * Derived frames and covers follow their source here too: ending the window
   * on a video while its cover stayed restorable would leave the purge deleting
   * one and keeping the other.
   */
  async expireNow(input: StorageObjectIdsInput): Promise<StorageMutationOutcome> {
    const affectedIds: string[] = []
    let byteSize = 0
    let frontier = input.ids

    for (let depth = 0; depth < MAX_DERIVED_DEPTH && frontier.length > 0; depth += 1) {
      const outcome = await this.expire(
        and(
          eq(mediaObjects.accountId, input.accountId),
          depth === 0 ? inArray(mediaObjects.id, frontier) : inArray(mediaObjects.parentMediaObjectId, frontier),
        ),
        input.timestamp,
      )
      affectedIds.push(...outcome.affectedIds)
      byteSize += outcome.byteSize
      frontier = outcome.affectedIds
    }

    return { affectedIds, byteSize }
  }

  async expireAllTrashed(input: { accountId: string; timestamp: string }): Promise<StorageMutationOutcome> {
    return this.expire(eq(mediaObjects.accountId, input.accountId), input.timestamp)
  }

  private async expire(scope: SQL | undefined, timestampIso: string): Promise<StorageMutationOutcome> {
    const timestamp = new Date(timestampIso)
    const rows = await this.db
      .update(mediaObjects)
      .set({ restorableUntil: timestamp, updatedAt: timestamp })
      .where(and(scope, inBin, sql`${deadline} > ${instant(timestamp)}`))
      .returning({ byteSize: mediaObjects.byteSize, id: mediaObjects.id })
    return {
      affectedIds: rows.map((row) => row.id),
      byteSize: rows.reduce((total, row) => total + row.byteSize, 0),
    }
  }

  /**
   * One batch of the purge queue. No row lock is taken: the cleanup run table
   * carries a unique index on the live run, so exactly one sweep can be in
   * flight platform-wide, and a lock held across object-storage deletes would
   * be held for the length of a network round trip per file.
   */
  async claimPurgeBatch(scope: StoragePurgeScope & { limit: number }): Promise<StoragePurgeCandidate[]> {
    const rows = await this.db
      .select({
        accountId: mediaObjects.accountId,
        byteSize: mediaObjects.byteSize,
        id: mediaObjects.id,
        storageKey: mediaObjects.storageKey,
      })
      .from(mediaObjects)
      .where(purgeEligible(scope))
      .orderBy(asc(deadline), asc(mediaObjects.id))
      .limit(scope.limit)
    return rows
  }

  async markPurged(ids: string[], timestamp: string): Promise<void> {
    if (ids.length === 0) return
    const at = new Date(timestamp)
    await this.db
      .update(mediaObjects)
      .set({ purgedAt: at, status: 'deleted', updatedAt: at })
      .where(and(inArray(mediaObjects.id, ids), isNull(mediaObjects.purgedAt)))
  }

  async previewPurge(scope: StoragePurgeScope): Promise<StoragePurgePreview> {
    const now = instant(scope.cutoffIso)
    const account = scope.accountId ? eq(mediaObjects.accountId, scope.accountId) : undefined
    const [row] = await this.db
      .select({
        eligibleBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${deadline} <= ${now}), 0)`,
        eligibleObjectCount: sql<number>`count(*) filter (where ${deadline} <= ${now})::int`,
        nextEligibleAt: sql<Date | null>`min(${deadline}) filter (where ${deadline} > ${now})`,
        totalBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}), 0)`,
        totalCount: sql<number>`count(*)::int`,
      })
      .from(mediaObjects)
      .where(and(account, inBin))

    // The cutoff is already "now minus the retention", so anything not eligible
    // for purge is still inside one of the two windows. Splitting them needs the
    // real clock, not the cutoff.
    const realNow = instant(new Date())
    const [windows] = await this.db
      .select({
        pendingPurgeBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${deadline} <= ${realNow}), 0)`,
        pendingPurgeObjectCount: sql<number>`count(*) filter (where ${deadline} <= ${realNow})::int`,
        trashedBytes: sql<string>`coalesce(sum(${mediaObjects.byteSize}) filter (where ${deadline} > ${realNow}), 0)`,
        trashedObjectCount: sql<number>`count(*) filter (where ${deadline} > ${realNow})::int`,
      })
      .from(mediaObjects)
      .where(and(account, inBin))

    const nextEligible = row?.nextEligibleAt ? new Date(row.nextEligibleAt) : undefined
    return {
      eligibleBytes: Number(row?.eligibleBytes ?? 0),
      eligibleObjectCount: Number(row?.eligibleObjectCount ?? 0),
      ...(nextEligible ? { nextEligibleAt: toIso(nextEligible) } : {}),
      pendingPurgeBytes: Number(windows?.pendingPurgeBytes ?? 0),
      pendingPurgeObjectCount: Number(windows?.pendingPurgeObjectCount ?? 0),
      trashedBytes: Number(windows?.trashedBytes ?? 0),
      trashedObjectCount: Number(windows?.trashedObjectCount ?? 0),
    }
  }

  /**
   * What still points at this object. Canvas nodes are not here: their media
   * references live inside Yjs updates, not in a joinable table, which is why
   * the response says so rather than reporting a confident zero.
   */
  async countReferences(mediaObjectId: string): Promise<StorageReference[]> {
    const [assets, images, voices, attachments, resources, canvasNodes, styleTemplates, marketDraftCovers, marketCovers, community, workspacePromotions] = await Promise.all([
      this.db
        .select({ label: assetLibraryItems.displayName })
        .from(assetLibraryItems)
        .where(and(eq(assetLibraryItems.mediaObjectId, mediaObjectId), isNull(assetLibraryItems.deletedAt)))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: storyAssetImages.refKey })
        .from(storyAssetImages)
        .where(and(eq(storyAssetImages.mediaObjectId, mediaObjectId), isNull(storyAssetImages.deletedAt)))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: storyAssetVoices.refKey })
        .from(storyAssetVoices)
        .where(and(eq(storyAssetVoices.mediaObjectId, mediaObjectId), isNull(storyAssetVoices.deletedAt)))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: chatMessageAttachments.messageId })
        .from(chatMessageAttachments)
        .where(eq(chatMessageAttachments.mediaObjectId, mediaObjectId))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: taskResources.taskId })
        .from(taskResources)
        .where(eq(taskResources.mediaObjectId, mediaObjectId))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: canvasMediaReferences.nodeId })
        .from(canvasMediaReferences)
        .where(eq(canvasMediaReferences.mediaObjectId, mediaObjectId))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .select({ label: styleLibraryTemplates.name })
        .from(styleLibraryTemplateMedia)
        .innerJoin(styleLibraryTemplates, eq(styleLibraryTemplates.id, styleLibraryTemplateMedia.templateId))
        .where(eq(styleLibraryTemplateMedia.mediaObjectId, mediaObjectId))
        .limit(SAMPLE_LIMIT + 1),
      // Saved drafts need the same protection as submitted and published covers.
      this.db
        .select({ id: marketListings.id, label: sql<string>`coalesce(nullif(${marketListings.title}, ''), ${marketListings.draft}->>'title', '')` })
        .from(marketListings)
        .where(or(
          eq(marketListings.coverCardMediaId, mediaObjectId), eq(marketListings.coverHeroMediaId, mediaObjectId),
          sql`${marketListings.draft}->'cover'->>'cardMediaId' = ${mediaObjectId}`,
          sql`${marketListings.draft}->'cover'->>'heroMediaId' = ${mediaObjectId}`,
        ))
        .limit(SAMPLE_LIMIT + 1),
      this.db
        .selectDistinct({ id: marketListingVersions.listingId, label: marketListingVersions.title })
        .from(marketListingVersions)
        .where(or(eq(marketListingVersions.coverCardMediaId, mediaObjectId), eq(marketListingVersions.coverHeroMediaId, mediaObjectId)))
        .limit(SAMPLE_LIMIT + 1),
      // A community code, or the original it was cut from, while the community setting holds it.
      this.db
        .select({ label: sql<string | null>`null` })
        .from(systemSettings)
        .where(and(eq(systemSettings.key, COMMUNITY_SETTING_KEY),
          sql`jsonb_path_exists(${systemSettings.config}, '$.channels[*].image.* ? (@.mediaObjectId == $id)', jsonb_build_object('id', ${mediaObjectId}::text))`))
        .limit(1),
      this.db
        .select({ label: sql<string | null>`null` })
        .from(systemSettings)
        .where(and(eq(systemSettings.key, WORKSPACE_PROMOTIONS_SETTING_KEY),
          sql`jsonb_path_exists(${systemSettings.config}, '$.modal.images.*.* ? (@.mediaObjectId == $id)', jsonb_build_object('id', ${mediaObjectId}::text))`))
        .limit(1),
    ])

    return [
      referenceFrom('asset_library', assets),
      referenceFrom('story_asset_image', images),
      referenceFrom('story_asset_voice', voices),
      referenceFrom('chat_attachment', attachments),
      referenceFrom('task_resource', resources),
      referenceFrom('canvas_node', canvasNodes),
      referenceFrom('style_library', styleTemplates),
      referenceFrom('market_listing', [...new Map([...marketCovers, ...marketDraftCovers].map(row => [row.id, row])).values()]),
      referenceFrom('community', community),
      referenceFrom('workspace_promotion', workspacePromotions),
    ].filter((reference) => reference.count > 0)
  }

  async findObject(accountId: string, mediaObjectId: string): Promise<StorageObject | undefined> {
    const [row] = await this.db
      .select({ displayName: displayNameExpression, media: mediaObjects })
      .from(mediaObjects)
      .where(and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.id, mediaObjectId)))
      .limit(1)
    return row ? storageObjectFromRow(row.media, row.displayName, toIso(new Date())) : undefined
  }

  /**
   * The whole projection for one workflow is rewritten rather than diffed: the
   * snapshot it comes from is the complete document, and a partial update could
   * leave a reference behind for a node that no longer exists.
   */
  async replaceCanvasReferences(workflowId: string, references: CanvasMediaReference[]): Promise<void> {
    const updatedAt = new Date()
    await this.db.transaction(async (tx) => {
      await tx.delete(canvasMediaReferences).where(and(eq(canvasMediaReferences.workflowId, workflowId), sql`${canvasMediaReferences.nodeId} not like 'edit:%'`))
      if (references.length === 0) {
        return
      }
      await tx.insert(canvasMediaReferences).values(references.map((reference) => ({
        mediaObjectId: reference.mediaObjectId,
        nodeId: reference.nodeId,
        updatedAt,
        workflowId,
      })))
    })
  }

  async listKnownStorageKeys(accountId: string): Promise<Set<string>> {
    const rows = await this.db
      .select({ storageKey: mediaObjects.storageKey })
      .from(mediaObjects)
      .where(eq(mediaObjects.accountId, accountId))
    return new Set(rows.map((row) => row.storageKey))
  }

  /**
   * Oldest deletions lose their remaining grace first, because they are the
   * ones whose owner is least likely to still be looking for them. Files the
   * overage cleanup moved are left out of both the count and the candidates:
   * their restore window is the owner's chance to renew, not theirs to spend.
   */
  async expireOldestTrashed(input: {
    accountId: string
    maxTrashBytes: number
    timestamp: string
  }): Promise<StorageMutationOutcome> {
    const timestamp = new Date(input.timestamp)
    const rows = await this.db
      .select({ byteSize: mediaObjects.byteSize, id: mediaObjects.id })
      .from(mediaObjects)
      .where(and(eq(mediaObjects.accountId, input.accountId), inBin, sql`${deadline} > ${instant(timestamp)}`,
        sql`${mediaObjects.deleteOrigin} is distinct from 'overage'`))
      .orderBy(asc(mediaObjects.deletedAt), asc(mediaObjects.id))

    let held = rows.reduce((total, row) => total + row.byteSize, 0)
    const overflow: string[] = []
    let byteSize = 0
    for (const row of rows) {
      if (held <= input.maxTrashBytes) break
      overflow.push(row.id)
      byteSize += row.byteSize
      held -= row.byteSize
    }
    if (overflow.length === 0) {
      return { affectedIds: [], byteSize: 0 }
    }
    await this.db
      .update(mediaObjects)
      .set({ restorableUntil: timestamp, updatedAt: timestamp })
      .where(inArray(mediaObjects.id, overflow))
    return { affectedIds: overflow, byteSize }
  }

  async getPolicy(): Promise<StoredStoragePolicy | undefined> {
    const [row] = await this.db
      .select()
      .from(storageSettings)
      .where(eq(storageSettings.id, STORAGE_SETTINGS_ID))
      .limit(1)
    return row
      ? {
          policy: StorageRetentionPolicySchema.parse(row.policy),
          revision: row.revision,
          updatedAt: toIso(row.updatedAt),
        }
      : undefined
  }

  async savePolicy(input: {
    actorUserId: string
    expectedRevision: number
    policy: StorageRetentionPolicy
    revision: number
    updatedAt: string
  }): Promise<boolean> {
    const updatedAt = new Date(input.updatedAt)
    if (input.expectedRevision === 0) {
      const inserted = await this.db
        .insert(storageSettings)
        .values({
          id: STORAGE_SETTINGS_ID,
          policy: input.policy,
          revision: input.revision,
          updatedAt,
          updatedByUserId: input.actorUserId,
        })
        .onConflictDoNothing()
        .returning({ id: storageSettings.id })
      return inserted.length > 0
    }

    const updated = await this.db
      .update(storageSettings)
      .set({
        policy: input.policy,
        revision: input.revision,
        updatedAt,
        updatedByUserId: input.actorUserId,
      })
      .where(and(eq(storageSettings.id, STORAGE_SETTINGS_ID), eq(storageSettings.revision, input.expectedRevision)))
      .returning({ id: storageSettings.id })
    return updated.length > 0
  }

  async createCleanupRun(input: CreateStorageCleanupRunInput): Promise<StorageCleanupRun> {
    const [row] = await this.db
      .insert(storageCleanupRuns)
      .values({
        accountId: input.accountId ?? null,
        byteSize: 0,
        failureCount: 0,
        graceDays: input.graceDays,
        id: input.id,
        objectCount: 0,
        reason: input.reason ?? null,
        requestedByUserId: input.requestedByUserId ?? null,
        retentionDays: input.retentionDays,
        scope: input.scope,
        startedAt: new Date(input.startedAt),
        status: 'running',
        trigger: input.trigger,
      })
      .returning()
    if (!row) throw new Error('Storage cleanup run insert returned no row.')
    return cleanupRunFromRow(row)
  }

  async finishCleanupRun(input: FinishStorageCleanupRunInput): Promise<void> {
    await this.db
      .update(storageCleanupRuns)
      .set({
        byteSize: input.byteSize,
        errorMessage: input.errorMessage ?? null,
        failureCount: input.failureCount,
        finishedAt: new Date(input.finishedAt),
        objectCount: input.objectCount,
        status: input.status,
      })
      .where(eq(storageCleanupRuns.id, input.id))
  }

  async failStaleCleanupRuns(staleBeforeIso: string, finishedAt: string): Promise<number> {
    const rows = await this.db
      .update(storageCleanupRuns)
      .set({
        errorMessage: 'The run did not report back before the timeout.',
        finishedAt: new Date(finishedAt),
        status: 'failed',
      })
      .where(and(eq(storageCleanupRuns.status, 'running'), lte(storageCleanupRuns.startedAt, new Date(staleBeforeIso))))
      .returning({ id: storageCleanupRuns.id })
    return rows.length
  }

  async listCleanupRuns(query: StorageCleanupRunListQuery): Promise<{ items: StorageCleanupRun[]; totalCount: number }> {
    const [totals] = await this.db.select({ totalCount: count() }).from(storageCleanupRuns)
    const rows = await this.db
      .select()
      .from(storageCleanupRuns)
      .orderBy(desc(storageCleanupRuns.startedAt), desc(storageCleanupRuns.id))
      .limit(query.limit)
      .offset(query.offset)
    return { items: rows.map(cleanupRunFromRow), totalCount: Number(totals?.totalCount ?? 0) }
  }
}

/** A cover extracted from a frame extracted from a video is as deep as it goes. */
const MAX_DERIVED_DEPTH = 4
const SAMPLE_LIMIT = 3

const referenceFrom = (
  surface: StorageReferenceSurface,
  rows: { label: string | null }[],
): StorageReference => ({
  count: rows.length,
  samples: rows
    .slice(0, SAMPLE_LIMIT)
    .map((row) => row.label)
    .filter((label): label is string => Boolean(label)),
  surface,
})

const purgeEligible = (scope: StoragePurgeScope): SQL | undefined =>
  and(
    scope.accountId ? eq(mediaObjects.accountId, scope.accountId) : undefined,
    inBin,
    sql`${deadline} <= ${instant(scope.cutoffIso)}`,
  )

const storageObjectFromRow = (
  row: typeof mediaObjects.$inferSelect,
  displayName: string | null,
  nowIso: string,
): StorageObject =>
  StorageObjectSchema.parse({
    byteSize: row.byteSize,
    createdAt: toIso(row.createdAt),
    ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
    ...(row.deleteOrigin ? { deleteOrigin: row.deleteOrigin } : {}),
    ...(displayName ? { displayName } : {}),
    ...(row.durationSeconds === null ? {} : { durationSeconds: Number(row.durationSeconds) }),
    ...(row.height === null ? {} : { height: row.height }),
    id: row.id,
    kind: row.kind,
    lifecycleState: lifecycleStateOf(
      {
        ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
        ...(row.purgedAt ? { purgedAt: toIso(row.purgedAt) } : {}),
        ...(row.restorableUntil ? { restorableUntil: toIso(row.restorableUntil) } : {}),
      },
      nowIso,
    ),
    ...(row.mimeType ? { mimeType: row.mimeType } : {}),
    origin: row.origin,
    ...(row.purgedAt ? { purgedAt: toIso(row.purgedAt) } : {}),
    purpose: row.purpose,
    ...(row.restorableUntil ? { restorableUntil: toIso(row.restorableUntil) } : {}),
    ...(row.sourceTaskId ? { sourceTaskId: row.sourceTaskId } : {}),
    status: row.status,
    storageKey: row.storageKey,
    ...(row.width === null ? {} : { width: row.width }),
    ...(row.workflowId ? { workflowId: row.workflowId } : {}),
  })

const cleanupRunFromRow = (row: typeof storageCleanupRuns.$inferSelect): StorageCleanupRun =>
  StorageCleanupRunSchema.parse({
    ...(row.accountId ? { accountId: row.accountId } : {}),
    byteSize: Number(row.byteSize),
    failureCount: row.failureCount,
    ...(row.finishedAt ? { finishedAt: toIso(row.finishedAt) } : {}),
    graceDays: row.graceDays,
    id: row.id,
    objectCount: row.objectCount,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.requestedByUserId ? { requestedByUserId: row.requestedByUserId } : {}),
    retentionDays: row.retentionDays,
    scope: row.scope,
    startedAt: toIso(row.startedAt),
    status: row.status,
    trigger: row.trigger,
  })

const buildObjectFilter = (
  accountId: string,
  query: StorageObjectListQuery,
  now: Date,
): SQL | undefined => {
  const conditions: (SQL | undefined)[] = [eq(mediaObjects.accountId, accountId)]

  // `state` is the current filter. The older `includeDeleted` boolean is still
  // honoured for callers that have not moved over: false means the live set.
  conditions.push(query.state ? stateCondition(query.state, now) : query.includeDeleted ? undefined : isNull(mediaObjects.deletedAt))

  if (query.kind) conditions.push(eq(mediaObjects.kind, query.kind))
  if (query.origin) conditions.push(eq(mediaObjects.origin, query.origin))
  if (query.purpose) conditions.push(eq(mediaObjects.purpose, query.purpose))
  if (query.status) conditions.push(eq(mediaObjects.status, query.status))
  if (query.minBytes !== undefined) conditions.push(gte(mediaObjects.byteSize, query.minBytes))
  if (query.search) {
    const pattern = `%${escapeLike(query.search)}%`
    conditions.push(sql`(
      ${mediaObjects.id} ilike ${pattern} escape '\\'
      or ${mediaObjects.storageKey} ilike ${pattern} escape '\\'
      or ${mediaObjects.mimeType} ilike ${pattern} escape '\\'
      or ${mediaObjects.sourceTaskId} ilike ${pattern} escape '\\'
    )`)
  }

  return and(...conditions)
}

const listOrderBy = (sort: StorageObjectListQuery['sort']): SQL[] => {
  switch (sort) {
    case 'created_asc':
      return [asc(mediaObjects.createdAt), asc(mediaObjects.id)]
    case 'size_asc':
      return [asc(mediaObjects.byteSize), asc(mediaObjects.id)]
    case 'size_desc':
      return [desc(mediaObjects.byteSize), desc(mediaObjects.id)]
    case 'deleted_asc':
      return [asc(mediaObjects.deletedAt), asc(mediaObjects.id)]
    case 'deleted_desc':
      return [desc(mediaObjects.deletedAt), desc(mediaObjects.id)]
    default:
      return [desc(mediaObjects.createdAt), desc(mediaObjects.id)]
  }
}

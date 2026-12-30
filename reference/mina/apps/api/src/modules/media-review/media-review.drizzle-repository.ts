/** Stores connection review settings, live registrations and which task inputs use them, in PostgreSQL. */
import type { MediaReviewConnection, MediaReviewErrorCode, MediaReviewFailureDetail } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { mediaReviewBindings, mediaReviews, mediaReviewUses, tasks } from '../../db/schema'
import type {
  MediaReviewRepository,
  ReviewAttachment,
  ReviewPatch,
  ReviewUse,
  StoredReview,
  StoredReviewBinding,
} from './media-review.repository'

type BindingRow = typeof mediaReviewBindings.$inferSelect
type ReviewRow = typeof mediaReviews.$inferSelect

const LIVE_STATUSES = ['pending', 'submitting', 'processing', 'ready'] as const
const TERMINAL_TASK_STATUSES = ['succeeded', 'failed', 'cancelled'] as const

const bindingFromRow = (row: BindingRow): StoredReviewBinding => ({
  id: row.id,
  connection: { type: row.connectionType, id: row.connectionId },
  ...(row.accountId ? { accountId: row.accountId } : {}),
  upstream: row.upstream,
  config: row.config,
  ...(row.secret ? { secret: row.secret } : {}),
  ...(row.keyPreview ? { keyPreview: row.keyPreview } : {}),
  ...(row.state ? { state: row.state } : {}),
  ...(row.spaceKey ? { spaceKey: row.spaceKey } : {}),
  status: row.status,
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  ...(row.errorDetail ? { errorDetail: row.errorDetail } : {}),
  ...(row.checkedAt ? { checkedAt: row.checkedAt.toISOString() } : {}),
  revision: row.revision,
})

const reviewFromRow = (row: ReviewRow): StoredReview => ({
  id: row.id,
  accountId: row.accountId,
  upstream: row.upstream,
  spaceKey: row.spaceKey,
  subjectKey: row.subjectKey,
  ...(row.mediaObjectId ? { mediaObjectId: row.mediaObjectId } : {}),
  ...(row.sourceUrl ? { sourceUrl: row.sourceUrl } : {}),
  kind: row.kind,
  status: row.status,
  ...(row.remoteId ? { remoteId: row.remoteId } : {}),
  ...(row.ref ? { ref: row.ref } : {}),
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  ...(row.errorDetail ? { errorDetail: row.errorDetail } : {}),
  attempts: row.attempts,
  ...(row.leaseToken ? { leaseToken: row.leaseToken } : {}),
})

const connectionIs = (connection: MediaReviewConnection) =>
  and(eq(mediaReviewBindings.connectionType, connection.type), eq(mediaReviewBindings.connectionId, connection.id))

const secondsFromNow = (seconds: number) => sql`clock_timestamp() + ${Math.max(0, Math.round(seconds))} * interval '1 second'`
const leaseAvailable = () => or(isNull(mediaReviews.leaseExpiresAt), sql`${mediaReviews.leaseExpiresAt} <= clock_timestamp()`)
const unused = () => sql`not exists (select 1 from ${mediaReviewUses} where ${mediaReviewUses.reviewId} = ${mediaReviews.id})`

export class DrizzleMediaReviewRepository implements MediaReviewRepository {
  constructor(private readonly db: MinaDbClient) {}

  async findBinding(connection: MediaReviewConnection): Promise<StoredReviewBinding | undefined> {
    const [row] = await this.db.select().from(mediaReviewBindings).where(connectionIs(connection)).limit(1)
    return row ? bindingFromRow(row) : undefined
  }

  async listBindings(owner: { accountId: string } | { platform: true }): Promise<StoredReviewBinding[]> {
    const rows = await this.db.select().from(mediaReviewBindings).where('accountId' in owner
      ? and(eq(mediaReviewBindings.connectionType, 'account_credential'), eq(mediaReviewBindings.accountId, owner.accountId))
      : eq(mediaReviewBindings.connectionType, 'platform_channel'))
      .orderBy(asc(mediaReviewBindings.createdAt))
    return rows.map(bindingFromRow)
  }

  async listBindingsFor(connections: readonly MediaReviewConnection[]): Promise<StoredReviewBinding[]> {
    if (!connections.length) return []
    const rows = await this.db.select().from(mediaReviewBindings).where(or(...connections.map(connectionIs)))
    return rows.map(bindingFromRow)
  }

  async listReadyBindings(upstream: AiUpstream, spaceKey: string): Promise<StoredReviewBinding[]> {
    const rows = await this.db.select().from(mediaReviewBindings).where(and(
      eq(mediaReviewBindings.upstream, upstream), eq(mediaReviewBindings.spaceKey, spaceKey), eq(mediaReviewBindings.status, 'ready'),
    )).orderBy(desc(mediaReviewBindings.checkedAt))
    return rows.map(bindingFromRow)
  }

  async saveBinding(input: Parameters<MediaReviewRepository['saveBinding']>[0]): Promise<StoredReviewBinding> {
    const [row] = await this.db.insert(mediaReviewBindings).values({
      id: input.id,
      connectionType: input.connection.type,
      connectionId: input.connection.id,
      accountId: input.accountId ?? null,
      upstream: input.upstream,
      config: input.config,
      secret: input.secret ?? null,
      keyPreview: input.keyPreview ?? null,
      status: 'checking',
    }).onConflictDoUpdate({
      target: [mediaReviewBindings.connectionType, mediaReviewBindings.connectionId],
      set: {
        upstream: input.upstream,
        config: input.config,
        secret: input.secret ?? null,
        keyPreview: input.keyPreview ?? null,
        status: 'checking',
        errorCode: null,
        errorDetail: null,
        revision: sql`${mediaReviewBindings.revision} + 1`,
        updatedAt: sql`clock_timestamp()`,
      },
    }).returning()
    return bindingFromRow(row!)
  }

  async recordSetup(id: string, revision: number, result:
    | { status: 'ready'; spaceKey: string; state: Record<string, unknown> }
    | { status: 'unavailable'; errorCode: MediaReviewErrorCode; errorDetail?: MediaReviewFailureDetail }): Promise<StoredReviewBinding | undefined> {
    const [row] = await this.db.update(mediaReviewBindings).set(result.status === 'ready'
      ? { status: 'ready', spaceKey: result.spaceKey, state: result.state, errorCode: null, errorDetail: null, checkedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` }
      : { status: 'unavailable', errorCode: result.errorCode, errorDetail: result.errorDetail ?? null, checkedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
      .where(and(eq(mediaReviewBindings.id, id), eq(mediaReviewBindings.revision, revision)))
      .returning()
    return row ? bindingFromRow(row) : undefined
  }

  async markUnavailable(id: string, errorCode: MediaReviewErrorCode, errorDetail?: MediaReviewFailureDetail): Promise<void> {
    await this.db.update(mediaReviewBindings)
      .set({ status: 'unavailable', errorCode, errorDetail: errorDetail ?? null, checkedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
      .where(and(eq(mediaReviewBindings.id, id), eq(mediaReviewBindings.status, 'ready')))
  }

  async deleteBinding(connection: MediaReviewConnection): Promise<boolean> {
    const rows = await this.db.delete(mediaReviewBindings).where(connectionIs(connection)).returning({ id: mediaReviewBindings.id })
    return rows.length > 0
  }

  async attach(input: { taskId?: string | undefined; accountId: string; upstream: AiUpstream; spaceKey: string; items: readonly ReviewAttachment[] }): Promise<void> {
    if (!input.items.length) return
    await this.db.transaction(async tx => {
      // Any unique conflict, the live-subject index included, means a live registration exists to reuse.
      await tx.insert(mediaReviews).values(input.items.map(item => ({
        id: `media_review_${crypto.randomUUID()}`,
        accountId: input.accountId,
        upstream: input.upstream,
        spaceKey: input.spaceKey,
        subjectKey: item.subjectKey,
        mediaObjectId: item.mediaObjectId ?? null,
        sourceUrl: item.sourceUrl ?? null,
        kind: item.kind,
        status: 'pending' as const,
      }))).onConflictDoNothing()
      const live = await tx.select({ id: mediaReviews.id, subjectKey: mediaReviews.subjectKey }).from(mediaReviews).where(and(
        eq(mediaReviews.upstream, input.upstream),
        eq(mediaReviews.spaceKey, input.spaceKey),
        eq(mediaReviews.accountId, input.accountId),
        inArray(mediaReviews.subjectKey, [...new Set(input.items.map(item => item.subjectKey))]),
        inArray(mediaReviews.status, [...LIVE_STATUSES]),
      )).for('update')
      const bySubject = new Map(live.map(row => [row.subjectKey, row.id]))
      const taskId = input.taskId
      const uses = taskId ? input.items.flatMap(item => {
        const reviewId = bySubject.get(item.subjectKey)
        return reviewId ? [{ taskId, slot: item.slot, slotIndex: item.slotIndex, reviewId }] : []
      }) : []
      if (uses.length) await tx.insert(mediaReviewUses).values(uses).onConflictDoNothing()
      // Used again before its grace ran out: keep it.
      if (live.length) {
        await tx.update(mediaReviews).set({ releaseAt: null })
          .where(and(inArray(mediaReviews.id, live.map(row => row.id)), isNotNull(mediaReviews.releaseAt)))
      }
    })
  }

  async usesOf(taskId: string): Promise<ReviewUse[]> {
    const rows = await this.db.select({ use: mediaReviewUses, review: mediaReviews }).from(mediaReviewUses)
      .innerJoin(mediaReviews, eq(mediaReviews.id, mediaReviewUses.reviewId))
      .where(eq(mediaReviewUses.taskId, taskId))
    return rows.map(({ use, review }) => ({ slot: use.slot, slotIndex: use.slotIndex, review: reviewFromRow(review) }))
  }

  async waitingTasks(reviewId: string): Promise<string[]> {
    const rows = await this.db.selectDistinct({ id: tasks.id }).from(mediaReviewUses)
      .innerJoin(tasks, eq(tasks.id, mediaReviewUses.taskId))
      .where(and(eq(mediaReviewUses.reviewId, reviewId), eq(tasks.status, 'preparing')))
    return rows.map(row => row.id)
  }

  async claimDue(limit: number, leaseSeconds: number): Promise<StoredReview[]> {
    // A pending or submitting row is claimed as one submission try: counting it here, before the call,
    // tells a later claim that an answer may have been lost (see the engine's `find`).
    return this.claim(limit, leaseSeconds, and(
      inArray(mediaReviews.status, ['pending', 'submitting', 'processing']),
      isNull(mediaReviews.releaseAt),
      lte(mediaReviews.nextAttemptAt, sql`clock_timestamp()`),
    ), {
      status: sql`case when ${mediaReviews.status} = 'processing' then 'processing' else 'submitting' end`,
      attempts: sql`case when ${mediaReviews.status} = 'processing' then ${mediaReviews.attempts} else ${mediaReviews.attempts} + 1 end`,
    })
  }

  async claimReleases(limit: number, leaseSeconds: number): Promise<StoredReview[]> {
    return this.claim(limit, leaseSeconds, and(
      isNotNull(mediaReviews.releaseAt),
      lte(mediaReviews.releaseAt, sql`clock_timestamp()`),
      unused(),
    ), { status: sql`'releasing'` })
  }

  async updateReview(review: StoredReview, patch: ReviewPatch): Promise<boolean> {
    if (!review.leaseToken) return false
    const rows = await this.db.update(mediaReviews).set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.remoteId !== undefined ? { remoteId: patch.remoteId } : {}),
      ...(patch.ref !== undefined ? { ref: patch.ref } : {}),
      ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
      ...(patch.errorDetail !== undefined ? { errorDetail: patch.errorDetail?.slice(0, 1000) ?? null } : {}),
      ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
      ...(patch.retryInSeconds !== undefined ? { nextAttemptAt: secondsFromNow(patch.retryInSeconds) } : {}),
      ...(patch.releaseInSeconds !== undefined ? { releaseAt: secondsFromNow(patch.releaseInSeconds) } : {}),
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: sql`clock_timestamp()`,
    }).where(and(eq(mediaReviews.id, review.id), eq(mediaReviews.leaseToken, review.leaseToken))).returning({ id: mediaReviews.id })
    return rows.length > 0
  }

  async deleteReleased(review: StoredReview): Promise<void> {
    if (!review.leaseToken) return
    await this.db.delete(mediaReviews).where(and(eq(mediaReviews.id, review.id), eq(mediaReviews.leaseToken, review.leaseToken), unused()))
  }

  async sweepUses(graceSeconds: number): Promise<void> {
    const ended = await this.db.delete(mediaReviewUses).where(sql`exists (select 1 from ${tasks} where ${tasks.id} = ${mediaReviewUses.taskId} and ${inArray(tasks.status, [...TERMINAL_TASK_STATUSES])})`)
      .returning({ reviewId: mediaReviewUses.reviewId })
    // Unused once its tasks ended, or settled with nothing using it. A registration made ahead of any task (a
    // continuation's tail frame, docs/design/agent-plaza/37 §4) is still submitted first: its grace starts once it settles.
    const endedIds = [...new Set(ended.map(row => row.reviewId))]
    await this.db.update(mediaReviews).set({ releaseAt: secondsFromNow(graceSeconds) })
      .where(and(isNull(mediaReviews.releaseAt), unused(),
        or(inArray(mediaReviews.status, ['ready', 'rejected', 'failed']), endedIds.length ? inArray(mediaReviews.id, endedIds) : undefined)))
  }

  private async claim(limit: number, leaseSeconds: number, predicate: SQL | undefined, set: { status: SQL; attempts?: SQL }): Promise<StoredReview[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) return []
    return this.db.transaction(async tx => {
      const claimed = await tx.select({ id: mediaReviews.id }).from(mediaReviews)
        .where(and(predicate, leaseAvailable())).orderBy(asc(mediaReviews.nextAttemptAt), asc(mediaReviews.id))
        .limit(limit).for('update', { skipLocked: true })
      if (!claimed.length) return []
      const rows = await tx.update(mediaReviews).set({
        ...set,
        leaseToken: sql`gen_random_uuid()::text`,
        leaseExpiresAt: secondsFromNow(leaseSeconds),
      }).where(inArray(mediaReviews.id, claimed.map(row => row.id))).returning()
      return rows.map(reviewFromRow)
    })
  }
}

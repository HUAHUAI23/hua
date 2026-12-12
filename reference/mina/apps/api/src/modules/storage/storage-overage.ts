/**
 * Storage overage: an account whose live files are over its quota. It happens when a membership
 * with more space ends, or a quota is lowered. From the moment it is noticed the account cannot
 * add files; once the administrators' grace period has passed, the newest files go into the
 * recycle bin until what is left fits. Newest first, because what an account keeps is then
 * exactly what it had before it outgrew the smaller space — the earliest work, in the order it
 * arrived — and the files moved still have the recycle bin's own grace to be restored in.
 */
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts, mediaObjects } from '../../db/schema'

export interface OverQuotaAccount {
  accountId: string
  since: Date
}

export interface TrashOverageInput {
  accountId: string
  quotaBytes: number
  restorableUntilIso: string
  timestampIso: string
}

export interface StorageOverageStore {
  /** Records (`over`) or clears the start of an overage; returns when it started, if it has. */
  markOverQuota(accountId: string, over: boolean): Promise<Date | undefined>
  /**
   * Brings every account's overage mark up to date with its files and quota, in one statement, and
   * returns the accounts that are over. `platformQuotaBytes` must be the default the per-account
   * resolution uses.
   */
  reconcileAll(platformQuotaBytes: number): Promise<OverQuotaAccount[]>
  /** Moves the newest live files into the recycle bin until the rest fits `quotaBytes`. */
  trashOverage(input: TrashOverageInput): Promise<{ affectedIds: string[]; byteSize: number }>
  /** Bytes that restoring these files (and what was derived from them) would bring back. */
  measureRestorable(accountId: string, ids: string[], nowIso: string): Promise<number>
}

/** A cover extracted from a frame extracted from a video is as deep as it goes. */
const MAX_DERIVED_DEPTH = 4
/** A trashed root brings its derived files along; a few passes settle what one pass misses. */
const MAX_TRASH_PASSES = 4

const instant = (iso: string): SQL => sql`${iso}::timestamptz`
const live = and(eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt))

/**
 * The quota as `storage-entitlement` resolves it, in SQL: the account's own ceiling, else the tier
 * of its live membership or the default tier, else the platform default.
 */
const effectiveQuota = (platformQuotaBytes: number): SQL => sql`coalesce(a.storage_quota_bytes,
  case when mt.id is not null then coalesce(mt.storage_quota_bytes, ${platformQuotaBytes}::bigint)
       else coalesce(dt.storage_quota_bytes, ${platformQuotaBytes}::bigint) end)`

export class DrizzleStorageOverageStore implements StorageOverageStore {
  constructor(private readonly db: MinaDbClient) {}

  async markOverQuota(accountId: string, over: boolean): Promise<Date | undefined> {
    const [row] = await this.db.update(accounts)
      .set({ storageOverQuotaSince: over ? sql`coalesce(${accounts.storageOverQuotaSince}, now())` : null })
      .where(eq(accounts.id, accountId))
      .returning({ since: accounts.storageOverQuotaSince })
    return row?.since ?? undefined
  }

  async reconcileAll(platformQuotaBytes: number): Promise<OverQuotaAccount[]> {
    const rows = await this.db.execute<{ account_id: string; since_ms: string | number }>(sql`
      with usage as (
        select account_id, sum(byte_size)::bigint as used from media_objects
        where status = 'ready' and deleted_at is null group by account_id
      ), standing as (
        select a.id, a.storage_over_quota_since as since, coalesce(u.used, 0) as used, ${effectiveQuota(platformQuotaBytes)} as quota
        from accounts a
        left join membership_tiers mt on mt.id = a.membership_tier_id
          and (a.membership_expires_at is null or a.membership_expires_at > now())
        left join membership_tiers dt on dt.is_default
        left join usage u on u.account_id = a.id
        where a.deleted_at is null and (u.account_id is not null or a.storage_over_quota_since is not null)
      ), marked as (
        update accounts set storage_over_quota_since = now() from standing
        where accounts.id = standing.id and standing.used > standing.quota and standing.since is null
        returning accounts.id
      ), cleared as (
        update accounts set storage_over_quota_since = null from standing
        where accounts.id = standing.id and standing.used <= standing.quota and standing.since is not null
        returning accounts.id
      )
      select id as account_id, (extract(epoch from coalesce(since, now())) * 1000)::bigint as since_ms
      from standing where used > quota`)
    return rows.map(row => ({ accountId: row.account_id, since: new Date(Number(row.since_ms)) }))
  }

  async trashOverage(input: TrashOverageInput): Promise<{ affectedIds: string[]; byteSize: number }> {
    return this.db.transaction(async (tx) => {
      // One sweep per account at a time: a second replica waits here, then finds nothing left to do.
      const [locked] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.accountId)).for('update')
      if (!locked) return { affectedIds: [], byteSize: 0 }
      const timestamp = new Date(input.timestampIso)
      const restorableUntil = new Date(input.restorableUntilIso)
      const affectedIds: string[] = []
      let byteSize = 0
      let excess = 0

      for (let pass = 0; pass < MAX_TRASH_PASSES; pass += 1) {
        const [usage] = await tx.select({ used: sql<string>`coalesce(sum(${mediaObjects.byteSize}), 0)` })
          .from(mediaObjects).where(and(eq(mediaObjects.accountId, input.accountId), live))
        excess = Number(usage?.used ?? 0) - input.quotaBytes
        if (excess <= 0) break
        // Files nothing else was derived from, newest first, each weighed with what was derived from it;
        // taken until their running total covers the excess.
        const victims = await tx.execute<{ id: string }>(sql`
          with roots as (
            select r.id, r.created_at, r.byte_size + coalesce((
              select sum(c.byte_size) from media_objects c
              where c.parent_media_object_id = r.id and c.status = 'ready' and c.deleted_at is null), 0) as bytes
            from media_objects r
            where r.account_id = ${input.accountId} and r.status = 'ready' and r.deleted_at is null
              and (r.parent_media_object_id is null or not exists (
                select 1 from media_objects p where p.id = r.parent_media_object_id and p.status = 'ready' and p.deleted_at is null))
          ), ranked as (
            select id, bytes, sum(bytes) over (order by created_at desc, id desc) as running from roots
          )
          select id from ranked where running - bytes < ${excess}`)
        if (!victims.length) break
        let frontier = victims.map(row => row.id)
        for (let depth = 0; depth < MAX_DERIVED_DEPTH && frontier.length > 0; depth += 1) {
          const rows = await tx.update(mediaObjects)
            .set({ deleteOrigin: 'overage', deletedAt: timestamp, deletedByUserId: null, restorableUntil, status: 'deleted', updatedAt: timestamp })
            .where(and(eq(mediaObjects.accountId, input.accountId),
              depth === 0 ? inArray(mediaObjects.id, frontier) : inArray(mediaObjects.parentMediaObjectId, frontier), live))
            .returning({ byteSize: mediaObjects.byteSize, id: mediaObjects.id })
          for (const row of rows) { affectedIds.push(row.id); byteSize += row.byteSize }
          frontier = rows.map(row => row.id)
        }
      }

      if (excess <= 0) await tx.update(accounts).set({ storageOverQuotaSince: null }).where(eq(accounts.id, input.accountId))
      return { affectedIds, byteSize }
    })
  }

  async measureRestorable(accountId: string, ids: string[], nowIso: string): Promise<number> {
    let total = 0
    let frontier = ids
    const seen = new Set<string>()
    for (let depth = 0; depth < MAX_DERIVED_DEPTH && frontier.length > 0; depth += 1) {
      const rows = await this.db.select({ byteSize: mediaObjects.byteSize, id: mediaObjects.id }).from(mediaObjects)
        .where(and(eq(mediaObjects.accountId, accountId),
          depth === 0 ? inArray(mediaObjects.id, frontier) : inArray(mediaObjects.parentMediaObjectId, frontier),
          eq(mediaObjects.status, 'deleted'), isNull(mediaObjects.purgedAt),
          sql`coalesce(${mediaObjects.restorableUntil}, ${mediaObjects.deletedAt}) > ${instant(nowIso)}`))
      frontier = []
      for (const row of rows) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        total += row.byteSize
        frontier.push(row.id)
      }
    }
    return total
  }
}

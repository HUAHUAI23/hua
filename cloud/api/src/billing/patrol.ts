/**
 * Checks open holds at expiry and optionally shortly before it. A running call keeps its hold with a new deadline.
 * A hold whose call cannot be verified stays frozen, is queued in `review_reason` and reaches an
 * operator. The patrol never settles or releases: only the gateway ends a call, together with its hold.
 */
import { sql } from 'drizzle-orm'
import type { CallCheck, CallRef, Ledger } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import { readClockTimestamp } from '../growth/periods.ts'
import type { BillingTransaction } from './account.ts'

const BATCH_SIZE = 20
/** Another instance takes over a claimed hold after this long. */
const CLAIM_SECONDS = 60
const MIN_RECHECK_SECONDS = 15
const MAX_RECHECK_SECONDS = 300

export type ReviewReason = 'unverified' | 'check_failed' | 'over_deadline'

export interface OverdueHold {
  holdId: string
  accountId: string
  ref: CallRef
}

interface Options {
  check: CallCheck
  /** A read-only check for early renewal and operator notice. Never releases an unsent call. */
  beforeExpiry?: { leadMs: number; inspect: CallCheck }
  ledger: Pick<Ledger<BillingTransaction>, 'renew'>
  /** New term of a running call, counted from the patrol. */
  renewMs: number
  /** One operator window per idle unknown outcome, capped by the ledger. */
  reviewMs: number
  /** How long past its deadline a hold waits in the queue before an operator is alerted. */
  alertAfterMs: number
  /** Called again after every later check, so deduplicate by hold ID. */
  alert(hold: OverdueHold, reason: ReviewReason): Promise<void>
}

interface Claim extends Record<string, unknown> {
  id: string
  account_id: string
  call_kind: CallRef['kind']
  call_id: string
  expires_at: Date | string
  review_reason: ReviewReason | null
  /** Fences writes by a process whose claim another one has taken over. */
  version: string
}

export class HoldPatrol {
  constructor(private readonly db: CloudDatabase, private readonly options: Options) {
    if (!Number.isSafeInteger(options.renewMs) || options.renewMs < 1) {
      throw new RangeError('renewMs must be a positive safe integer')
    }
    if (!Number.isSafeInteger(options.reviewMs) || options.reviewMs < 1) {
      throw new RangeError('reviewMs must be a positive safe integer')
    }
    const lead = options.beforeExpiry?.leadMs
    if (lead !== undefined && (!Number.isSafeInteger(lead) || lead < 1 || lead >= options.renewMs)) {
      throw new RangeError('leadMs must be positive and shorter than the renewal term')
    }
    if (!Number.isSafeInteger(options.alertAfterMs) || options.alertAfterMs < 0) {
      throw new RangeError('alertAfterMs must be a non-negative safe integer')
    }
  }

  /**
   * Check one batch of overdue holds. Instances never check the same hold at once.
   *
   * @param now Server timestamp that decides what is overdue (defaults to PostgreSQL `clock_timestamp()`).
   * @returns How many holds were claimed. Zero means none is due for now.
   */
  async advance(now?: Date) {
    const at = now ?? await readClockTimestamp(this.db)
    const through = new Date(at.getTime() + (this.options.beforeExpiry?.leadMs ?? 0))
    const claims = await this.db.execute<Claim>(sql`
      WITH due AS (
        SELECT id FROM billing.billing_holds
        WHERE status = 'held' AND expires_at <= ${through.toISOString()}
          AND (patrol_at IS NULL OR patrol_at <= ${at.toISOString()})
        ORDER BY coalesce(patrol_at, expires_at), id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )
      UPDATE billing.billing_holds AS h
      SET patrol_at = ${at.toISOString()}::timestamptz + ${CLAIM_SECONDS} * interval '1 second',
          patrol_version = h.patrol_version + 1
      FROM due WHERE h.id = due.id
      RETURNING h.id, h.account_id, h.call_kind, h.call_id, h.expires_at, h.review_reason, h.patrol_version::text AS version`)
    const results = await Promise.allSettled(claims.map(claim => this.#patrol(claim, at)))
    for (const [index, result] of results.entries()) {
      // The claim expires and a later pass repeats the check.
      if (result.status === 'rejected') console.error('Hold patrol interrupted', { holdId: claims[index]?.id })
    }
    return claims.length
  }

  async #patrol(claim: Claim, at: Date) {
    let reason: ReviewReason
    try {
      const check = new Date(claim.expires_at) > at && this.options.beforeExpiry
        ? this.options.beforeExpiry.inspect : this.options.check
      const state = await check(claim.account_id, { kind: claim.call_kind, id: claim.call_id })
      if (state === 'unsent') {
        await this.db.execute(sql`
          UPDATE billing.billing_holds SET patrol_at = expires_at
          WHERE id = ${claim.id} AND patrol_version = ${claim.version} AND status = 'held'`)
        return
      }
      if (state === 'review' && claim.review_reason !== 'unverified') {
        return this.#startReview(claim, at)
      }
      // `closed` leaves no held row, so queueing it writes nothing unless the gateway and the ledger disagree.
      if (state !== 'running') reason = 'unverified'
      else if (await this.#renew(claim, at)) return
      else reason = 'over_deadline'
    } catch {
      // The error may quote row values or the connection.
      reason = 'check_failed'
    }
    await this.#queue(claim, reason, at)
  }

  /** Publish the deadline and queue entry together, including when the first patrol arrived late. */
  async #startReview(claim: Claim, at: Date) {
    await this.db.transaction(async tx => {
      await this.options.ledger.renew(tx, claim.id, new Date(at.getTime() + this.options.reviewMs))
      const queued = await tx.execute(sql`
        UPDATE billing.billing_holds SET review_reason = 'unverified', patrol_at = expires_at
        WHERE id = ${claim.id} AND patrol_version = ${claim.version} AND status = 'held'
        RETURNING id`)
      if (!queued.length) throw new Error('Hold patrol claim expired')
    })
    const ref: CallRef = { kind: claim.call_kind, id: claim.call_id }
    await this.options.alert({ holdId: claim.id, accountId: claim.account_id, ref }, 'unverified')
  }

  /** False when the hold has reached the ledger's longest life and its deadline stays in the past. */
  async #renew(claim: Claim, at: Date) {
    const until = await this.db.transaction(tx =>
      this.options.ledger.renew(tx, claim.id, new Date(at.getTime() + this.options.renewMs)))
    if (until <= at) return false
    // A capped renewal can still fall in the early check window. Wait for its final deadline.
    const capped = until.getTime() <= at.getTime() + (this.options.beforeExpiry?.leadMs ?? 0)
    await this.db.execute(sql`
      UPDATE billing.billing_holds SET patrol_at = ${capped ? until.toISOString() : null}, review_reason = NULL
      WHERE id = ${claim.id} AND patrol_version = ${claim.version}`)
    return true
  }

  async #queue(claim: Claim, reason: ReviewReason, at: Date) {
    const overdue = at.getTime() - new Date(claim.expires_at).getTime()
    const wait = Math.min(MAX_RECHECK_SECONDS, Math.max(MIN_RECHECK_SECONDS, Math.floor(overdue / 1000)))
    const retry = overdue < 0 ? new Date(claim.expires_at) : new Date(at.getTime() + wait * 1000)
    const queued = await this.db.execute(sql`
      UPDATE billing.billing_holds
      SET review_reason = ${reason}, patrol_at = ${retry.toISOString()}
      WHERE id = ${claim.id} AND patrol_version = ${claim.version} AND status = 'held'
      RETURNING id`)
    if (!queued.length || (overdue >= 0 && overdue < this.options.alertAfterMs)) return
    const ref: CallRef = { kind: claim.call_kind, id: claim.call_id }
    await this.options.alert({ holdId: claim.id, accountId: claim.account_id, ref }, reason)
  }
}

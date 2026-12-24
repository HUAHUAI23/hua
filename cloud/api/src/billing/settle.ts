import { isDeepStrictEqual } from 'node:util'
import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { CallRef, Hold, Ledger, Release, ReleaseReason, Settlement, Usage } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import { charge } from '../pricing/quote.ts'
import { lockBillingAccount, type BillingTransaction } from './account.ts'
import {
  BillingError,
  holdLimitsSchema,
  holdRequestSchema,
  holdRulesSnapshotSchema,
  type ReserveServices,
} from './reserve.ts'

const MAX_INT64 = 9223372036854775807n
const uuidSchema = z.uuid()

/** Terminal request persisted in `billing.billing_holds.outcome`. Retries must repeat it exactly. */
export const holdOutcomeSchema = z.union([
  z.strictObject({ usage: holdLimitsSchema, provider_ref: z.string().min(1) }),
  z.strictObject({ reason: z.enum(['failed_unbilled', 'cancelled_unbilled', 'expired_unverified']) }),
])

type HoldOutcome = z.infer<typeof holdOutcomeSchema>

/** Database, event outbox and limits used to finish holds. */
export interface SettleServices extends Pick<ReserveServices, 'enqueueEvent' | 'clock'> {
  /** Serves `lookup`, which reads committed state outside the caller's transaction. */
  readonly db: CloudDatabase
  /** Longest life of a hold in milliseconds, counted from its creation. `renew` cannot pass it. */
  readonly maxHoldMs: number
}

type HoldRow = {
  id: string
  account_id: string
  call_kind: CallRef['kind']
  call_id: string
  amount: string
  request: unknown
  rules_snapshot: unknown
  status: Hold['status']
  outcome: unknown
  created_at: Date | string
  expires_at: Date | string
  usage_month: string
  transaction_id: string | null
  delta: string | null
}

async function readHold(db: CloudDatabase | BillingTransaction, where: SQL) {
  const [row] = await db.execute<HoldRow>(sql`
    SELECT h.id, h.account_id, h.call_kind, h.call_id, h.amount::text, h.request, h.rules_snapshot,
           h.status, h.outcome, h.created_at, h.expires_at,
           to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-01') AS usage_month,
           t.id AS transaction_id, t.delta::text
    FROM billing.billing_holds h
    LEFT JOIN billing.billing_transactions t
      ON t.account_id = h.account_id AND t.type = 'settle' AND t.ref_kind = h.call_kind AND t.ref_id = h.call_id
    WHERE ${where}`)
  return row
}

/** The account lock serializes every transition, so the state read after it stays current until commit. */
async function lockHold(tx: BillingTransaction, holdId: string) {
  const [owner] = uuidSchema.safeParse(holdId).success
    ? await tx.execute<{ account_id: string }>(sql`
        SELECT account_id FROM billing.billing_holds WHERE id = ${holdId}`)
    : []
  if (!owner) throw new BillingError('HUA_API_BAD_REQUEST', 'Unknown hold')
  const account = await lockBillingAccount(tx, owner.account_id)
  const hold = await readHold(tx, sql`h.id = ${holdId}`)
  if (!hold) throw new Error('Missing locked hold')
  return { account, hold }
}

function conflict(message: string) {
  return new BillingError('HUA_BILLING_HOLD_CONFLICT', message)
}

function settlement(row: HoldRow): Settlement {
  if (row.transaction_id === null || row.delta === null) throw new Error('Missing settlement transaction')
  const C = -BigInt(row.delta)
  return { status: 'settled', transactionId: row.transaction_id, C, releasedAmount: BigInt(row.amount) - C }
}

function released(row: HoldRow): Release {
  return { status: 'released', releasedAmount: BigInt(row.amount) }
}

function serializeUsage(usage: Usage) {
  return Object.fromEntries(Object.entries(usage).map(([metric, quantity]) => [metric, String(quantity)]))
}

/** Reject missing, extra or excessive quantities instead of estimating a charge from them. */
function finalCharge(hold: HoldRow, usage: Usage) {
  const rules = holdRulesSnapshotSchema.parse(hold.rules_snapshot)
  const { limits } = holdRequestSchema.parse(hold.request)
  if (Object.keys(usage).length !== rules.length) throw conflict('Incomplete usage')
  for (const { metric } of rules) {
    const quantity = usage[metric]
    // A cache hit is part of the input, so input_tokens bounds it.
    const limit = metric === 'cached_tokens' ? usage.input_tokens : limits[metric]
    if (typeof quantity !== 'bigint' || quantity < 0n || quantity > MAX_INT64) throw conflict('Incomplete usage')
    if (limit === undefined || quantity > BigInt(limit)) throw conflict('Usage exceeds the hold')
  }
  const { H: C, items } = charge(rules, usage)
  if (C > BigInt(hold.amount)) throw conflict('Charge exceeds the hold')
  return { C, items }
}

/**
 * Sum the credits charged to calls reserved in the UTC month containing `at`.
 * @param db - Database or transaction to read from.
 * @param accountId - Verified account UUID.
 * @param at - Any instant in the requested month.
 * @returns Total settled credits, zero when nothing was charged.
 */
export async function monthlyCredits(db: CloudDatabase | BillingTransaction, accountId: string, at: Date) {
  const [row] = await db.execute<{ credits: string }>(sql`
    SELECT coalesce(sum(credits), 0)::text AS credits FROM billing.account_quota_usage
    WHERE account_id = ${accountId} AND month_start = ${at.toISOString().slice(0, 7) + '-01'}`)
  return BigInt(row?.credits ?? '0')
}

/**
 * Moves holds from `held` to exactly one of `settled` or `released`.
 * Caller owns the transaction and must roll it back on any failure, including event persistence.
 * `HUA_BILLING_HOLD_CONFLICT` leaves the hold unchanged: reconcile it, never charge again.
 */
export class BillingSettlements implements Pick<Ledger<BillingTransaction>, 'renew' | 'settle' | 'release' | 'lookup'> {
  private readonly clock: () => number

  constructor(private readonly services: SettleServices) {
    this.clock = services.clock ?? Date.now
    if (!Number.isSafeInteger(services.maxHoldMs) || services.maxHoldMs <= 0) {
      throw new RangeError('maxHoldMs must be a positive safe integer')
    }
  }

  /** Close the hold, advance the account version and enqueue the change. */
  private async close(
    tx: BillingTransaction, hold: HoldRow, version: bigint, change: 'settle' | 'release', outcome: HoldOutcome, at: number,
  ) {
    const occurredAt = new Date(at).toISOString()
    const closed = await tx.execute(sql`
      UPDATE billing.billing_holds
      SET status = ${change === 'settle' ? 'settled' : 'released'}, closed_at = ${occurredAt},
          outcome = ${JSON.stringify(holdOutcomeSchema.parse(outcome))}::jsonb
      WHERE id = ${hold.id} AND status = 'held' RETURNING id`)
    if (!closed.length) throw conflict('Hold already closed')
    await tx.execute(sql`
      UPDATE billing.credit_balances SET version = ${String(version)} WHERE account_id = ${hold.account_id}`)
    await this.services.enqueueEvent(tx, {
      type: 'billing.changed', event_id: uuidv7(at), occurred_at: occurredAt, change,
      account_id: hold.account_id, ref_id: hold.call_id, version: String(version),
    })
  }

  /**
   * Extend an open hold without changing its amount.
   * @param tx - Shared database transaction owned by the caller.
   * @param holdId - Hold returned by `reserve`.
   * @param expiresAt - Requested deadline, capped at `maxHoldMs` after creation.
   * @returns The effective deadline, never earlier than the current one.
   */
  async renew(tx: BillingTransaction, holdId: string, expiresAt: Date) {
    if (!Number.isFinite(expiresAt.getTime())) throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid deadline')
    const { hold } = await lockHold(tx, holdId)
    if (hold.status !== 'held') throw conflict('Hold already closed')
    const current = new Date(hold.expires_at).getTime()
    const limit = new Date(hold.created_at).getTime() + this.services.maxHoldMs
    const next = new Date(Math.max(current, Math.min(limit, expiresAt.getTime())))
    if (next.getTime() > current) {
      await tx.execute(sql`
        UPDATE billing.billing_holds SET expires_at = ${next.toISOString()} WHERE id = ${hold.id}`)
    }
    return next
  }

  /**
   * Charge verified usage at the frozen rates and free the rest of the hold.
   * The charge counts toward the UTC month in which the call was reserved.
   * @param tx - Shared database transaction owned by the caller.
   * @param holdId - Hold returned by `reserve`.
   * @param usage - Final quantity for every priced metric. `input_tokens` includes cache hits.
   * @param provider - Provider receipt reference. Retries must send the same one.
   * @returns The charge, freed credits and transaction ID. Identical retries return the original receipt.
   */
  async settle(tx: BillingTransaction, holdId: string, usage: Usage, provider: string): Promise<Settlement> {
    const { account, hold } = await lockHold(tx, holdId)
    if (hold.status !== 'held') {
      const outcome = holdOutcomeSchema.parse(hold.outcome)
      if (!('usage' in outcome) || outcome.provider_ref !== provider ||
          !isDeepStrictEqual(outcome.usage, serializeUsage(usage))) {
        throw conflict('Hold already closed with a different result')
      }
      return settlement(hold)
    }
    if (!provider.trim()) throw new BillingError('HUA_API_BAD_REQUEST', 'Missing provider receipt')
    const { C, items } = finalCharge(hold, usage)
    const { model } = holdRequestSchema.parse(hold.request)
    const balance = account.balance - C
    const at = this.clock()
    const transactionId = uuidv7(at)
    const measured = items.map(({ metric, quantity }) => ({ metric, quantity: String(quantity) }))

    await tx.execute(sql`
      UPDATE billing.credit_balances SET balance = ${String(balance)} WHERE account_id = ${account.accountId}`)
    await tx.execute(sql`
      INSERT INTO billing.billing_transactions
        (id, account_id, type, ref_kind, ref_id, delta, balance_after, model, provider, task_kind, usage, occurred_at)
      VALUES (${transactionId}, ${account.accountId}, 'settle', ${hold.call_kind}, ${hold.call_id},
              ${String(-C)}, ${String(balance)}, ${model.model}, ${model.provider}, ${model.task_kind},
              ${JSON.stringify(measured)}::jsonb, ${new Date(at).toISOString()})`)
    for (const { metric, quantity, amount } of items) {
      await tx.execute(sql`
        INSERT INTO billing.account_quota_usage AS u (account_id, month_start, metric, quantity, credits)
        VALUES (${account.accountId}, ${hold.usage_month}, ${metric}, ${String(quantity)}, ${String(amount)})
        ON CONFLICT (account_id, month_start, metric) DO UPDATE
        SET quantity = u.quantity + excluded.quantity, credits = u.credits + excluded.credits`)
    }
    await this.close(tx, hold, account.version + 1n, 'settle', { usage: serializeUsage(usage), provider_ref: provider }, at)
    return { status: 'settled', transactionId, C, releasedAmount: BigInt(hold.amount) - C }
  }

  /**
   * Free the whole hold without a charge.
   * @param tx - Shared database transaction owned by the caller.
   * @param holdId - Hold returned by `reserve`.
   * @param reason - `expired_unverified` is accepted only once the current deadline has passed.
   * @returns The freed credits. Retries with the same reason return the original receipt.
   */
  async release(tx: BillingTransaction, holdId: string, reason: ReleaseReason): Promise<Release> {
    const { account, hold } = await lockHold(tx, holdId)
    if (hold.status !== 'held') {
      const outcome = holdOutcomeSchema.parse(hold.outcome)
      if (!('reason' in outcome) || outcome.reason !== reason) {
        throw conflict('Hold already closed with a different result')
      }
      return released(hold)
    }
    const at = this.clock()
    if (reason === 'expired_unverified' && at < new Date(hold.expires_at).getTime()) {
      throw conflict('Hold has not expired')
    }
    await this.close(tx, hold, account.version + 1n, 'release', { reason }, at)
    return released(hold)
  }

  /**
   * Read a committed hold, for example after an uncertain commit.
   * @param accountId - Verified account UUID.
   * @param ref - Call kind and ID passed to `reserve`.
   * @returns The hold with its current deadline and terminal receipt, or null when this account has none.
   */
  async lookup(accountId: string, ref: CallRef): Promise<Hold | null> {
    const row = await readHold(this.services.db, sql`
      h.account_id = ${accountId} AND h.call_kind = ${ref.kind} AND h.call_id = ${ref.id}`)
    if (!row) return null
    const reservation = {
      holdId: row.id,
      H: BigInt(row.amount),
      priceVersion: BigInt(holdRequestSchema.parse(row.request).price_version),
      expiresAt: new Date(row.expires_at),
    }
    if (row.status === 'held') return { ...reservation, status: 'held' }
    return { ...reservation, ...(row.status === 'settled' ? settlement(row) : released(row)) }
  }
}

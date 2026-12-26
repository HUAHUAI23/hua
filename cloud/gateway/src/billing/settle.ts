import { isDeepStrictEqual } from 'node:util'
import { sql } from 'drizzle-orm'
import { BillingError } from '../../../api/src/billing/reserve.ts'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { CallRef, GatewayCloudApi, Hold, Release, ReleaseReason, Settlement, Usage } from '../contracts/cloud-api.ts'
import type { ErrorCode } from '../contracts/http.ts'
import { beginReconciliation, finishUnsent, finishWork, table, type Completion, type WorkLease } from '../db/leases.ts'
import type { GatewayTransaction, RecordStatus } from './reserve.ts'

/** Bound inputs stay readable this long after their task ends (CLD-GW §4). */
const INPUT_RETENTION = '24 hours'

export interface SettlementServices {
  readonly db: CloudDatabase
  readonly api: Pick<GatewayCloudApi<GatewayTransaction>, 'settle' | 'release' | 'lookup'>
}

type From<To extends Completion['to']> = Extract<Completion, { to: To }>['from']
/** Endings with verified usage. An interrupted stream still charges the tokens the provider reported. */
export type ChargedEnd =
  | { readonly from: From<'succeeded'>; readonly to: 'succeeded' }
  | { readonly from: Exclude<From<'interrupted'>, 'held'>; readonly to: 'interrupted'; readonly errorCode?: ErrorCode }
/**
 * Endings without a charge. `interrupted` is the chat form of `cancelled`.
 * `HUA_GW_OUTCOME_UNKNOWN` closes an unverifiable call and is accepted only after its hold expires.
 * Every other ending states that the provider charged nothing.
 */
export type UnsentEnd =
  | { readonly to: 'failed'; readonly errorCode: ErrorCode }
  | { readonly to: 'cancelled' }
  | { readonly to: 'interrupted' }
/** An uncharged ending of a claimed record. `from` is the status its lease holder last wrote or read. */
export type FreeEnd =
  | { readonly from: From<'failed'>; readonly to: 'failed'; readonly errorCode: ErrorCode }
  | { readonly from: From<'cancelled'>; readonly to: 'cancelled' }
  | { readonly from: From<'interrupted'>; readonly to: 'interrupted' }

export type Closing =
  /** The record and the hold are closed. A repeated call returns the original receipt. */
  | { readonly outcome: 'closed'; readonly receipt: Settlement | Release }
  /** CLD-API refused this result and nothing was charged. The caller keeps the lease and must reschedule. */
  | { readonly outcome: 'reconciling' }
  /** Another writer owns the record, or already ended it differently. The caller must stop writing. */
  | { readonly outcome: 'lost'; readonly status: RecordStatus }

type End = { readonly to: Completion['to']; readonly errorCode?: ErrorCode }
/** Quantities to charge, or the reason nothing is charged. */
type Bill = { readonly usage: Usage } | { readonly reason: ReleaseReason }
type Billed = { hold_id: string; receipt: string | null }
type Ended = { account_id: string; status: RecordStatus; error_code: string | null; usage: Record<string, string> | null }

function serialize(usage: Usage) {
  return Object.fromEntries(Object.entries(usage).map(([metric, quantity]) => [metric, String(quantity)]))
}

function releaseReason(end: UnsentEnd): ReleaseReason {
  if (end.to !== 'failed') return 'cancelled_unbilled'
  return end.errorCode === 'HUA_GW_OUTCOME_UNKNOWN' ? 'expired_unverified' : 'failed_unbilled'
}

function receiptOf(hold: Hold | null, status: 'settled' | 'released'): Settlement | Release {
  if (hold?.status === 'settled' && status === 'settled') {
    const { transactionId, C, releasedAmount } = hold
    return { status: 'settled', transactionId, C, releasedAmount }
  }
  if (hold?.status === 'released' && status === 'released') {
    return { status: 'released', releasedAmount: hold.releasedAmount }
  }
  throw new Error('The ended record and its hold disagree')
}

/**
 * End a call by writing its terminal status and closing its hold in one transaction.
 * The conditional status update elects one ending, so success and cancellation never both reach CLD-API.
 * After an uncertain commit, repeat the same method with the same arguments.
 */
export class GatewaySettlements {
  constructor(private readonly services: SettlementServices) {}

  /**
   * Charge verified usage and free the rest of the hold.
   * @param lease - Live lease on the record.
   * @param end - Status the caller last wrote or read, and the terminal status.
   * @param usage - Final quantity for every priced metric. `input_tokens` includes cache hits.
   * @returns The receipt, or why nothing was charged. Usage CLD-API refuses moves the record to `reconciling`.
   */
  settle(lease: WorkLease, end: ChargedEnd, usage: Usage): Promise<Closing> {
    return this.closeClaimed(lease, end, { usage })
  }

  /**
   * Free the whole hold of a claimed record.
   * @param lease - Live lease on the record.
   * @param end - Status the caller last wrote or read, the terminal status and the public error code.
   * @returns The receipt, or why the hold is still open.
   */
  release(lease: WorkLease, end: FreeEnd): Promise<Closing> {
    return this.closeClaimed(lease, end, { reason: releaseReason(end) })
  }

  /**
   * Free the hold of a record nobody has claimed, without waiting for it to become due.
   * `lost` with an active status means a sender or worker claimed it, so a cancellation must be recorded as a request instead.
   * @param ref - Accepted record.
   * @param end - Terminal status and public error code.
   * @returns The receipt, or the status that prevented the release.
   */
  async releaseUnsent(ref: CallRef, end: UnsentEnd): Promise<Closing> {
    const bill = { reason: releaseReason(end) }
    return await this.close(ref, end, bill, tx => finishUnsent(tx, ref, end.to)) ?? this.replay(ref, end, bill)
  }

  private async closeClaimed(lease: WorkLease, end: ChargedEnd | FreeEnd, bill: Bill): Promise<Closing> {
    try {
      const closed = await this.close(lease, end, bill, tx => finishWork(tx, lease, end))
      if (closed) return closed
    } catch (error) {
      if (!(error instanceof BillingError) || error.code !== 'HUA_BILLING_HOLD_CONFLICT') throw error
      // The refusal rolled back the terminal status, so the lease still protects the record.
      if (await beginReconciliation(this.services.db, lease, end.from)) return { outcome: 'reconciling' }
    }
    return this.replay(lease, end, bill)
  }

  /** Null means another ending won, or the lease expired. Any failure rolls back both sides. */
  private close(ref: CallRef, end: End, bill: Bill, finish: (tx: GatewayTransaction) => Promise<boolean>) {
    const { db, api } = this.services
    const target = table(ref.kind)
    return db.transaction(async (tx): Promise<Closing | null> => {
      if (!await finish(tx)) return null
      const provider = ref.kind === 'llm' ? sql`provider_request_id` : sql`provider_task_id`
      const [row] = await tx.execute<Billed>(sql`
        UPDATE ${target} SET error_code = ${end.errorCode ?? null} WHERE id = ${ref.id}
        RETURNING hold_id, coalesce(${provider}, submission_id) AS receipt`)
      if (!row) throw new Error('The ended record disappeared')
      if (ref.kind === 'media') {
        await tx.execute(sql`
          UPDATE gateway.gateway_temp_objects AS o
          SET expires_at = t.settled_at + CASE
            WHEN o.purpose = 'input' THEN ${INPUT_RETENTION}::interval
            WHEN t.status = 'succeeded' AND o.verified_at IS NOT NULL THEN interval '72 hours'
            ELSE interval '0' END, updated_at = clock_timestamp()
          FROM gateway.gateway_tasks t
          WHERE t.id = ${ref.id} AND o.account_id = t.account_id AND o.client_task_id = t.client_task_id
            AND o.task_id = t.id`)
      }
      if ('reason' in bill) return { outcome: 'closed', receipt: await api.release(tx, row.hold_id, bill.reason) }
      const receipt = await api.settle(tx, row.hold_id, bill.usage, row.receipt ?? '')
      // CLD-API has validated the quantities, so an invalid one never reaches the column constraints.
      const { input_tokens, cached_tokens, output_tokens } = serialize(bill.usage)
      const tokens = ref.kind === 'llm' ? sql`, input_tokens = ${input_tokens ?? null},
        cached_tokens = ${cached_tokens ?? null}, output_tokens = ${output_tokens ?? null}` : sql.empty()
      await tx.execute(sql`
        UPDATE ${target} SET usage = ${JSON.stringify(serialize(bill.usage))}::jsonb ${tokens} WHERE id = ${ref.id}`)
      return { outcome: 'closed', receipt }
    })
  }

  /** Read-only, so repeating a request cannot charge again. */
  private async replay(ref: CallRef, end: End, bill: Bill): Promise<Closing> {
    const [row] = await this.services.db.execute<Ended>(sql`
      SELECT account_id, status, error_code, usage FROM ${table(ref.kind)} WHERE id = ${ref.id}`)
    if (!row) throw new Error('Unknown gateway record')
    const usage = 'usage' in bill ? serialize(bill.usage) : null
    if (row.status !== end.to || row.error_code !== (end.errorCode ?? null) || !isDeepStrictEqual(row.usage, usage)) {
      return { outcome: 'lost', status: row.status }
    }
    const hold = await this.services.api.lookup(row.account_id, ref)
    return { outcome: 'closed', receipt: receiptOf(hold, usage ? 'settled' : 'released') }
  }
}

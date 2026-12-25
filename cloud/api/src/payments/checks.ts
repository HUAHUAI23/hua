/**
 * Moves unfinished payments along when no notification does: settles paid trades, and withdraws the
 * ones that were cancelled or expired. All state is in the payment row, so any process can continue
 * after a restart. Adapted from mina's `payments.service.ts` and `payments.repository.ts`.
 */
import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'
import { OpsError } from '../ops/commands.ts'
import { PaymentGatewayError } from './gateway.ts'
import type { PaymentSettlement } from './settlement.ts'

const BATCH_SIZE = 20
/** Longer than a query, a close and a cancel that all run into the adapters' request timeout. */
const LEASE_SECONDS = 60
/** A buyer may be confirming at the last second, so wait this long past expiry before withdrawing. */
const EXPIRY_GRACE_SECONDS = 30
/** The trade changed while it was being withdrawn. */
const RECHECK_SECONDS = 5
const MAX_BACKOFF_SECONDS = 300

interface Claim extends Record<string, unknown> {
  id: string
  lease_token: string
  /** Checks since the provider last answered, including those a stopped process left unfinished. */
  check_count: number
  age_seconds: number
  closing: boolean
}

interface Options {
  /** Unanswered checks before a payment needs an operator. Checks continue afterwards. */
  maxAttempts: number
  /** Called again after every further failure, so deduplicate by payment ID. */
  alert(paymentId: string, code: string): Promise<void>
}

export class PaymentChecks {
  constructor(
    private readonly db: CloudDatabase,
    private readonly settlement: Pick<PaymentSettlement, 'sync' | 'withdraw'>,
    private readonly options: Options,
  ) {
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1) {
      throw new RangeError('maxAttempts must be a positive safe integer')
    }
  }

  /** Check one batch of due payments and return its size. Instances never check the same payment at once. */
  async advance() {
    const claims = await this.#claim()
    const results = await Promise.allSettled(claims.map(claim => this.#check(claim)))
    for (const [index, result] of results.entries()) {
      // The lease expires and another pass repeats the check.
      if (result.status === 'rejected') console.error('Payment check interrupted', { paymentId: claims[index]?.id })
    }
    return claims.length
  }

  #claim() {
    return this.db.execute<Claim>(sql`
      WITH due AS (
        SELECT id FROM payments.payments
        WHERE status IN ('creating', 'pending') AND next_check_at <= clock_timestamp()
          AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        ORDER BY next_check_at, id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )
      UPDATE payments.payments AS p
      SET lease_token = ${uuidv7()}, lease_until = clock_timestamp() + ${LEASE_SECONDS} * interval '1 second',
          check_count = check_count + 1, updated_at = now()
      FROM due WHERE p.id = due.id
      RETURNING p.id, p.lease_token, p.check_count,
        extract(epoch FROM clock_timestamp() - p.created_at)::float8 AS age_seconds,
        (p.close_requested_at IS NOT NULL
          OR p.expires_at + ${EXPIRY_GRACE_SECONDS} * interval '1 second' <= clock_timestamp()) AS closing`)
  }

  async #check(claim: Claim) {
    try {
      const trade = await this.settlement.sync(claim.id, 'scheduler')
      if (trade.state !== 'waiting') return
      if (!claim.closing) return await this.#wait(claim)
      if (!await this.settlement.withdraw(claim.id)) await this.#release(claim, RECHECK_SECONDS)
    } catch (error) {
      if (!(error instanceof OpsError)) throw error
      const { cause } = error
      const permanent = error.code === 'HUA_PAYMENT_MISMATCH' || (cause instanceof PaymentGatewayError && !cause.retryable)
      await this.#release(claim, permanent ? MAX_BACKOFF_SECONDS : backoffSeconds(claim.check_count))
      if (permanent || claim.check_count >= this.options.maxAttempts) await this.options.alert(claim.id, error.code)
    }
  }

  /** Still unpaid. A cancellation requested during this check is handled by the next pass. */
  #wait(claim: Claim) {
    return this.#release(claim, nextCheckSeconds(claim.age_seconds), sql`, check_count = 0, last_error_code = NULL`)
  }

  /** Writes nothing when the payment is final or another process took over the lease. */
  async #release(claim: Claim, seconds: number, answered?: SQL) {
    await this.db.execute(sql`
      UPDATE payments.payments
      SET lease_token = NULL, lease_until = NULL, updated_at = now(),
          next_check_at = clock_timestamp()
            + CASE WHEN close_requested_at IS NOT NULL AND NOT ${claim.closing}::boolean THEN 0 ELSE ${seconds}::integer END * interval '1 second'
          ${answered ?? sql``}
      WHERE id = ${claim.id} AND lease_token = ${claim.lease_token} AND status IN ('creating', 'pending')`)
  }
}

/** Every 10 seconds for two minutes, every 30 until ten, then every minute. */
function nextCheckSeconds(age: number) {
  return age < 120 ? 10 : age < 600 ? 30 : 60
}

/** 15 seconds, doubling up to `MAX_BACKOFF_SECONDS`. */
function backoffSeconds(attempts: number) {
  return Math.min(MAX_BACKOFF_SECONDS, 15 * 2 ** Math.min(attempts - 1, 5))
}

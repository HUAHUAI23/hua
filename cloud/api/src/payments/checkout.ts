/**
 * Opens a payment for an order: the row commits with the order, then the provider is called without
 * holding a transaction. Adapted from mina's `payments.service.ts` and `payments.repository.ts`.
 *
 * A checkout is returned only after it was stored under the attempt's lease. A trade whose attempt was
 * lost or refused has therefore never been shown to anyone and cannot have been paid.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { Order } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import { PaymentGatewayError, type PaymentProvider, type TradeState } from './gateway.ts'
import type { PaymentMethods } from './methods.ts'

type Reader = Pick<CloudDatabase, 'execute'>
export type PaymentSubject = 'membership_order' | 'credit_top_up'

/** Longer than a query and a create that both run into the adapters' request timeout. */
const LEASE_SECONDS = 60
const FIRST_CHECK_SECONDS = 10

export interface NewPayment {
  accountId: string
  subject: PaymentSubject
  subjectId: string
  methodId: string
  provider: PaymentProvider
  amountMinor: string
  currency: 'CNY'
  /** Shown in the payer's app. */
  description: string
  expiresAt: string
}

/** The right to call the provider for a payment that has no checkout yet. */
interface Attempt extends Record<string, unknown> {
  id: string
  trade_no: string
  subject_type: PaymentSubject
  subject_id: string
  method_id: string
  provider: PaymentProvider
  amount_minor: string
  currency: 'CNY'
  description: string
  expires_at: Date | string
  lease_token: string
}
const attemptColumns = sql`id, trade_no, subject_type, subject_id, method_id, provider, amount_minor::text,
  currency, description, expires_at, lease_token`

export interface PaymentView {
  provider: PaymentProvider
  /** The provider has not confirmed a checkout yet. */
  creating: boolean
  status: Order['payment_status']
  /** Present while the code can still be paid. */
  content?: string
}

/** The buyer's view of a stored payment status. */
export function paymentStatus(status: string): Order['payment_status'] {
  if (status === 'creating' || status === 'pending') return 'unpaid'
  return status === 'succeeded' ? 'paid' : 'closed'
}

/** `P`, UTC `yyyyMMddHHmmss` and 12 random digits. Sortable and accepted by every provider. */
export function newTradeNo(now = Date.now()) {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => String(byte % 10)).join('')
  return 'P' + stamp + digits
}

export class PaymentCheckouts {
  constructor(
    private readonly db: CloudDatabase,
    private readonly methods: Pick<PaymentMethods, 'current' | 'open'>,
    /** Runs in the transaction that ends a payment the provider refused. */
    private readonly refused: (tx: OpsTransaction, subject: PaymentSubject, subjectId: string) => Promise<void>,
    /** Applies a trade that a resumed attempt found already paid or closed. */
    private readonly settle: (paymentId: string, trade: TradeState) => Promise<void>,
  ) {}

  /** Insert with the order. The returned attempt already holds the lease. Start it after commit. */
  async insert(tx: OpsTransaction, input: NewPayment): Promise<Attempt> {
    const [row] = await tx.execute<Attempt>(sql`
      INSERT INTO payments.payments
        (id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor, currency, description,
         expires_at, lease_token, lease_until, next_check_at)
      VALUES (${uuidv7()}, ${newTradeNo()}, ${input.accountId}, ${input.subject}, ${input.subjectId}, ${input.methodId},
              ${input.provider}, ${input.amountMinor}, ${input.currency}, ${input.description}, ${input.expiresAt},
              ${uuidv7()}, clock_timestamp() + ${LEASE_SECONDS} * interval '1 second',
              clock_timestamp() + ${LEASE_SECONDS} * interval '1 second')
      RETURNING ${attemptColumns}`)
    if (!row) throw new Error('Missing payment')
    return row
  }

  /** Call the provider for a payment that was just inserted. */
  start(attempt: Attempt) {
    return this.#run(attempt, false)
  }

  /** Continue an interrupted or inconclusive creation with the original trade number, unless one is running. */
  async resume(subjectId: string) {
    const [attempt] = await this.db.execute<Attempt>(sql`
      UPDATE payments.payments
      SET lease_token = ${uuidv7()}, lease_until = clock_timestamp() + ${LEASE_SECONDS} * interval '1 second',
          next_check_at = clock_timestamp() + ${LEASE_SECONDS} * interval '1 second', updated_at = now()
      WHERE subject_type IN ('membership_order', 'credit_top_up') AND subject_id = ${subjectId}
        AND status = 'creating' AND close_requested_at IS NULL AND expires_at > clock_timestamp()
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())
      RETURNING ${attemptColumns}`)
    if (attempt) await this.#run(attempt, true)
  }

  /**
   * Ask `PaymentChecks` to withdraw the trade as soon as it can. Returns whether the payment is still
   * open. Locks the payment, so change the order afterwards, as settlement does.
   */
  async requestClose(tx: OpsTransaction, subjectId: string) {
    const open = await tx.execute(sql`
      UPDATE payments.payments
      SET next_check_at = CASE WHEN close_requested_at IS NULL THEN clock_timestamp() ELSE next_check_at END,
          close_requested_at = coalesce(close_requested_at, clock_timestamp()), close_reason = 'cancelled', updated_at = now()
      WHERE subject_type IN ('membership_order', 'credit_top_up') AND subject_id = ${subjectId}
        AND status IN ('creating', 'pending')
      RETURNING id`)
    return open.length > 0
  }

  async #run(attempt: Attempt, resumed: boolean) {
    let submitted = false
    try {
      const session = await this.methods.open(this.db, attempt.method_id)
      if (resumed) {
        const trade = await session.query(attempt.trade_no)
        if (trade.state !== 'waiting') return await this.settle(attempt.id, trade)
      }
      submitted = true
      const { checkout } = await session.create({
        tradeNo: attempt.trade_no, amountMinor: BigInt(attempt.amount_minor), currency: attempt.currency,
        description: attempt.description, expiresAt: new Date(attempt.expires_at),
      })
      await this.#store(attempt, checkout)
    } catch (error) {
      if (!(error instanceof PaymentGatewayError || error instanceof OpsError)) throw error
      console.error('Payment creation failed', { paymentId: attempt.id, code: error.code })
      if (submitted && error instanceof PaymentGatewayError && !error.retryable) await this.#refuse(attempt, error.code)
      else await this.#release(attempt, error.code)
    }
  }

  async #store(attempt: Attempt, checkout: { kind: 'qr'; content: string }) {
    await this.db.transaction(async tx => {
      const stored = await tx.execute(sql`
        UPDATE payments.payments
        SET status = 'pending', checkout = ${JSON.stringify(checkout)}::jsonb, last_error_code = NULL,
            lease_token = NULL, lease_until = NULL, updated_at = now(),
            next_check_at = clock_timestamp() + ${FIRST_CHECK_SECONDS} * interval '1 second'
        WHERE ${held(attempt)} RETURNING id`)
      if (stored.length) await record(tx, attempt, 'created')
    })
  }

  async #refuse(attempt: Attempt, code: string) {
    await this.db.transaction(async tx => {
      const failed = await tx.execute(sql`
        UPDATE payments.payments
        SET status = 'failed', last_error_code = ${code}, closed_at = clock_timestamp(),
            lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE ${held(attempt)} RETURNING id`)
      if (!failed.length) return
      await record(tx, attempt, 'create_failed', code)
      await this.refused(tx, attempt.subject_type, attempt.subject_id)
    })
  }

  /** The outcome is unknown. Keep the order open for the same trade number. */
  async #release(attempt: Attempt, code: string | null = null) {
    await this.db.transaction(async tx => {
      const released = await tx.execute(sql`
        UPDATE payments.payments
        SET last_error_code = ${code}, lease_token = NULL, lease_until = NULL, updated_at = now(),
            next_check_at = clock_timestamp()
        WHERE ${held(attempt)} RETURNING id`)
      if (released.length && code) await record(tx, attempt, 'create_failed', code)
    })
  }

  /** Payments by order ID. */
  async forOrders(db: Reader, orderIds: readonly string[]) {
    const views = new Map<string, PaymentView>()
    if (!orderIds.length) return views
    const rows = await db.execute<{ subject_id: string; provider: PaymentProvider; status: string; content: string | null }>(sql`
      SELECT subject_id, provider, status,
             CASE WHEN status = 'pending' AND expires_at > clock_timestamp() THEN checkout->>'content' END AS content
      FROM payments.payments
      WHERE subject_type IN ('membership_order', 'credit_top_up') AND subject_id IN ${orderIds}`)
    for (const { subject_id, provider, status, content } of rows) {
      views.set(subject_id, {
        provider, creating: status === 'creating',
        status: paymentStatus(status),
        ...(content && { content }),
      })
    }
    return views
  }
}

/** An attempt that outlived its lease may no longer write. */
function held(attempt: Attempt) {
  return sql`id = ${attempt.id} AND status = 'creating' AND lease_token = ${attempt.lease_token}`
}

async function record(tx: OpsTransaction, attempt: Attempt, kind: 'created' | 'create_failed', code: string | null = null) {
  await tx.execute(sql`
    INSERT INTO payments.payment_events (id, payment_id, provider, event_id, kind, source, error_code)
    VALUES (${uuidv7()}, ${attempt.id}, ${attempt.provider}, ${attempt.lease_token}, ${kind}, 'request', ${code})`)
}

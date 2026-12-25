/**
 * The only writer of a payment's outcome. Provider notifications, scheduled and operator rechecks,
 * resumed checkouts and withdrawals all end in one transaction, which decides under the account lock
 * and the payment row lock, so whichever arrives first settles and the others find the result.
 * Adapted from mina's `payments.service.ts` and `payments.repository.ts`.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import { enqueueEvent } from '../ops/events.ts'
import { paymentStatus, type PaymentSubject } from './checkout.ts'
import {
  PaymentGatewayError, tradeFactId,
  type GatewayNotification, type GatewaySession, type PaymentProvider, type TradeState,
} from './gateway.ts'
import type { PaymentMethods } from './methods.ts'

type Source = 'request' | 'notify' | 'sync' | 'scheduler' | 'admin'
/** The provider's final answer. `refunded` means a withdrawal returned money that had just been paid. */
type Outcome =
  | Extract<TradeState, { state: 'paid' }>
  | { state: 'closed' | 'refunded'; providerTradeId?: string; providerState?: string }

/** How an outcome was learned. */
interface Evidence {
  kind: 'notified' | 'queried' | 'withdrawn'
  source: Source
  /** Identifies repeats of the same fact, which are stored once. */
  eventId(tradeNo: string): string
}

export interface PaidSubject {
  accountId: string
  subject: PaymentSubject
  subjectId: string
  amountMinor: string
}

/** What a payment buys. Every method runs in the settling transaction, and a failure rolls all of it back. */
export interface PaymentSubjects {
  /** Lock the account until commit. Runs before the payment row is locked. */
  lock(tx: OpsTransaction, payment: PaidSubject): Promise<void>
  /** Mark the order paid and grant its product. */
  paid(tx: OpsTransaction, payment: PaidSubject): Promise<void>
  /** Runs once the trade can no longer be paid. */
  closed(tx: OpsTransaction, payment: PaidSubject): Promise<void>
}

interface PaymentRow extends Record<string, unknown> {
  id: string
  trade_no: string
  account_id: string
  subject_type: PaymentSubject
  subject_id: string
  method_id: string
  provider: PaymentProvider
  amount_minor: string
  currency: string
  status: string
  provider_trade_id: string | null
}
const columns = sql`id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor::text,
  currency, status, provider_trade_id`

export interface SettlementOptions {
  /** Called when a provider callback or checkout replay records contradicting trade facts. */
  alert?(paymentId: string, code: string): Promise<void>
}

export class PaymentSettlement {
  constructor(
    private readonly db: CloudDatabase,
    private readonly methods: Pick<PaymentMethods, 'open' | 'openAll' | 'replacement' | 'acknowledge'>,
    private readonly subjects: PaymentSubjects,
    private readonly options: SettlementOptions = {},
  ) {}

  /** Never throws. Only a committed outcome is acknowledged, so the provider repeats everything else. */
  async notify(provider: PaymentProvider, body: string, headers: Readonly<Record<string, string>>) {
    let ok = false
    try {
      const { payment, notification } = await this.#verify(provider, body, headers)
      await this.apply(payment.id, notification.trade, 'notify', notification.eventId)
      ok = true
    } catch (error) {
      console.error('Payment notification rejected', { provider, code: errorCode(error) })
    }
    return this.methods.acknowledge(provider, ok)
  }

  /** Ask the provider about one payment and apply the answer. Never call it inside a transaction. */
  async sync(paymentId: string, source: Exclude<Source, 'notify'>) {
    const trade = await this.#ask(paymentId, (session, tradeNo) => session.query(tradeNo))
    await this.apply(paymentId, trade, source)
    return trade
  }

  /**
   * Make an unpaid trade unpayable at the provider, then close its order. Query first, because a paid
   * trade must settle instead. Returns false when the trade just left the waiting state and must be
   * queried again. Never call it inside a transaction.
   */
  async withdraw(paymentId: string) {
    const state = await this.#ask(paymentId, (session, tradeNo) => session.withdraw(tradeNo))
    if (state === 'recheck') return false
    await this.#conclude(paymentId, { state }, {
      kind: 'withdrawn', source: 'scheduler', eventId: tradeNo => 'withdraw:' + tradeNo,
    })
    return true
  }

  async #ask<T>(paymentId: string, call: (session: GatewaySession, tradeNo: string) => Promise<T>) {
    const [payment] = await this.db.execute<PaymentRow>(sql`SELECT ${columns} FROM payments.payments WHERE id = ${paymentId}`)
    if (!payment) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
    try {
      const pinned = await this.methods.open(this.db, payment.method_id)
      try {
        return await call(pinned, payment.trade_no)
      } catch (error) {
        // A provider that already dropped the old keys refuses them, or signs answers they cannot verify.
        const refused = error instanceof PaymentGatewayError && (!error.retryable || error.code.endsWith('SIGNATURE_INVALID'))
        if (!refused) throw error
        const current = await this.methods.replacement(this.db, payment.provider, payment.method_id, pinned.identity)
        if (!current) throw error
        return await call(current, payment.trade_no)
      }
    } catch (error) {
      await this.#recordFailure(payment.id, errorCode(error))
      if (error instanceof PaymentGatewayError) throw new OpsError('HUA_PAYMENT_UNAVAILABLE', undefined, { cause: error })
      throw error
    }
  }

  /** Operator recheck. The reference keeps the status, so repeating the key returns the original answer. */
  readonly syncPayment: AdminOperations['syncPayment'] = {
    prepare: async ({ id }) => {
      await this.sync(id, 'admin')
      return async tx => {
        const [row] = await tx.execute<{ status: string }>(sql`SELECT status FROM payments.payments WHERE id = ${id}`)
        if (!row) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
        return id + '/' + paymentStatus(row.status)
      }
    },
    read: async (tx, ref) => {
      const [id, status] = ref.split('/')
      const [row] = await tx.execute<{ subject_id: string }>(sql`SELECT subject_id FROM payments.payments WHERE id = ${id}`)
      if (!id || !row || (status !== 'unpaid' && status !== 'paid' && status !== 'closed')) {
        throw new Error('Invalid payment result reference')
      }
      return { payment_id: id, order_id: row.subject_id, status }
    },
  }

  /**
   * Apply verified trade facts once. Throws `HUA_PAYMENT_MISMATCH` after recording facts that
   * contradict the payment, and `HUA_PAYMENT_UNAVAILABLE` when the transaction rolled back.
   */
  async apply(paymentId: string, trade: TradeState, source: Source, eventId?: string) {
    if (trade.state === 'waiting') return
    await this.#conclude(paymentId, trade, {
      kind: source === 'notify' ? 'notified' : 'queried', source, eventId: tradeNo => eventId ?? tradeFactId(tradeNo, trade),
    })
  }

  async #conclude(paymentId: string, outcome: Outcome, evidence: Evidence) {
    let matched: boolean
    try {
      matched = await this.db.transaction(tx => this.#settle(tx, paymentId, outcome, evidence))
    } catch (error) {
      const code = errorCode(error)
      console.error('Payment settlement rolled back', { paymentId, code })
      await this.#recordFailure(paymentId, code)
      throw new OpsError(code === 'HUA_PAYMENT_MISMATCH' ? code : 'HUA_PAYMENT_UNAVAILABLE', undefined, { cause: error })
    }
    if (matched) return
    await this.#mismatched(paymentId, evidence.source)
  }

  async #settle(tx: OpsTransaction, paymentId: string, outcome: Outcome, { kind, source, eventId }: Evidence) {
    const [found] = await tx.execute<PaymentRow>(sql`SELECT ${columns} FROM payments.payments WHERE id = ${paymentId}`)
    if (!found) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
    const subject: PaidSubject = {
      accountId: found.account_id, subject: found.subject_type, subjectId: found.subject_id, amountMinor: found.amount_minor,
    }
    await this.subjects.lock(tx, subject)
    const [payment] = await tx.execute<PaymentRow>(sql`
      SELECT ${columns} FROM payments.payments WHERE id = ${paymentId} FOR UPDATE`)
    if (!payment) throw new OpsError('HUA_PAYMENT_NOT_FOUND')

    const event = { source, outcome, eventId: eventId(payment.trade_no) }
    await record(tx, payment, kind, event)
    if (!await matches(tx, payment, outcome)) {
      await record(tx, payment, 'mismatch', event)
      return false
    }
    if (payment.status !== 'creating' && payment.status !== 'pending') return true

    // Clearing the lease discards the answer of a checkout that is still being created.
    if (outcome.state === 'paid') {
      await tx.execute(sql`
        UPDATE payments.payments
        SET status = 'succeeded', provider_trade_id = ${outcome.providerTradeId},
            paid_amount_minor = ${String(outcome.paidAmountMinor)}, paid_at = coalesce(${outcome.paidAt ?? null}, clock_timestamp()),
            close_reason = NULL, close_requested_at = NULL, last_error_code = NULL,
            lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE id = ${payment.id}`)
      await this.subjects.paid(tx, subject)
    } else {
      await tx.execute(sql`
        UPDATE payments.payments
        SET status = ${outcome.state}, closed_at = clock_timestamp(), last_error_code = NULL,
            close_reason = coalesce(close_reason, CASE WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'provider' END),
            lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE id = ${payment.id}`)
      await this.subjects.closed(tx, subject)
    }
    await record(tx, payment, outcome.state === 'paid' ? 'succeeded' : outcome.state, event)
    await enqueueEvent(tx, {
      type: 'payments.changed', event_id: uuidv7(), occurred_at: new Date().toISOString(),
      payment_id: payment.id, order_id: payment.subject_id, status: outcome.state === 'paid' ? 'paid' : 'closed',
    })
    return true
  }

  /**
   * Find the payment a callback names. Trust the callback under any keys of the merchant, app and
   * environment that payment was opened with, so both sides of a key change verify.
   */
  async #verify(provider: PaymentProvider, body: string, headers: Readonly<Record<string, string>>) {
    let rejected = new PaymentGatewayError('NOTIFY_SIGNATURE_INVALID', false)
    for await (const { id, session } of this.methods.openAll(this.db, provider)) {
      let notification: GatewayNotification
      try {
        notification = session.parseNotification(body, headers)
      } catch (error) {
        if (!(error instanceof PaymentGatewayError)) throw error
        if (error.code !== rejected.code) rejected = error
        continue
      }
      const [payment] = await this.db.execute<PaymentRow>(sql`
        SELECT ${columns} FROM payments.payments WHERE trade_no = ${notification.tradeNo} AND provider = ${provider}`)
      if (!payment) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
      if (payment.method_id === id) return { payment, notification }

      const pinned = await this.methods.open(this.db, payment.method_id)
      if (pinned.identity === session.identity) return { payment, notification }
      try {
        return { payment, notification: pinned.parseNotification(body, headers) }
      } catch (error) {
        if (!(error instanceof PaymentGatewayError)) throw error
        const { trade, eventId } = notification
        await this.db.transaction(tx => record(tx, payment, 'mismatch', { source: 'notify', outcome: trade, eventId }))
        return this.#mismatched(payment.id, 'notify')
      }
    }
    throw rejected
  }

  async #mismatched(paymentId: string, source: Source): Promise<never> {
    console.error('Payment facts do not match', { paymentId })
    await this.#recordFailure(paymentId, 'HUA_PAYMENT_MISMATCH')
    // Scheduled checks alert through `PaymentChecks`, and operator sync returns 409 directly.
    if (source !== 'scheduler' && source !== 'admin') {
      try {
        await this.options.alert?.(paymentId, 'HUA_PAYMENT_MISMATCH')
      } catch {
        // A broken alert transport must not mask `HUA_PAYMENT_MISMATCH` after the mismatch committed.
        console.error('Payment mismatch alert delivery failed', { paymentId })
      }
    }
    throw new OpsError('HUA_PAYMENT_MISMATCH')
  }

  async #recordFailure(paymentId: string, code: string) {
    await this.db.execute(sql`
      UPDATE payments.payments SET last_error_code = ${code}, updated_at = now() WHERE id = ${paymentId}`)
  }
}

/** Whether the facts can belong to this payment in its current state. A refund ends both kinds of trade. */
async function matches(tx: OpsTransaction, payment: PaymentRow, outcome: Outcome) {
  if (payment.status === 'refunded') return true
  if (outcome.state !== 'paid') return payment.status !== 'succeeded'
  if (String(outcome.paidAmountMinor) !== payment.amount_minor || outcome.currency !== payment.currency) return false
  if (payment.status === 'succeeded') return outcome.providerTradeId === payment.provider_trade_id
  if (payment.status !== 'creating' && payment.status !== 'pending') return false
  const used = await tx.execute(sql`
    SELECT id FROM payments.payments WHERE provider = ${payment.provider} AND provider_trade_id = ${outcome.providerTradeId}`)
  return used.length === 0
}

/** Repeats of one event are stored once. */
async function record(
  tx: OpsTransaction, payment: PaymentRow, kind: Evidence['kind'] | 'succeeded' | 'closed' | 'refunded' | 'mismatch',
  { source, outcome, eventId }: { source: Source; outcome: Outcome | TradeState; eventId: string },
) {
  const detail = {
    payment_status: payment.status,
    ...(outcome.state !== 'waiting' && { provider_trade_id: outcome.providerTradeId }),
    ...(outcome.state === 'paid' && { paid_amount_minor: String(outcome.paidAmountMinor) }),
  }
  await tx.execute(sql`
    INSERT INTO payments.payment_events (id, payment_id, provider, event_id, kind, source, provider_state, error_code, detail)
    VALUES (${uuidv7()}, ${payment.id}, ${payment.provider}, ${eventId}, ${kind}, ${source}, ${outcome.providerState ?? null},
            ${kind === 'mismatch' ? 'HUA_PAYMENT_MISMATCH' : null}, ${JSON.stringify(detail)}::jsonb)
    ON CONFLICT (provider, event_id, kind) DO NOTHING`)
}

/** Database errors carry codes too, so only our own and the adapters' reach the payment row. */
function errorCode(error: unknown) {
  if (error instanceof PaymentGatewayError) return error.code
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code === 'string' && code.startsWith('HUA_') ? code : 'HUA_API_INTERNAL'
}

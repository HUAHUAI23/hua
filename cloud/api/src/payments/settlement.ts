/**
 * The only writer of a payment's outcome. Provider notifications, operator rechecks and resumed
 * checkouts all end in `apply`, which decides under the account lock and the payment row lock, so
 * whichever arrives first settles and the others find the result.
 * Adapted from mina's `payments.service.ts` and `payments.repository.ts`.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import { enqueueEvent } from '../ops/events.ts'
import { paymentStatus, type PaymentSubject } from './checkout.ts'
import { PaymentGatewayError, tradeFactId, type GatewayNotification, type PaymentProvider, type TradeState } from './gateway.ts'
import type { PaymentMethods } from './methods.ts'

type FinalTrade = Exclude<TradeState, { state: 'waiting' }>
type Source = 'request' | 'notify' | 'sync' | 'scheduler' | 'admin'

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

export class PaymentSettlement {
  constructor(
    private readonly db: CloudDatabase,
    private readonly methods: Pick<PaymentMethods, 'open' | 'openAll' | 'acknowledge'>,
    private readonly subjects: PaymentSubjects,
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
    const [payment] = await this.db.execute<PaymentRow>(sql`SELECT ${columns} FROM payments.payments WHERE id = ${paymentId}`)
    if (!payment) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
    let trade: TradeState
    try {
      trade = await (await this.methods.open(this.db, payment.method_id)).query(payment.trade_no)
    } catch (error) {
      await this.#recordFailure(payment.id, errorCode(error))
      if (error instanceof PaymentGatewayError) throw new OpsError('HUA_PAYMENT_UNAVAILABLE', undefined, { cause: error })
      throw error
    }
    await this.apply(payment.id, trade, source)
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
    let matched: boolean
    try {
      matched = await this.db.transaction(tx => this.#settle(tx, paymentId, trade, source, eventId))
    } catch (error) {
      const code = errorCode(error)
      console.error('Payment settlement rolled back', { paymentId, code })
      await this.#recordFailure(paymentId, code)
      throw new OpsError(code === 'HUA_PAYMENT_MISMATCH' ? code : 'HUA_PAYMENT_UNAVAILABLE', undefined, { cause: error })
    }
    if (matched) return
    await this.#mismatched(paymentId)
  }

  async #settle(tx: OpsTransaction, paymentId: string, trade: FinalTrade, source: Source, eventId?: string) {
    const [found] = await tx.execute<PaymentRow>(sql`SELECT ${columns} FROM payments.payments WHERE id = ${paymentId}`)
    if (!found) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
    const subject: PaidSubject = {
      accountId: found.account_id, subject: found.subject_type, subjectId: found.subject_id, amountMinor: found.amount_minor,
    }
    await this.subjects.lock(tx, subject)
    const [payment] = await tx.execute<PaymentRow>(sql`
      SELECT ${columns} FROM payments.payments WHERE id = ${paymentId} FOR UPDATE`)
    if (!payment) throw new OpsError('HUA_PAYMENT_NOT_FOUND')

    const event = { source, trade, eventId: eventId ?? tradeFactId(payment.trade_no, trade) }
    await record(tx, payment, source === 'notify' ? 'notified' : 'queried', event)
    if (!await matches(tx, payment, trade)) {
      await record(tx, payment, 'mismatch', event)
      return false
    }
    if (payment.status !== 'creating' && payment.status !== 'pending') return true

    // Clearing the lease discards the answer of a checkout that is still being created.
    if (trade.state === 'paid') {
      await tx.execute(sql`
        UPDATE payments.payments
        SET status = 'succeeded', provider_trade_id = ${trade.providerTradeId},
            paid_amount_minor = ${String(trade.paidAmountMinor)}, paid_at = coalesce(${trade.paidAt ?? null}, clock_timestamp()),
            close_reason = NULL, close_requested_at = NULL, last_error_code = NULL,
            lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE id = ${payment.id}`)
      await this.subjects.paid(tx, subject)
    } else {
      await tx.execute(sql`
        UPDATE payments.payments
        SET status = 'closed', closed_at = clock_timestamp(), last_error_code = NULL,
            close_reason = coalesce(close_reason, CASE WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'provider' END),
            lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE id = ${payment.id}`)
      await this.subjects.closed(tx, subject)
    }
    await record(tx, payment, trade.state === 'paid' ? 'succeeded' : 'closed', event)
    await enqueueEvent(tx, {
      type: 'payments.changed', event_id: uuidv7(), occurred_at: new Date().toISOString(),
      payment_id: payment.id, order_id: payment.subject_id, status: trade.state,
    })
    return true
  }

  /** Find the payment a callback names, and trust the callback only under the keys that payment was opened with. */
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
      try {
        return { payment, notification: pinned.parseNotification(body, headers) }
      } catch (error) {
        if (!(error instanceof PaymentGatewayError)) throw error
        const { trade, eventId } = notification
        await this.db.transaction(tx => record(tx, payment, 'mismatch', { source: 'notify', trade, eventId }))
        return this.#mismatched(payment.id)
      }
    }
    throw rejected
  }

  async #mismatched(paymentId: string): Promise<never> {
    console.error('Payment facts do not match', { paymentId })
    await this.#recordFailure(paymentId, 'HUA_PAYMENT_MISMATCH')
    throw new OpsError('HUA_PAYMENT_MISMATCH')
  }

  async #recordFailure(paymentId: string, code: string) {
    await this.db.execute(sql`
      UPDATE payments.payments SET last_error_code = ${code}, updated_at = now() WHERE id = ${paymentId}`)
  }
}

/** Whether the facts can belong to this payment in its current state. A refund ends both kinds of trade. */
async function matches(tx: OpsTransaction, payment: PaymentRow, trade: FinalTrade) {
  if (payment.status === 'refunded') return true
  if (trade.state === 'closed') return payment.status !== 'succeeded'
  if (String(trade.paidAmountMinor) !== payment.amount_minor || trade.currency !== payment.currency) return false
  if (payment.status === 'succeeded') return trade.providerTradeId === payment.provider_trade_id
  if (payment.status !== 'creating' && payment.status !== 'pending') return false
  const used = await tx.execute(sql`
    SELECT id FROM payments.payments WHERE provider = ${payment.provider} AND provider_trade_id = ${trade.providerTradeId}`)
  return used.length === 0
}

/** Repeats of one event are stored once. */
async function record(
  tx: OpsTransaction, payment: PaymentRow, kind: 'notified' | 'queried' | 'succeeded' | 'closed' | 'mismatch',
  { source, trade, eventId }: { source: Source; trade: TradeState; eventId: string },
) {
  const detail = {
    payment_status: payment.status,
    ...(trade.state !== 'waiting' && { provider_trade_id: trade.providerTradeId }),
    ...(trade.state === 'paid' && { paid_amount_minor: String(trade.paidAmountMinor) }),
  }
  await tx.execute(sql`
    INSERT INTO payments.payment_events (id, payment_id, provider, event_id, kind, source, provider_state, error_code, detail)
    VALUES (${uuidv7()}, ${payment.id}, ${payment.provider}, ${eventId}, ${kind}, ${source}, ${trade.providerState ?? null},
            ${kind === 'mismatch' ? 'HUA_PAYMENT_MISMATCH' : null}, ${JSON.stringify(detail)}::jsonb)
    ON CONFLICT (provider, event_id, kind) DO NOTHING`)
}

/** Database errors carry codes too, so only our own and the adapters' reach the payment row. */
function errorCode(error: unknown) {
  if (error instanceof PaymentGatewayError) return error.code
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code === 'string' && code.startsWith('HUA_') ? code : 'HUA_API_INTERNAL'
}

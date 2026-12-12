/**
 * Payments, their journal and their methods in PostgreSQL. Every status change is one conditional
 * update: the caller that gets the row back owns the transition (docs/design/payments).
 */
import type {
  PaymentCheckout,
  PaymentCloseReason,
  PaymentCurrency,
  PaymentEnvironment,
  PaymentEventKind,
  PaymentEventSource,
  PaymentMethodStatus,
  PaymentProvider,
  PaymentStatus,
} from '@mina/contracts/modules/payments'
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { paymentEvents, paymentMethods, payments } from '../../db/schema'
import type { SealedSecret } from '../../lib/crypto/secret-box'

export const OPEN_STATUSES = ['creating', 'pending'] as const satisfies readonly PaymentStatus[]

type PaymentRow = typeof payments.$inferSelect
type MethodRow = typeof paymentMethods.$inferSelect
type Executor = MinaDbClient | MinaDbTransaction

export interface StoredPayment {
  id: string
  tradeNo: string
  accountId: string
  subjectType: string
  subjectId: string
  methodId: string
  provider: PaymentProvider
  amountMinor: number
  currency: PaymentCurrency
  description: string
  status: PaymentStatus
  checkout?: PaymentCheckout
  providerTradeId?: string
  payer?: string
  paidAmountMinor?: number
  expiresAt: string
  paidAt?: string
  closeRequestedAt?: string
  closeReason?: PaymentCloseReason
  closedAt?: string
  checkCount: number
  /** Present on a claimed row; every write of the claim must carry it. */
  leaseToken?: string
  lastErrorCode?: string
  createdAt: string
}

export interface StoredPaymentMethod {
  id: string
  provider: PaymentProvider
  name: string
  enabled: boolean
  environment: PaymentEnvironment
  config: Record<string, unknown>
  secret?: SealedSecret
  keyPreview?: string
  status: PaymentMethodStatus
  lastErrorCode?: string
  checkedAt?: string
  position: number
  revision: number
  deleted: boolean
  createdAt: string
  updatedAt: string
}

export interface PaymentEventInput {
  paymentId: string
  provider: PaymentProvider
  kind: PaymentEventKind
  source: PaymentEventSource
  externalEventId?: string
  providerState?: string
  errorCode?: string
  detail?: Record<string, unknown>
}

export interface PaidFacts {
  providerTradeId: string
  paidAmountMinor: number
  paidAt?: string
  payer?: string
}

const iso = (value: Date | null): string | undefined => value ? value.toISOString() : undefined
const secondsFromNow = (seconds: number) => sql`clock_timestamp() + ${Math.max(0, Math.round(seconds))} * interval '1 second'`
const leaseAvailable = () => or(isNull(payments.leaseExpiresAt), sql`${payments.leaseExpiresAt} <= clock_timestamp()`)
const open = () => inArray(payments.status, [...OPEN_STATUSES])

export const paymentFromRow = (row: PaymentRow): StoredPayment => ({
  id: row.id,
  tradeNo: row.tradeNo,
  accountId: row.accountId,
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  methodId: row.methodId,
  provider: row.provider,
  amountMinor: row.amountMinor,
  currency: row.currency,
  description: row.description,
  status: row.status,
  ...(row.checkout ? { checkout: row.checkout } : {}),
  ...(row.providerTradeId ? { providerTradeId: row.providerTradeId } : {}),
  ...(row.payer ? { payer: row.payer } : {}),
  ...(row.paidAmountMinor !== null ? { paidAmountMinor: row.paidAmountMinor } : {}),
  expiresAt: row.expiresAt.toISOString(),
  ...(row.paidAt ? { paidAt: row.paidAt.toISOString() } : {}),
  ...(row.closeRequestedAt ? { closeRequestedAt: row.closeRequestedAt.toISOString() } : {}),
  ...(row.closeReason ? { closeReason: row.closeReason } : {}),
  ...(row.closedAt ? { closedAt: row.closedAt.toISOString() } : {}),
  checkCount: row.checkCount,
  ...(row.leaseToken ? { leaseToken: row.leaseToken } : {}),
  ...(row.lastErrorCode ? { lastErrorCode: row.lastErrorCode } : {}),
  createdAt: row.createdAt.toISOString(),
})

const methodFromRow = (row: MethodRow): StoredPaymentMethod => ({
  id: row.id,
  provider: row.provider,
  name: row.name,
  enabled: row.enabled,
  environment: row.environment,
  config: row.config,
  ...(row.secret ? { secret: row.secret } : {}),
  ...(row.keyPreview ? { keyPreview: row.keyPreview } : {}),
  status: row.status,
  ...(row.lastErrorCode ? { lastErrorCode: row.lastErrorCode } : {}),
  ...(iso(row.checkedAt) ? { checkedAt: iso(row.checkedAt)! } : {}),
  position: row.position,
  revision: row.revision,
  deleted: row.deletedAt !== null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
})

export class PaymentsRepository {
  constructor(private readonly db: MinaDbClient) {}

  transaction<T>(run: (tx: MinaDbTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction(run)
  }

  // Methods

  async listMethods(): Promise<StoredPaymentMethod[]> {
    const rows = await this.db.select().from(paymentMethods).where(isNull(paymentMethods.deletedAt))
      .orderBy(asc(paymentMethods.position), asc(paymentMethods.createdAt))
    return rows.map(methodFromRow)
  }

  /** Every method of a provider, deleted ones too: a notification may concern an old payment. */
  async listMethodsOf(provider: PaymentProvider): Promise<StoredPaymentMethod[]> {
    const rows = await this.db.select().from(paymentMethods).where(eq(paymentMethods.provider, provider))
      .orderBy(asc(paymentMethods.deletedAt), asc(paymentMethods.position))
    return rows.map(methodFromRow)
  }

  /** Deleted methods too: an open payment still needs its keys. */
  async findMethod(id: string): Promise<StoredPaymentMethod | undefined> {
    const [row] = await this.db.select().from(paymentMethods).where(eq(paymentMethods.id, id))
    return row ? methodFromRow(row) : undefined
  }

  async insertMethod(values: typeof paymentMethods.$inferInsert): Promise<StoredPaymentMethod> {
    const [row] = await this.db.insert(paymentMethods).values({
      ...values,
      position: sql`(select coalesce(max(${paymentMethods.position}), -1) + 1 from ${paymentMethods})`,
    }).returning()
    return methodFromRow(row!)
  }

  /** Writes when the revision still matches; undefined when someone saved in between. */
  async updateMethod(id: string, expectedRevision: number, values: Partial<typeof paymentMethods.$inferInsert>): Promise<StoredPaymentMethod | undefined> {
    const [row] = await this.db.update(paymentMethods).set({ ...values, revision: expectedRevision + 1, updatedAt: new Date() })
      .where(and(eq(paymentMethods.id, id), eq(paymentMethods.revision, expectedRevision), isNull(paymentMethods.deletedAt))).returning()
    return row ? methodFromRow(row) : undefined
  }

  /** A connection test's outcome; not an edit, so the revision stays. */
  async recordMethodCheck(id: string, status: PaymentMethodStatus, errorCode: string | null): Promise<StoredPaymentMethod | undefined> {
    const [row] = await this.db.update(paymentMethods).set({ status, lastErrorCode: errorCode, checkedAt: new Date() })
      .where(eq(paymentMethods.id, id)).returning()
    return row ? methodFromRow(row) : undefined
  }

  // Payments

  /** Inside the buyer's transaction, so the subject and its payment commit together. */
  async insertCreating(tx: Executor, values: {
    id: string; tradeNo: string; accountId: string; subjectType: string; subjectId: string; methodId: string
    provider: PaymentProvider; amountMinor: number; currency: PaymentCurrency; description: string; expiresAt: Date
  }): Promise<StoredPayment> {
    const [row] = await tx.insert(payments).values({ ...values, status: 'creating', nextCheckAt: sql`clock_timestamp() + interval '2 minutes'` }).returning()
    return paymentFromRow(row!)
  }

  async find(id: string, executor: Executor = this.db): Promise<StoredPayment | undefined> {
    const [row] = await executor.select().from(payments).where(eq(payments.id, id))
    return row ? paymentFromRow(row) : undefined
  }

  async findByTradeNo(tradeNo: string): Promise<StoredPayment | undefined> {
    const [row] = await this.db.select().from(payments).where(eq(payments.tradeNo, tradeNo))
    return row ? paymentFromRow(row) : undefined
  }

  async findBySubjects(subjectType: string, subjectIds: readonly string[]): Promise<StoredPayment[]> {
    if (!subjectIds.length) return []
    const rows = await this.db.select().from(payments)
      .where(and(eq(payments.subjectType, subjectType), inArray(payments.subjectId, [...subjectIds])))
      .orderBy(desc(payments.createdAt))
    return rows.map(paymentFromRow)
  }

  /** The provider accepted the trade: the payer can pay now. */
  async markPending(id: string, checkout: PaymentCheckout, firstCheckInSeconds: number): Promise<StoredPayment | undefined> {
    const [row] = await this.db.update(payments).set({ status: 'pending', checkout, nextCheckAt: secondsFromNow(firstCheckInSeconds), updatedAt: new Date() })
      .where(and(eq(payments.id, id), eq(payments.status, 'creating'))).returning()
    return row ? paymentFromRow(row) : undefined
  }

  /**
   * Settles a payment as paid. Allowed from any open state and from `closed` (a late payment is
   * honoured). Runs `fulfil` in the same transaction; only the caller that wins the row runs it.
   */
  async settle(id: string, facts: PaidFacts, event: Omit<PaymentEventInput, 'paymentId' | 'kind'>,
    fulfil: (tx: MinaDbTransaction, payment: StoredPayment) => Promise<void>): Promise<StoredPayment | undefined> {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(payments).set({
        status: 'succeeded',
        providerTradeId: facts.providerTradeId,
        paidAmountMinor: facts.paidAmountMinor,
        payer: facts.payer ?? null,
        paidAt: facts.paidAt ? new Date(facts.paidAt) : sql`clock_timestamp()`,
        checkout: null,
        closeRequestedAt: null,
        // A late payment of a closed code: it is no longer closed.
        closeReason: null,
        closedAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        updatedAt: new Date(),
      }).where(and(eq(payments.id, id), inArray(payments.status, [...OPEN_STATUSES, 'closed']))).returning()
      if (!row) return undefined
      const payment = paymentFromRow(row)
      await this.appendEvent({ ...event, paymentId: id, kind: 'succeeded' }, tx)
      await fulfil(tx, payment)
      return payment
    })
  }

  /** Ends an open payment without money (`closed`) or with money given back (`refunded`). */
  async finish(id: string, status: 'closed' | 'refunded' | 'failed', reason: PaymentCloseReason | undefined,
    event: Omit<PaymentEventInput, 'paymentId'>, release: (tx: MinaDbTransaction, payment: StoredPayment) => Promise<void>): Promise<StoredPayment | undefined> {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(payments).set({
        status,
        closeReason: reason ?? null,
        closedAt: sql`clock_timestamp()`,
        checkout: null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      }).where(and(eq(payments.id, id), open())).returning()
      if (!row) return undefined
      const payment = paymentFromRow(row)
      await this.appendEvent({ ...event, paymentId: id }, tx)
      await release(tx, payment)
      return payment
    })
  }

  /** Asks the scheduler to withdraw the code at the provider soon. */
  async requestClose(where: { id: string } | { subjectType: string; subjectId: string }, reason: PaymentCloseReason, executor: Executor = this.db): Promise<void> {
    const target = 'id' in where ? eq(payments.id, where.id) : and(eq(payments.subjectType, where.subjectType), eq(payments.subjectId, where.subjectId))
    await executor.update(payments).set({ closeRequestedAt: sql`coalesce(${payments.closeRequestedAt}, clock_timestamp())`, closeReason: reason, nextCheckAt: sql`clock_timestamp()`, updatedAt: new Date() })
      .where(and(target, open()))
  }

  /** Claims due open payments for the scheduler; skips rows another replica holds. */
  async claimDue(limit: number, leaseSeconds: number): Promise<StoredPayment[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) return []
    return this.db.transaction(async tx => {
      const due = await tx.select({ id: payments.id }).from(payments)
        .where(and(open(), lte(payments.nextCheckAt, sql`clock_timestamp()`), leaseAvailable()))
        .orderBy(asc(payments.nextCheckAt), asc(payments.id))
        .limit(limit).for('update', { skipLocked: true })
      if (!due.length) return []
      const rows = await tx.update(payments).set({
        leaseToken: sql`gen_random_uuid()::text`,
        leaseExpiresAt: secondsFromNow(leaseSeconds),
        checkCount: sql`${payments.checkCount} + 1`,
      }).where(inArray(payments.id, due.map(row => row.id))).returning()
      return rows.map(paymentFromRow)
    })
  }

  /** Releases a claim with the next check time; false when the lease was lost or the row moved on. */
  async reschedule(payment: StoredPayment, inSeconds: number, errorCode?: string | null): Promise<boolean> {
    if (!payment.leaseToken) return false
    const rows = await this.db.update(payments).set({
      nextCheckAt: secondsFromNow(inSeconds),
      leaseToken: null,
      leaseExpiresAt: null,
      ...(errorCode !== undefined ? { lastErrorCode: errorCode } : {}),
      updatedAt: new Date(),
    }).where(and(eq(payments.id, payment.id), eq(payments.leaseToken, payment.leaseToken), open())).returning({ id: payments.id })
    return rows.length > 0
  }

  /**
   * Takes the on-demand sync slot: one provider query per payment per `intervalSeconds`, whichever
   * tab or replica asks. Undefined when someone else holds the slot or the payment is not open.
   */
  async takeSyncSlot(id: string, intervalSeconds: number): Promise<StoredPayment | undefined> {
    const [row] = await this.db.update(payments).set({ syncedAt: sql`clock_timestamp()` })
      .where(and(eq(payments.id, id), open(),
        or(isNull(payments.syncedAt), sql`${payments.syncedAt} <= clock_timestamp() - ${intervalSeconds} * interval '1 second'`)))
      .returning()
    return row ? paymentFromRow(row) : undefined
  }

  async recordError(id: string, errorCode: string): Promise<void> {
    await this.db.update(payments).set({ lastErrorCode: errorCode }).where(eq(payments.id, id))
  }

  // Journal

  async appendEvent(input: PaymentEventInput, executor: Executor = this.db): Promise<boolean> {
    const rows = await executor.insert(paymentEvents).values({
      id: `pev_${crypto.randomUUID()}`,
      paymentId: input.paymentId,
      provider: input.provider,
      kind: input.kind,
      source: input.source,
      externalEventId: input.externalEventId ?? null,
      providerState: input.providerState ?? null,
      errorCode: input.errorCode ?? null,
      detail: input.detail ?? null,
    }).onConflictDoNothing().returning({ id: paymentEvents.id })
    return rows.length > 0
  }

  async listEvents(paymentId: string, limit = 100) {
    return this.db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, paymentId))
      .orderBy(asc(paymentEvents.createdAt)).limit(limit)
  }
}

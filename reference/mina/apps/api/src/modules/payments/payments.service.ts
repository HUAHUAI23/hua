/**
 * The payment kernel (docs/design/payments). Three paths learn a payment's outcome — the
 * provider's notification, the payer's own polling, and the scheduler — and all of them end in
 * `#apply`, whose writes are conditional, so whichever arrives first settles the payment and the
 * others read the result. Fulfilment runs inside the settling transaction through the subject's
 * handler.
 */
import type { AdminPaymentDetail, PaymentCloseReason, PaymentCurrency, PaymentProvider } from '@mina/contracts/modules/payments'
import { PAYMENT_QR_MINUTES } from '@mina/contracts/modules/payments'

import type { MinaDbTransaction } from '../../db/client'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import { gatewayErrorCode, PaymentGatewayError, type GatewayNotification, type TradeState } from './payment-gateway'
import type { OpenedMethod, PaymentMethodsService } from './payment-methods.service'
import type { PaymentSubjectRegistry } from './payment-subjects'
import type { PaymentEventInput, PaymentsRepository, StoredPayment, StoredPaymentMethod } from './payments.repository'

const BATCH_SIZE = 20
const LEASE_SECONDS = 60
/** The first scheduler look after a code is shown; notifications and the payer's sync usually win. */
const FIRST_CHECK_SECONDS = 10
/** How often a payer's polling may reach the provider, across tabs and replicas. */
const SYNC_INTERVAL_SECONDS = 3
/** A payer may be confirming at the last second: wait this long past expiry before withdrawing. */
const EXPIRY_GRACE_MS = 30_000
/** A row still `creating` after this long lost its request (a crash or a timeout). */
const STALE_CREATING_MS = 120_000

type ApplySource = PaymentEventInput['source']

/** Every 10 s for two minutes, every 30 s until ten, then every minute. */
export const nextCheckSeconds = (ageMs: number): number => ageMs < 120_000 ? 10 : ageMs < 600_000 ? 30 : 60
const backoffSeconds = (attempt: number): number => Math.min(300, 15 * 2 ** Math.min(Math.max(attempt - 1, 0), 5))

/** `P` + UTC `yyyyMMddHHmmss` + 12 random digits: sortable, unique, safe for every provider. */
export const newTradeNo = (now: number): string => {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => String(byte % 10)).join('')
  return `P${stamp}${digits}`
}

const createFailed = (code: string) => new HttpError(502, 'PAYMENT_CREATE_FAILED', {
  fallbackMessage: 'The payment provider did not accept the payment. Try again shortly.',
  messageKey: 'api_error_payment_create_failed',
  params: { reason: code },
})

export interface InsertPaymentInput {
  accountId: string
  subjectType: string
  subjectId: string
  method: StoredPaymentMethod
  amountMinor: number
  currency: PaymentCurrency
  /** What the payer's app shows as the purchase. */
  description: string
}

export class PaymentsService {
  constructor(
    private readonly repository: PaymentsRepository,
    private readonly methods: PaymentMethodsService,
    private readonly subjects: PaymentSubjectRegistry,
    private readonly options: { logger?: Pick<AppLogger, 'warn' | 'error'>; now?: () => number } = {},
  ) {}

  /** Step one, inside the buyer's transaction: the payment row, without calling the provider yet. */
  async insert(tx: MinaDbTransaction, input: InsertPaymentInput): Promise<StoredPayment> {
    const minutes = Number((input.method.config as { qrExpiresMinutes?: unknown }).qrExpiresMinutes) || PAYMENT_QR_MINUTES.default
    return this.repository.insertCreating(tx, {
      id: `pay_${crypto.randomUUID()}`,
      tradeNo: newTradeNo(this.#now()),
      accountId: input.accountId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      methodId: input.method.id,
      provider: input.method.provider,
      amountMinor: input.amountMinor,
      currency: input.currency,
      description: input.description,
      expiresAt: new Date(this.#now() + minutes * 60_000),
    })
  }

  /**
   * Step two, after the buyer's transaction committed: ask the provider for the code. A refusal
   * ends the payment as `failed` and closes the subject with it.
   */
  async start(payment: StoredPayment): Promise<StoredPayment> {
    try {
      const opened = await this.#open(payment)
      const { checkout } = await opened.session.create({
        tradeNo: payment.tradeNo,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        description: payment.description,
        expiresAt: new Date(payment.expiresAt),
      })
      const pending = await this.repository.markPending(payment.id, checkout, FIRST_CHECK_SECONDS)
      // Lost only to a concurrent close (the order was superseded meanwhile); the scheduler withdraws it.
      if (!pending) return (await this.repository.find(payment.id)) ?? payment
      await this.repository.appendEvent({ paymentId: payment.id, provider: payment.provider, kind: 'created', source: 'request' })
      return pending
    } catch (error) {
      const code = gatewayErrorCode(error)
      this.#logger.warn({ error, paymentId: payment.id, code }, 'Payment creation failed.')
      // A provider that may have created the trade (timeout) leaves it to the scheduler to withdraw.
      if (error instanceof PaymentGatewayError && !error.retryable) {
        await this.repository.finish(payment.id, 'failed', undefined,
          { provider: payment.provider, kind: 'create_failed', source: 'request', errorCode: code, ...(error.detail ? { detail: { message: error.detail.slice(0, 500) } } : {}) },
          (tx, failed) => this.subjects.get(failed.subjectType).closed(tx, failed, 'failed'))
      } else {
        await this.repository.requestClose({ id: payment.id }, 'cancelled')
        await this.repository.recordError(payment.id, code)
      }
      throw createFailed(code)
    }
  }

  /** Asks the scheduler to withdraw the subject's open code at the provider. */
  async requestClose(tx: MinaDbTransaction, subject: { subjectType: string; subjectId: string }, reason: PaymentCloseReason): Promise<void> {
    await this.repository.requestClose(subject, reason, tx)
  }

  find(paymentId: string): Promise<StoredPayment | undefined> { return this.repository.find(paymentId) }

  findBySubjects(subjectType: string, subjectIds: readonly string[]): Promise<StoredPayment[]> {
    return this.repository.findBySubjects(subjectType, subjectIds)
  }

  /**
   * The payer's "has it arrived?": at most one provider query per payment every few seconds,
   * whoever asks. Never throws; the caller reads the stored state afterwards.
   */
  async sync(paymentId: string, source: Extract<ApplySource, 'sync' | 'admin'> = 'sync'): Promise<void> {
    const payment = await this.repository.takeSyncSlot(paymentId, source === 'admin' ? 0 : SYNC_INTERVAL_SECONDS)
    if (!payment || payment.status === 'creating') return
    try {
      const trade = await (await this.#open(payment)).session.query(payment.tradeNo)
      await this.#apply(payment, trade, source)
    } catch (error) {
      this.#logger.warn({ error, paymentId, code: gatewayErrorCode(error) }, 'Payment sync failed.')
      await this.repository.recordError(paymentId, gatewayErrorCode(error)).catch(() => undefined)
    }
  }

  /**
   * A provider's notification. Answers what the provider expects: an acknowledgement stops its
   * retries, so it is given only once the outcome is stored (or the trade is not ours).
   */
  async notify(provider: PaymentProvider, body: string, headers: Record<string, string> = {}): Promise<{ status: 200 | 400 | 404 | 500; body: string; contentType?: string }> {
    const contentType = provider === 'wechat_pay' ? { contentType: 'application/json' } : {}
    const failureBody = provider === 'wechat_pay' ? JSON.stringify({ code: 'FAIL', message: 'Invalid payment notification' }) : 'fail'
    let opened: OpenedMethod | undefined
    let notification: GatewayNotification | undefined
    let payment: StoredPayment | undefined
    let verified = false
    for (const candidate of await this.methods.openAll(provider)) {
      let parsed: GatewayNotification
      try {
        parsed = candidate.session.parseNotification(body, headers)
      } catch (error) {
        this.#logger.warn({ methodId: candidate.method.id, code: gatewayErrorCode(error) }, 'Payment notification did not verify with this method.')
        continue
      }
      verified = true
      // More than one method may share a merchant/platform key, including deleted methods.
      // Route by the payment's pinned method after authentication instead of stopping on the first key match.
      const found = await this.repository.findByTradeNo(parsed.tradeNo)
      if (!found || found.methodId !== candidate.method.id || found.provider !== provider) continue
      opened = candidate
      notification = parsed
      payment = found
      break
    }
    if (!opened || !notification || !payment) {
      if (verified) return { status: 200, body: provider === 'wechat_pay' ? '' : 'success', ...contentType }
      return { status: 400, body: failureBody, ...contentType }
    }
    try {
      await this.repository.appendEvent({
        paymentId: payment.id, provider: payment.provider, kind: 'notified', source: 'notify',
        ...(notification.eventId ? { externalEventId: notification.eventId } : {}),
        ...(notification.trade.providerState ? { providerState: notification.trade.providerState } : {}),
      })
      await this.#apply(payment, notification.trade, 'notify')
      return { status: 200, body: opened.session.acknowledge(true), ...contentType }
    } catch (error) {
      this.#logger.error({ error, paymentId: payment.id }, 'Payment notification could not be applied; the provider will retry.')
      return { status: 500, body: opened.session.acknowledge(false), ...contentType }
    }
  }

  /** One scheduler pass: claims due open payments and moves each one along. */
  async advance(): Promise<void> {
    const due = await this.repository.claimDue(BATCH_SIZE, LEASE_SECONDS)
    const results = await Promise.allSettled(due.map(payment => this.#check(payment)))
    for (const result of results) {
      if (result.status === 'rejected') this.#logger.error({ error: result.reason }, 'Payment check failed; the lease will expire.')
    }
  }

  async adminDetail(paymentId: string): Promise<AdminPaymentDetail> {
    const payment = await this.repository.find(paymentId)
    if (!payment) {
      throw new HttpError(404, 'PAYMENT_NOT_FOUND', { fallbackMessage: 'Payment not found.', messageKey: 'api_error_payment_not_found' })
    }
    const [method, events] = await Promise.all([this.methods.find(payment.methodId), this.repository.listEvents(paymentId)])
    return {
      id: payment.id,
      tradeNo: payment.tradeNo,
      provider: payment.provider,
      methodId: payment.methodId,
      methodName: method?.name ?? payment.provider,
      status: payment.status,
      ...(payment.closeReason ? { closeReason: payment.closeReason } : {}),
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      ...(payment.providerTradeId ? { providerTradeId: payment.providerTradeId } : {}),
      ...(payment.payer ? { payer: payment.payer } : {}),
      expiresAt: payment.expiresAt,
      ...(payment.paidAt ? { paidAt: payment.paidAt } : {}),
      ...(payment.closedAt ? { closedAt: payment.closedAt } : {}),
      ...(payment.lastErrorCode ? { lastErrorCode: payment.lastErrorCode } : {}),
      createdAt: payment.createdAt,
      events: events.map(event => ({
        id: event.id,
        kind: event.kind,
        source: event.source,
        ...(event.providerState ? { providerState: event.providerState } : {}),
        ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        createdAt: event.createdAt.toISOString(),
      })),
    }
  }

  async #check(payment: StoredPayment): Promise<void> {
    let opened: OpenedMethod
    try {
      opened = await this.#open(payment)
    } catch (error) {
      await this.repository.reschedule(payment, 300, 'PAYMENT_METHOD_UNAVAILABLE')
      this.#logger.error({ error, paymentId: payment.id }, 'An open payment has no usable method.')
      return
    }
    const now = this.#now()
    // A request that never saved its code: nobody saw it, so it is withdrawn rather than watched.
    const lost = payment.status === 'creating' && now - Date.parse(payment.createdAt) >= STALE_CREATING_MS
    if (payment.status === 'creating' && !lost) {
      await this.repository.reschedule(payment, FIRST_CHECK_SECONDS)
      return
    }
    try {
      const trade = await opened.session.query(payment.tradeNo)
      if (trade.state !== 'waiting') {
        await this.repository.appendEvent({ paymentId: payment.id, provider: payment.provider, kind: 'queried', source: 'scheduler', providerState: trade.providerState })
        await this.#apply(payment, trade, 'scheduler')
        return
      }
      const expired = now >= Date.parse(payment.expiresAt) + EXPIRY_GRACE_MS
      if (!payment.closeRequestedAt && !expired && !lost) {
        await this.repository.reschedule(payment, nextCheckSeconds(now - Date.parse(payment.createdAt)), null)
        return
      }
      const reason: PaymentCloseReason = payment.closeReason ?? (expired || lost ? 'expired' : 'cancelled')
      const outcome = await opened.session.withdraw(payment.tradeNo)
      if (outcome === 'recheck') {
        await this.repository.reschedule(payment, 5, null)
        return
      }
      await this.#finish(payment, outcome === 'refunded' ? 'refunded' : 'closed', reason, 'scheduler', outcome === 'refunded' ? 'refunded' : 'withdrawn')
    } catch (error) {
      const code = gatewayErrorCode(error)
      this.#logger.warn({ error, paymentId: payment.id, code }, 'Payment check failed.')
      await this.repository.reschedule(payment, error instanceof PaymentGatewayError && !error.retryable ? 300 : backoffSeconds(payment.checkCount), code)
    }
  }

  /** Stores what the provider said. Conditional writes make repeats and races harmless. */
  async #apply(payment: StoredPayment, trade: TradeState, source: ApplySource): Promise<void> {
    if (trade.state === 'paid') {
      if (trade.paidAmountMinor !== payment.amountMinor) {
        // Never settle an amount we did not ask for; an administrator has to look.
        await this.repository.appendEvent({ paymentId: payment.id, provider: payment.provider, kind: 'amount_mismatch', source,
          providerState: trade.providerState, detail: { expected: payment.amountMinor, paid: trade.paidAmountMinor } })
        await this.repository.recordError(payment.id, 'PAYMENT_AMOUNT_MISMATCH')
        this.#logger.error({ paymentId: payment.id, expected: payment.amountMinor, paid: trade.paidAmountMinor }, 'Paid amount differs from the payment.')
        return
      }
      await this.repository.settle(payment.id, {
        providerTradeId: trade.providerTradeId,
        paidAmountMinor: trade.paidAmountMinor,
        ...(trade.paidAt ? { paidAt: trade.paidAt } : {}),
        ...(trade.payer ? { payer: trade.payer } : {}),
      }, { provider: payment.provider, source, providerState: trade.providerState },
      (tx, settled) => this.subjects.get(settled.subjectType).paid(tx, settled))
      return
    }
    if (trade.state === 'closed') await this.#finish(payment, 'closed', payment.closeReason ?? 'provider', source, 'closed', trade.providerState)
  }

  async #finish(payment: StoredPayment, status: 'closed' | 'refunded', reason: PaymentCloseReason, source: ApplySource,
    kind: PaymentEventInput['kind'], providerState?: string): Promise<void> {
    await this.repository.finish(payment.id, status, reason, { provider: payment.provider, kind, source, ...(providerState ? { providerState } : {}) },
      (tx, finished) => this.subjects.get(finished.subjectType).closed(tx, finished, status === 'refunded' ? 'refunded' : reason))
  }

  async #open(payment: StoredPayment): Promise<OpenedMethod> {
    const method = await this.methods.find(payment.methodId)
    if (!method) throw new Error(`Payment method ${payment.methodId} is missing.`)
    return this.methods.open(method)
  }

  #now(): number { return (this.options.now ?? Date.now)() }
  get #logger(): Pick<AppLogger, 'warn' | 'error'> { return this.options.logger ?? appLogger }
}

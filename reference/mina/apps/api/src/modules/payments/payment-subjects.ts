/**
 * What a payment is for. The payment kernel never reads a buyer's tables; it hands a settled or
 * closed payment to the handler registered for its `subjectType`, inside the same transaction,
 * so the money and what it buys commit or roll back together.
 */
import type { PaymentCloseReason } from '@mina/contracts/modules/payments'

import type { MinaDbTransaction } from '../../db/client'
import type { StoredPayment } from './payments.repository'

export interface PaymentSubjectHandler {
  /** The payment is paid. Throwing rolls the settlement back; it is retried by the next check. */
  paid(tx: MinaDbTransaction, payment: StoredPayment): Promise<void>
  /** The payment ended without money (or with money given back). The subject may already be closed. */
  closed(tx: MinaDbTransaction, payment: StoredPayment, reason: PaymentCloseReason | 'refunded' | 'failed'): Promise<void>
}

export class PaymentSubjectRegistry {
  readonly #handlers = new Map<string, PaymentSubjectHandler>()

  register(subjectType: string, handler: PaymentSubjectHandler): void {
    if (this.#handlers.has(subjectType)) throw new Error(`Payment subject ${subjectType} is already registered.`)
    this.#handlers.set(subjectType, handler)
  }

  get(subjectType: string): PaymentSubjectHandler {
    const handler = this.#handlers.get(subjectType)
    if (!handler) throw new Error(`No payment subject handler for ${subjectType}.`)
    return handler
  }
}

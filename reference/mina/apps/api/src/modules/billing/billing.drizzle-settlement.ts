import type { BillingTransaction } from '@mina/contracts/modules/billing'
import type { BillingBalanceMutationInput, SettleBillingHoldInput, SettleBillingHoldResult } from './billing.repository'
import { BillingHoldNotActiveError as HoldNotActiveError } from './billing.repository'
import type { MinaDbTransaction } from '../../db/client'
import { accounts, billingHolds, billingTransactions } from '../../db/schema'
import { and, eq } from 'drizzle-orm'
import { billingTransactionFromRow, billingHoldFromRow } from './billing.drizzle-types'

export const settleBillingHoldInTransaction = async (
  tx: MinaDbTransaction,
  input: SettleBillingHoldInput,
  options: {
    validateHold?: (hold: typeof billingHolds.$inferSelect) => void
  } = {},
): Promise<SettleBillingHoldResult> => {
  const [lockedHold] = await tx
    .select()
    .from(billingHolds)
    .where(eq(billingHolds.id, input.holdId))
    .for('update')
    .limit(1)
  if (!lockedHold) {
    throw new Error('Billing hold was not found.')
  }
  options.validateHold?.(lockedHold)

  const [lockedAccount] = await tx
    .select({ id: accounts.id, creditBalance: accounts.creditBalance })
    .from(accounts)
    .where(eq(accounts.id, lockedHold.accountId))
    .for('update')
    .limit(1)
  if (!lockedAccount) {
    throw new Error('Billing account was not found.')
  }

  if (lockedHold.status !== 'held') {
    const [captured] = input.captureTransaction
      ? await tx
        .select()
        .from(billingTransactions)
        .where(and(
          eq(billingTransactions.accountId, lockedHold.accountId),
          eq(billingTransactions.idempotencyKey, input.captureTransaction.idempotencyKey),
        ))
        .limit(1)
      : []
    const [refund] = input.refundTransaction
      ? await tx
        .select()
        .from(billingTransactions)
        .where(and(
          eq(billingTransactions.accountId, lockedHold.accountId),
          eq(billingTransactions.idempotencyKey, input.refundTransaction.idempotencyKey),
        ))
        .limit(1)
      : []
    const existingCaptured = captured ? billingTransactionFromRow(captured) : undefined
    const existingRefund = refund ? billingTransactionFromRow(refund) : undefined
    if (
      lockedHold.status === input.status &&
      (!input.captureTransaction || existingCaptured) &&
      (!input.refundTransaction || existingRefund)
    ) {
      return {
        ...(existingCaptured ? { captured: existingCaptured } : {}),
        hold: billingHoldFromRow(lockedHold),
        ...(existingRefund ? { refund: existingRefund } : {}),
      }
    }
    throw new HoldNotActiveError(lockedHold.status)
  }

  let balance = Number(lockedAccount.creditBalance)
  const insertTransaction = async (transaction: BillingBalanceMutationInput): Promise<BillingTransaction> => {
    const [existing] = await tx
      .select()
      .from(billingTransactions)
      .where(and(
        eq(billingTransactions.accountId, transaction.accountId),
        eq(billingTransactions.idempotencyKey, transaction.idempotencyKey),
      ))
      .limit(1)
    if (existing) {
      return billingTransactionFromRow(existing)
    }

    balance += transaction.amount
    if (balance < 0) {
      throw new Error('Insufficient account credits.')
    }
    await tx
      .update(accounts)
      .set({
        creditBalance: String(balance),
        updatedAt: new Date(input.timestamp),
      })
      .where(eq(accounts.id, lockedHold.accountId))

    const [inserted] = await tx
      .insert(billingTransactions)
      .values({
        accountId: transaction.accountId,
        amount: String(transaction.amount),
        balanceAfter: String(balance),
        billingMetric: transaction.billingMetric ?? null,
        currency: transaction.currency,
        description: transaction.description,
        externalProvider: transaction.externalProvider ?? null,
        externalReference: transaction.externalReference ?? null,
        holdId: transaction.holdId ?? null,
        id: transaction.id,
        idempotencyKey: transaction.idempotencyKey,
        metadata: transaction.metadata ?? null,
        model: transaction.model ?? null,
        provider: transaction.provider ?? null,
        sourceId: transaction.sourceId ?? null,
        sourceType: transaction.sourceType,
        status: 'succeeded',
        taskKind: transaction.taskKind ?? null,
        type: transaction.type,
        createdAt: new Date(transaction.timestamp),
      })
      .onConflictDoNothing({ target: [billingTransactions.accountId, billingTransactions.idempotencyKey] })
      .returning()

    if (!inserted) {
      throw new Error('Billing settlement transaction was not created.')
    }
    return billingTransactionFromRow(inserted)
  }

  // AI usage returns the held funds before its exact debit, under this same lock.
  const refundFirst = lockedHold.sourceType === 'ai_call' && input.captureTransaction?.type === 'ai_usage'
  let refund = refundFirst && input.refundTransaction ? await insertTransaction(input.refundTransaction) : undefined
  const captured = input.captureTransaction
    ? await insertTransaction(input.captureTransaction)
    : undefined
  if (!refundFirst && input.refundTransaction) refund = await insertTransaction(input.refundTransaction)

  const [updatedHold] = await tx
    .update(billingHolds)
    .set({
      capturedAmount: String(input.captureAmount),
      capturedAt: input.status === 'captured' ? new Date(input.timestamp) : null,
      refundedAmount: String(input.refundedAmount),
      releasedAt: input.refundedAmount > 0 || input.status === 'released' ? new Date(input.timestamp) : null,
      status: input.status,
      updatedAt: new Date(input.timestamp),
    })
    .where(eq(billingHolds.id, input.holdId))
    .returning()

  if (!updatedHold) {
    throw new Error('Billing hold was not settled.')
  }
  return {
    ...(captured ? { captured } : {}),
    hold: billingHoldFromRow(updatedHold),
    ...(refund ? { refund } : {}),
  }
}

import {
  BillingHoldSchema,
  BillingTransactionSchema,
  type BillingHold,
  type BillingTransaction,
} from '@mina/contracts/modules/billing'

import { billingHolds, billingTransactions } from '../../db/schema'

type BillingHoldRow = typeof billingHolds.$inferSelect
type BillingTransactionRow = typeof billingTransactions.$inferSelect

const toIso = (value: Date): string => value.toISOString()

export const billingHoldFromRow = (row: BillingHoldRow): BillingHold =>
  BillingHoldSchema.parse({
    id: row.id,
    accountId: row.accountId,
    operationKey: row.operationKey,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    status: row.status,
    originalAmount: Number(row.originalAmount),
    capturedAmount: Number(row.capturedAmount),
    refundedAmount: Number(row.refundedAmount),
    currency: row.currency,
    reason: row.reason,
    description: row.description,
    ...(row.metadata ? { metadata: row.metadata } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    ...(row.capturedAt ? { capturedAt: toIso(row.capturedAt) } : {}),
    ...(row.releasedAt ? { releasedAt: toIso(row.releasedAt) } : {}),
  })

export const billingTransactionFromRow = (row: BillingTransactionRow): BillingTransaction =>
  BillingTransactionSchema.parse({
    id: row.id,
    accountId: row.accountId,
    idempotencyKey: row.idempotencyKey,
    type: row.type,
    status: row.status,
    amount: Number(row.amount),
    balanceAfter: Number(row.balanceAfter),
    currency: row.currency,
    ...(row.holdId ? { holdId: row.holdId } : {}),
    sourceType: row.sourceType,
    ...(row.sourceId ? { sourceId: row.sourceId } : {}),
    ...(row.taskKind ? { taskKind: row.taskKind } : {}),
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.billingMetric ? { billingMetric: row.billingMetric } : {}),
    ...(row.externalProvider ? { externalProvider: row.externalProvider } : {}),
    ...(row.externalReference ? { externalReference: row.externalReference } : {}),
    description: row.description,
    ...(row.metadata ? { metadata: row.metadata } : {}),
    createdAt: toIso(row.createdAt),
  })

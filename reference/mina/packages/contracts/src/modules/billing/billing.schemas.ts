import { z } from 'zod'

import {
  IsoDateTimeSchema,
  TaskSchema,
} from '../tasks/task.schemas'

export const BillingCurrencySchema = z.string().min(1).default('credit')

/**
 * What the ledger can actually hold. Every credit column is `numeric(16, 6)`:
 * ten digits before the point and six after. A value past this does not
 * "mostly work" — PostgreSQL rejects the write, so the bound belongs in the
 * contract where the caller is told which field is wrong, rather than surfacing
 * as a failed transaction after the fact.
 */
export const CREDIT_DECIMAL_PLACES = 6
export const CREDIT_AMOUNT_MAX = 9_999_999_999.999999

/**
 * How many decimals the number was actually written with, read off its own
 * shortest representation. Scaling by a power of ten and comparing to a rounded
 * copy cannot do this: past a few million the floating-point error is larger
 * than the difference being tested, so it rejects legitimate values.
 */
export const creditDecimalPlaces = (value: number): number => {
  const text = Math.abs(value).toString()
  const exponent = text.includes('e-') ? Number(text.slice(text.indexOf('e-') + 2)) : 0
  const mantissa = exponent > 0 ? text.slice(0, text.indexOf('e-')) : text
  const dot = mantissa.indexOf('.')
  return (dot === -1 ? 0 : mantissa.length - dot - 1) + exponent
}

/** A signed credit amount the ledger can store, at the precision it stores. */
export const CreditAmountSchema = z
  .number()
  .refine((value) => Number.isFinite(value), { message: 'Amount must be a finite number.' })
  .refine((value) => Math.abs(value) <= CREDIT_AMOUNT_MAX, {
    message: `Amount must be between -${CREDIT_AMOUNT_MAX} and ${CREDIT_AMOUNT_MAX}.`,
  })
  .refine((value) => creditDecimalPlaces(value) <= CREDIT_DECIMAL_PLACES, {
    message: `Amount supports at most ${CREDIT_DECIMAL_PLACES} decimal places.`,
  })

export const BillingTransactionTypeSchema = z.enum([
  'task_hold',
  'task_capture',
  'task_refund',
  'ai_usage',
  'top_up',
  'admin_adjustment',
  'market_purchase',
  'market_income',
  'market_refund',
  'market_clawback',
  'membership_purchase',
])

export const BillingTransactionStatusSchema = z.enum(['succeeded', 'voided'])
export const BillingHoldStatusSchema = z.enum(['held', 'captured', 'released'])
export const BillingSourceTypeSchema = z.enum(['task', 'ai_call', 'top_up', 'admin_adjustment', 'system', 'market_purchase', 'membership_order', 'voucher'])
export const BillingPaymentProviderSchema = z.enum(['alipay', 'wechat_pay', 'stripe', 'manual', 'system'])
export const BillingTransactionMetadataSchema = z.record(z.string(), z.unknown())
export const BillingTopUpStatusSchema = z.enum(['pending', 'succeeded', 'failed', 'cancelled', 'expired'])

export const BillingTransactionSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  type: BillingTransactionTypeSchema,
  status: BillingTransactionStatusSchema,
  amount: z.number(),
  balanceAfter: z.number(),
  currency: BillingCurrencySchema,
  holdId: z.string().min(1).optional(),
  sourceType: BillingSourceTypeSchema,
  sourceId: z.string().min(1).optional(),
  taskKind: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  billingMetric: z.string().min(1).optional(),
  externalProvider: BillingPaymentProviderSchema.optional(),
  externalReference: z.string().min(1).optional(),
  description: z.string().min(1),
  metadata: BillingTransactionMetadataSchema.optional(),
  createdAt: IsoDateTimeSchema,
})

export const BillingHoldSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  operationKey: z.string().min(1),
  sourceType: BillingSourceTypeSchema,
  sourceId: z.string().min(1),
  status: BillingHoldStatusSchema,
  originalAmount: z.number().nonnegative(),
  capturedAmount: z.number().nonnegative(),
  refundedAmount: z.number().nonnegative(),
  currency: BillingCurrencySchema,
  reason: z.string().min(1),
  description: z.string().min(1),
  metadata: BillingTransactionMetadataSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  capturedAt: IsoDateTimeSchema.optional(),
  releasedAt: IsoDateTimeSchema.optional(),
})

export const BillingTopUpSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  provider: BillingPaymentProviderSchema,
  status: BillingTopUpStatusSchema,
  creditAmount: z.number().positive(),
  paymentAmount: z.number().positive(),
  paymentCurrency: z.string().min(1),
  idempotencyKey: z.string().min(1),
  externalOrderId: z.string().min(1).optional(),
  externalPaymentId: z.string().min(1).optional(),
  metadata: BillingTransactionMetadataSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.optional(),
  failedAt: IsoDateTimeSchema.optional(),
})

export const BillingStorageOverviewSchema = z.object({
  planName: z.string().min(1),
  quotaBytes: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
})

export const BillingOverviewSchema = z.object({
  accountId: z.string().min(1),
  billingStatus: z.enum(['inactive', 'active', 'past_due', 'cancelled']),
  creditBalance: z.number(),
  currency: BillingCurrencySchema,
  planName: z.string().min(1),
  storage: BillingStorageOverviewSchema,
})

export const BillingOverviewResponseSchema = z.object({
  item: BillingOverviewSchema,
})

export const BillingTransactionsQuerySchema = z.object({
  billingMetric: z.string().min(1).optional(),
  createdFrom: IsoDateTimeSchema.optional(),
  createdTo: IsoDateTimeSchema.optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  sourceType: BillingSourceTypeSchema.optional(),
  taskKind: z.string().min(1).optional(),
  type: BillingTransactionTypeSchema.optional(),
})

export const BillingTransactionListResponseSchema = z.object({
  items: z.array(BillingTransactionSchema),
  nextCursor: z.string().min(1).optional(),
})

export const BillingTrendRangeSchema = z.enum(['7d', '30d', '3mo']).default('30d')

export const BillingTrendQuerySchema = z.object({
  range: BillingTrendRangeSchema,
})

export const BillingTrendPointSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  spent: z.number().nonnegative(),
  toppedUp: z.number().nonnegative(),
})

export const BillingTrendSummarySchema = z.object({
  spent: z.number().nonnegative(),
  toppedUp: z.number().nonnegative(),
})

/** What one model cost over the range: credits net of refunds, how many charges, and its tokens. */
export const BillingModelSpendSchema = z.object({
  taskKind: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1),
  spent: z.number().nonnegative(),
  count: z.number().int().nonnegative(),
  inputTokens: z.number().nonnegative().optional(),
  outputTokens: z.number().nonnegative().optional(),
})

export const BillingTrendResponseSchema = z.object({
  items: z.array(BillingTrendPointSchema),
  range: BillingTrendRangeSchema,
  summary: BillingTrendSummarySchema,
  /** Spend by model over the range, the largest first. */
  models: z.array(BillingModelSpendSchema).default([]),
})

export const BillingTransactionParamsSchema = z.object({
  id: z.string().min(1),
})

export const BillingTransactionWorkflowTraceSchema = z.object({
  nodeId: z.string().min(1),
  taskId: z.string().min(1),
  workflowId: z.string().min(1),
  workflowRunId: z.string().min(1),
  workflowVersion: z.number().int().nonnegative(),
})

export const BillingTransactionDetailSchema = z.object({
  task: TaskSchema.optional(),
  transaction: BillingTransactionSchema,
  workflowTrace: BillingTransactionWorkflowTraceSchema.optional(),
})

export const BillingTransactionDetailResponseSchema = z.object({
  item: BillingTransactionDetailSchema,
})

export type BillingCurrency = z.infer<typeof BillingCurrencySchema>
export type BillingHold = z.infer<typeof BillingHoldSchema>
export type BillingHoldStatus = z.infer<typeof BillingHoldStatusSchema>
export type BillingOverview = z.infer<typeof BillingOverviewSchema>
export type BillingOverviewResponse = z.infer<typeof BillingOverviewResponseSchema>
export type BillingPaymentProvider = z.infer<typeof BillingPaymentProviderSchema>
export type BillingSourceType = z.infer<typeof BillingSourceTypeSchema>
export type BillingStorageOverview = z.infer<typeof BillingStorageOverviewSchema>
export type BillingModelSpend = z.infer<typeof BillingModelSpendSchema>
export type BillingTrendPoint = z.infer<typeof BillingTrendPointSchema>
export type BillingTrendQuery = z.infer<typeof BillingTrendQuerySchema>
export type BillingTrendRange = z.infer<typeof BillingTrendRangeSchema>
export type BillingTrendResponse = z.infer<typeof BillingTrendResponseSchema>
export type BillingTrendSummary = z.infer<typeof BillingTrendSummarySchema>
export type BillingTransaction = z.infer<typeof BillingTransactionSchema>
export type BillingTransactionDetail = z.infer<typeof BillingTransactionDetailSchema>
export type BillingTransactionDetailResponse = z.infer<typeof BillingTransactionDetailResponseSchema>
export type BillingTransactionListResponse = z.infer<typeof BillingTransactionListResponseSchema>
export type BillingTransactionMetadata = z.infer<typeof BillingTransactionMetadataSchema>
export type BillingTransactionParams = z.infer<typeof BillingTransactionParamsSchema>
export type BillingTransactionStatus = z.infer<typeof BillingTransactionStatusSchema>
export type BillingTransactionType = z.infer<typeof BillingTransactionTypeSchema>
export type BillingTransactionWorkflowTrace = z.infer<typeof BillingTransactionWorkflowTraceSchema>
export type BillingTransactionsQuery = z.infer<typeof BillingTransactionsQuerySchema>
export type BillingTopUp = z.infer<typeof BillingTopUpSchema>
export type BillingTopUpStatus = z.infer<typeof BillingTopUpStatusSchema>

export * from './credit-top-up.schemas'

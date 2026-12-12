import { z } from 'zod'

import { AdminUserSummarySchema } from './admin-user.schemas'
import { BillingOverviewSchema } from '../billing/billing.schemas'

/**
 * A user's billing page as an administrator reads it. The account overview is
 * the same shape the user sees on their own billing screen — the transaction,
 * trend and detail endpoints reuse the account contracts verbatim — and the
 * user summary rides along so a deep link renders a name without a second
 * request.
 */
export const AdminUserBillingOverviewSchema = z.object({
  overview: BillingOverviewSchema,
  user: AdminUserSummarySchema,
})

export const AdminUserBillingOverviewResponseSchema = z.object({
  item: AdminUserBillingOverviewSchema,
})

export const AdminUserBillingParamsSchema = z.object({
  userId: z.string().min(1),
})

export const AdminUserBillingTransactionParamsSchema = AdminUserBillingParamsSchema.extend({
  transactionId: z.string().min(1),
})

export type AdminUserBillingOverview = z.infer<typeof AdminUserBillingOverviewSchema>
export type AdminUserBillingOverviewResponse = z.infer<typeof AdminUserBillingOverviewResponseSchema>
export type AdminUserBillingParams = z.infer<typeof AdminUserBillingParamsSchema>
export type AdminUserBillingTransactionParams = z.infer<typeof AdminUserBillingTransactionParamsSchema>

import { z } from 'zod'
import { page, pagination } from './account.ts'
import { amount, positive } from './commerce.ts'

const key = z.string().min(1)
const utc = z.iso.datetime()
const delta = z.string().regex(/^(0|-?[1-9][0-9]*)$/).max(20).refine(value =>
  value.startsWith('-') ? value.length < 20 || value <= '-9223372036854775808'
    : value.length < 19 || (value.length === 19 && value <= '9223372036854775807'),
).describe('Signed decimal int64')
const metric = z.enum(['input_tokens', 'cached_tokens', 'output_tokens', 'images', 'milliseconds', 'calls'])
const transactionType = z.enum(['grant', 'settle'])
export const transactionQuery = pagination.extend({
  from: utc.optional(), to: utc.optional(), model: key.optional(), type: transactionType.optional(),
})

export const pricingRule = z.strictObject({
  model: key, provider: key, task_kind: key, tier: key, metric,
  unit: positive, unit_price: amount, starts_at: utc, ends_at: utc.nullable(),
}).refine(rule => !rule.ends_at || Date.parse(rule.starts_at) < Date.parse(rule.ends_at))

const measured = z.object({ metric, quantity: amount })
const transaction = z.object({
  transaction_id: z.uuid(), occurred_at: utc, type: transactionType, ref_id: z.uuid(),
  model: key.optional(), provider: key.optional(), usage: z.array(measured), delta, balance_after: amount,
})
export const billingSchemas = {
  BillingOverview: z.object({ balance: amount, held: amount, available: amount, monthly_usage: amount }),
  BillingTransactions: page(transaction),
  EstimateRequest: z.strictObject({
    model: key, task_kind: key, usage: z.array(measured.strict()).min(1),
  }),
  Estimate: z.object({
    items: z.array(measured.extend({ amount })).min(1), total: amount, price_version: positive, expires_at: utc,
  }),
}
export type Metric = z.infer<typeof metric>
export type PricingRule = z.infer<typeof pricingRule>
export type Transaction = z.infer<typeof transaction>

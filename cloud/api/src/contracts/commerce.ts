import { z } from 'zod'
import { page, pagination } from './account.ts'

const key = z.string().min(1)
const fitsInt64 = (value: string) => value.length < 19 || value <= '9223372036854775807'
export const amount = z.string().regex(/^(0|[1-9][0-9]*)$/).max(19).refine(fitsInt64).describe('Decimal integer up to 9223372036854775807')
export const positive = z.string().regex(/^[1-9][0-9]*$/).max(19).refine(fitsInt64).describe('Decimal integer up to 9223372036854775807')
const utc = z.iso.datetime()
const quotas = z.object({
  monthly_credits: amount,
  concurrency: z.int().nonnegative(),
  space_quota_bytes: amount,
})
const features = z.array(key)
const paymentMethod = z.enum(['alipay', 'wechat'])
const product = z.object({
  product_id: key, version: positive, price_minor: positive, currency: z.literal('CNY'),
  method_ids: z.array(paymentMethod).min(1),
})
const months = z.int().positive()
export const plan = z.discriminatedUnion('kind', [
  product.extend({ kind: z.literal('membership'), period_months: months, tier: key, features, quotas }),
  product.extend({ kind: z.literal('space_addon'), period_months: months, space_quota_bytes: positive }),
  product.extend({ kind: z.literal('credit_top_up'), credits: positive }),
])

export const orderProduct = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('membership'), tier: key, period_months: months }),
  z.object({ kind: z.literal('space_addon'), space_quota_bytes: positive, period_months: months }),
  z.object({ kind: z.literal('credit_top_up'), credits: positive }),
])

export const order = z.object({
  order_id: z.uuid(), product_id: key, product_version: positive, method_id: paymentMethod,
  amount_minor: positive, currency: z.literal('CNY'),
  status: z.enum(['pending', 'cancel_requested', 'paid', 'cancelled', 'closed']),
  payment_status: z.enum(['unpaid', 'paid', 'closed']),
  grant_status: z.enum(['pending', 'granted', 'failed']),
  expires_at: utc,
  product: orderProduct.optional(),
  checkout: z.object({
    kind: z.literal('qr'),
    content: z.string().regex(/\S/).describe('Encode as a QR code in memory. Do not log or persist.'),
    expires_at: utc,
  }).optional(),
})

export const orderQuery = pagination.extend({ status: order.shape.status.optional() })
export const idempotencyKey = z.string().trim().min(1)

export const commerceSchemas = {
  Membership: z.object({
    tier: key, starts_at: utc.nullable(), ends_at: utc.nullable(), next_grant_at: utc.nullable(),
    addons: z.array(z.object({
      product_id: key, starts_at: utc, ends_at: utc, space_quota_bytes: positive,
    })),
  }),
  Plans: page(plan).extend({
    current_tier: key.optional(),
    renewable_product_ids: z.array(key).optional().describe('Membership products on this page matching the current tier'),
  }),
  CreateOrder: z.strictObject({ product_id: key, product_version: positive, method_id: paymentMethod }),
  Order: order,
  Orders: page(order),
  ProcessingOrder: z.object({ order_id: z.uuid() }),
  Entitlements: z.object({ token: z.jwt().describe('Ed25519 signed JWT with EntitlementClaims payload') }),
  EntitlementClaims: z.object({
    sub: z.uuid(), account_id: z.uuid(), plan: key, features, quotas,
    iat: z.int(), exp: z.int(), grace_until: z.int(), kid: key,
  }).describe('UTC epoch seconds. Valid for 24 hours, followed by seven days of local-only grace.'),
}

export type Plan = z.infer<typeof plan>
export type OrderProduct = z.infer<typeof orderProduct>
export type Order = z.infer<typeof order>

/** Extracts the buyer-visible product fields from the snapshot saved at purchase. */
export function summarizeOrderProduct(product: Plan): OrderProduct {
  switch (product.kind) {
    case 'membership':
      return { kind: 'membership', tier: product.tier, period_months: product.period_months }
    case 'space_addon':
      return { kind: 'space_addon', space_quota_bytes: product.space_quota_bytes, period_months: product.period_months }
    case 'credit_top_up':
      return { kind: 'credit_top_up', credits: product.credits }
  }
}

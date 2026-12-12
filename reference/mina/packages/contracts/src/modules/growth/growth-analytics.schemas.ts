import { z } from 'zod'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

const count = z.number().int().nonnegative()
export const GrowthDateSchema = z.iso.date()
export const GrowthAnalyticsQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d', 'custom']).default('30d'),
  from: GrowthDateSchema.optional(),
  to: GrowthDateSchema.optional(),
  environment: z.enum(['production', 'sandbox']).default('production'),
}).refine(q => q.range !== 'custom' || Boolean(q.from && q.to && q.from <= q.to &&
  Date.parse(q.to) - Date.parse(q.from) < 366 * 86_400_000), { message: 'Choose an ordered date range of at most 366 days.', path: ['to'] })
export const GrowthOverviewSchema = z.object({
  asOf: IsoDateTimeSchema,
  from: GrowthDateSchema,
  to: GrowthDateSchema,
  timeZone: z.literal('UTC'),
  currency: z.literal('CNY'),
  environment: z.enum(['production', 'sandbox']),
  summary: z.object({
    amountMinor: count, paidOrderCount: count, newPaidMemberCount: count,
    activeMemberCount: count, trialMemberCount: count, expiringMemberCount: count,
    pendingOrderCount: count,
    /** Paid / closed orders created in the window; pending orders are excluded. Null: no closed orders. */
    paymentSuccessRate: z.number().min(0).max(1).nullable(),
  }),
  trend: z.array(z.object({ date: GrowthDateSchema, amountMinor: count, orderCount: count })),
  tiers: z.array(z.object({ id: z.string(), name: z.string(), memberCount: count, amountMinor: count })),
  methods: z.array(z.object({ id: z.string(), name: z.string(), orderCount: count, amountMinor: count })),
})
export const GrowthOverviewResponseSchema = z.object({ item: GrowthOverviewSchema })
export const GrowthMemberQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(200).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['all', 'active', 'expiring', 'expired', 'permanent']).default('active'),
  tierId: z.string().min(1).optional(),
  source: z.enum(['trial', 'purchase', 'admin', 'voucher']).optional(),
})
export const GrowthMemberSchema = z.object({
  id: z.string(), userId: z.string(), name: z.string(), email: z.string().optional(), phone: z.string().optional(),
  tierId: z.string(), tierName: z.string(), source: z.enum(['trial', 'purchase', 'admin', 'voucher']).optional(),
  startsAt: IsoDateTimeSchema.optional(), expiresAt: IsoDateTimeSchema.optional(),
  status: z.enum(['active', 'expiring', 'expired', 'permanent']),
  lastPaidAt: IsoDateTimeSchema.optional(), lastPaidAmountMinor: count.optional(),
})
export const GrowthMemberListResponseSchema = z.object({
  asOf: IsoDateTimeSchema, items: z.array(GrowthMemberSchema), nextCursor: z.string().optional(),
})
export type GrowthAnalyticsQuery = z.input<typeof GrowthAnalyticsQuerySchema>
export type GrowthAnalyticsFilter = z.output<typeof GrowthAnalyticsQuerySchema>
export type GrowthOverview = z.infer<typeof GrowthOverviewSchema>
export type GrowthOverviewResponse = z.infer<typeof GrowthOverviewResponseSchema>
export type GrowthMemberQuery = z.input<typeof GrowthMemberQuerySchema>
export type GrowthMemberFilter = z.output<typeof GrowthMemberQuerySchema>
export type GrowthMember = z.infer<typeof GrowthMemberSchema>
export type GrowthMemberListResponse = z.infer<typeof GrowthMemberListResponseSchema>

/** Buying platform credits with money: the packs an administrator sells and the orders that pay for them. */
import { z } from 'zod'

import {
  PaymentCheckoutSchema,
  PaymentProviderSchema,
  PaymentStatusSchema,
  PublicPaymentMethodSchema,
} from '../payments/payment.schemas'

const IsoDateTime = z.string().datetime({ offset: true })

export const CREDIT_TOP_UP_LIMITS = { packs: 8, amountMinor: 10_000_000, credits: 10_000_000 } as const

export const CreditTopUpPackSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[a-z0-9][a-z0-9_-]*$/),
  /** What the buyer pays, in fen. */
  amountMinor: z.number().int().min(1).max(CREDIT_TOP_UP_LIMITS.amountMinor),
  credits: z.number().int().min(1).max(CREDIT_TOP_UP_LIMITS.credits),
  bonusCredits: z.number().int().min(0).max(CREDIT_TOP_UP_LIMITS.credits).default(0),
})

export const CreditTopUpConfigSchema = z.object({
  enabled: z.boolean(),
  packs: z.array(CreditTopUpPackSchema).max(CREDIT_TOP_UP_LIMITS.packs),
}).superRefine((config, context) => {
  const seen = new Set<string>()
  config.packs.forEach((pack, index) => {
    if (seen.has(pack.id)) context.addIssue({ code: 'custom', path: ['packs', index, 'id'], message: 'Each pack needs its own id.' })
    seen.add(pack.id)
  })
})

export const CreditTopUpConfigViewSchema = z.object({
  config: CreditTopUpConfigSchema,
  defaults: CreditTopUpConfigSchema,
  source: z.enum(['database', 'default']),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTime.optional(),
})
export const SaveCreditTopUpConfigSchema = z.object({ config: CreditTopUpConfigSchema, expectedRevision: z.number().int().nonnegative() })

/** What a buyer chooses from. */
export const CreditTopUpCatalogSchema = z.object({
  enabled: z.boolean(),
  packs: z.array(CreditTopUpPackSchema),
  methods: z.array(PublicPaymentMethodSchema),
  balance: z.number(),
})

export const CreateCreditTopUpSchema = z.object({ packId: z.string().min(1), methodId: z.string().min(1) })
export const CreditTopUpOrderStatusSchema = z.enum(['pending', 'succeeded', 'failed', 'cancelled', 'expired'])
export const CreditTopUpOrderSchema = z.object({
  id: z.string().min(1),
  orderNo: z.string().min(1),
  packId: z.string().optional(),
  amountMinor: z.number().int().positive(),
  credits: z.number().positive(),
  bonusCredits: z.number().nonnegative(),
  status: CreditTopUpOrderStatusSchema,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime.optional(),
  completedAt: IsoDateTime.optional(),
  payment: z.object({
    id: z.string().min(1),
    tradeNo: z.string().min(1),
    status: PaymentStatusSchema,
    provider: PaymentProviderSchema,
    methodName: z.string().min(1),
    checkout: PaymentCheckoutSchema.optional(),
  }).optional(),
})
export const CreditTopUpOrderParamsSchema = z.object({ orderId: z.string().min(1) })
export const CreditTopUpOrderQuerySchema = z.object({
  sync: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
})

export const CreditTopUpCatalogResponseSchema = z.object({ item: CreditTopUpCatalogSchema })
export const CreditTopUpOrderResponseSchema = z.object({ item: CreditTopUpOrderSchema })
export const CreditTopUpConfigViewResponseSchema = z.object({ item: CreditTopUpConfigViewSchema })

export type CreditTopUpPack = z.infer<typeof CreditTopUpPackSchema>
export type CreditTopUpConfig = z.infer<typeof CreditTopUpConfigSchema>
export type CreditTopUpConfigView = z.infer<typeof CreditTopUpConfigViewSchema>
export type SaveCreditTopUpConfig = z.input<typeof SaveCreditTopUpConfigSchema>
export type CreditTopUpCatalog = z.infer<typeof CreditTopUpCatalogSchema>
export type CreateCreditTopUp = z.infer<typeof CreateCreditTopUpSchema>
export type CreditTopUpOrderStatus = z.infer<typeof CreditTopUpOrderStatusSchema>
export type CreditTopUpOrder = z.infer<typeof CreditTopUpOrderSchema>

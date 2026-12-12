import { z } from 'zod'

import { CREDIT_AMOUNT_MAX, CreditAmountSchema } from '../billing/billing.schemas'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

export const VOUCHER_BATCH_MAX_CODES = 500
export const VOUCHER_CODE_MAX_LENGTH = 80

export const VoucherRewardTypeSchema = z.enum(['membership', 'credits'])
export const VoucherCodeStatusSchema = z.enum(['available', 'redeemed', 'revoked'])

export const CreateVoucherBatchSchema = z.object({
  idempotencyKey: z.string().uuid(),
  rewardType: VoucherRewardTypeSchema,
  tierId: z.string().min(1).max(100).optional(),
  membershipDays: z.number().int().min(1).max(3650).optional(),
  creditAmount: CreditAmountSchema.optional(),
  quantity: z.number().int().min(1).max(VOUCHER_BATCH_MAX_CODES),
  /** Days from creation; null means no expiry. Defaults to 90 days. */
  expiresInDays: z.number().int().min(1).max(3650).nullable().default(90),
  note: z.string().trim().max(200).optional(),
}).superRefine((value, ctx) => {
  if (value.rewardType === 'membership') {
    if (!value.tierId) ctx.addIssue({ code: 'custom', path: ['tierId'], message: 'Choose a membership tier.' })
    if (!value.membershipDays) ctx.addIssue({ code: 'custom', path: ['membershipDays'], message: 'Choose membership days.' })
    if (value.creditAmount !== undefined) ctx.addIssue({ code: 'custom', path: ['creditAmount'], message: 'Credit amount is only valid for a credit voucher.' })
  } else {
    if (value.tierId !== undefined || value.membershipDays !== undefined) ctx.addIssue({ code: 'custom', path: ['rewardType'], message: 'Membership reward fields are not valid for a credit voucher.' })
    if (!value.creditAmount || value.creditAmount <= 0 || value.creditAmount > CREDIT_AMOUNT_MAX) ctx.addIssue({ code: 'custom', path: ['creditAmount'], message: 'Enter a positive credit amount.' })
  }
})

export const VoucherBatchParamsSchema = z.object({ batchId: z.string().min(1).max(100) })
export const RedeemVoucherSchema = z.object({ code: z.string().trim().min(8).max(VOUCHER_CODE_MAX_LENGTH) })

export const VoucherBatchListQuerySchema = z.object({
  cursor: z.string().min(1).max(300).optional(),
  q: z.string().trim().max(100).optional(),
  rewardType: VoucherRewardTypeSchema.optional(),
  status: z.enum(['active', 'expired', 'revoked', 'redeemed']).optional(),
})

export const VoucherBatchSummarySchema = z.object({
  id: z.string().min(1),
  rewardType: VoucherRewardTypeSchema,
  tierId: z.string().nullable(),
  tierName: z.string().nullable(),
  membershipDays: z.number().int().positive().nullable(),
  creditAmount: z.number().positive().nullable(),
  quantity: z.number().int().positive(),
  availableCount: z.number().int().nonnegative(),
  redeemedCount: z.number().int().nonnegative(),
  revokedCount: z.number().int().nonnegative(),
  status: z.enum(['active', 'expired', 'revoked', 'redeemed']),
  expiresAt: IsoDateTimeSchema.nullable(),
  note: z.string().nullable(),
  createdAt: IsoDateTimeSchema,
  codesRecoverableUntil: IsoDateTimeSchema.nullable(),
})
export const VoucherBatchListSchema = z.object({ items: z.array(VoucherBatchSummarySchema).max(20), nextCursor: z.string().optional() })
export const VoucherBatchCreatedSchema = VoucherBatchSummarySchema.extend({ codes: z.array(z.string()).min(1).max(VOUCHER_BATCH_MAX_CODES) })
export const VoucherBatchResponseSchema = z.object({ item: VoucherBatchCreatedSchema })
export const VoucherBatchDetailsResponseSchema = z.object({
  item: VoucherBatchSummarySchema.extend({ codes: z.array(z.object({ maskedCode: z.string(), status: VoucherCodeStatusSchema, redeemedAt: IsoDateTimeSchema.nullable() })).max(VOUCHER_BATCH_MAX_CODES) }),
})
export const VoucherRedemptionQuerySchema = z.object({
  cursor: z.string().min(1).max(300).optional(),
  q: z.string().trim().max(100).optional(),
  rewardType: VoucherRewardTypeSchema.optional(),
})
export const VoucherRedemptionSchema = z.object({
  id: z.string().min(1),
  rewardType: VoucherRewardTypeSchema,
  tierName: z.string().nullable(),
  membershipDays: z.number().int().positive().nullable(),
  creditAmount: z.number().positive().nullable(),
  userId: z.string().min(1),
  displayName: z.string().nullable(),
  username: z.string().nullable(),
  email: z.string().nullable(),
  accountId: z.string().min(1),
  batchId: z.string().min(1),
  maskedCode: z.string(),
  redeemedAt: IsoDateTimeSchema,
  membershipExpiresAt: IsoDateTimeSchema.nullable(),
})
export const VoucherRedemptionListSchema = z.object({ items: z.array(VoucherRedemptionSchema).max(20), nextCursor: z.string().optional() })
export const VoucherRedemptionResponseSchema = z.object({
  item: z.object({
    rewardType: VoucherRewardTypeSchema,
    tierName: z.string().nullable(),
    membershipDays: z.number().int().positive().nullable(),
    creditAmount: z.number().positive().nullable(),
    membershipExpiresAt: IsoDateTimeSchema.nullable(),
    creditBalance: z.number().nullable(),
    redeemedAt: IsoDateTimeSchema,
  }),
})
export const AccountVoucherRedemptionListSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1), rewardType: VoucherRewardTypeSchema, tierName: z.string().nullable(),
    membershipDays: z.number().int().positive().nullable(), creditAmount: z.number().positive().nullable(),
    maskedCode: z.string(), redeemedAt: IsoDateTimeSchema, membershipExpiresAt: IsoDateTimeSchema.nullable(),
  })).max(20),
  nextCursor: z.string().optional(),
})
export const VoucherBatchRevokeResponseSchema = z.object({ success: z.literal(true), revokedCount: z.number().int().nonnegative() })

export type CreateVoucherBatch = z.input<typeof CreateVoucherBatchSchema>
export type VoucherBatchListQuery = z.infer<typeof VoucherBatchListQuerySchema>
export type VoucherRedemptionQuery = z.infer<typeof VoucherRedemptionQuerySchema>
export type VoucherRewardType = z.infer<typeof VoucherRewardTypeSchema>
export type VoucherCodeStatus = z.infer<typeof VoucherCodeStatusSchema>
export type VoucherBatchSummary = z.infer<typeof VoucherBatchSummarySchema>
export type VoucherBatchList = z.infer<typeof VoucherBatchListSchema>
export type VoucherBatchCreated = z.infer<typeof VoucherBatchCreatedSchema>
export type VoucherBatch = z.infer<typeof VoucherBatchDetailsResponseSchema>['item']
export type VoucherRedemption = z.infer<typeof VoucherRedemptionSchema>
export type VoucherRedemptionList = z.infer<typeof VoucherRedemptionListSchema>
export type VoucherRedemptionResult = z.infer<typeof VoucherRedemptionResponseSchema>['item']
export type AccountVoucherRedemption = z.infer<typeof AccountVoucherRedemptionListSchema>['items'][number]

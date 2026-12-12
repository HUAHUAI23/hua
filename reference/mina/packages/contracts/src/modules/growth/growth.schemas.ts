import { z } from 'zod'

import { PaymentCurrencySchema, PaymentStatusSchema, PaymentCheckoutSchema, PaymentProviderSchema, PublicPaymentMethodSchema } from '../payments/payment.schemas'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

export * from './voucher.schemas'

/**
 * Membership quotas and invitation rewards. Both only govern work an account runs on its
 * own (BYOK) keys: platform-key work is already metered in credits. A tier sets what an
 * account may do per rolling window; rewards are separate grants spent only once the
 * window allowance is used up, and they never reset.
 */
export const QuotaKindSchema = z.enum(['image', 'video', 'token'])

export const QUOTA_BOUNDS = {
  windowHours: { min: 1, max: 720 },
  image: { min: 0, max: 1_000_000 },
  video: { min: 0, max: 1_000_000 },
  token: { min: 0, max: 1_000_000_000_000 },
  rewardValidDays: { min: 1, max: 3650 },
  maxRewardedInvites: { min: 1, max: 100_000 },
} as const

const bounded = (limits: { min: number; max: number }) => z.number().int().min(limits.min).max(limits.max)
/** `null` is "no limit", a separate state from a large number. */
const limit = (limits: { min: number; max: number }) => bounded(limits).nullable()

export const MembershipTierLimitsSchema = z.object({
  windowHours: bounded(QUOTA_BOUNDS.windowHours),
  imageLimit: limit(QUOTA_BOUNDS.image),
  videoLimit: limit(QUOTA_BOUNDS.video),
  tokenLimit: limit(QUOTA_BOUNDS.token),
})

export const MEMBERSHIP_TIER_NAME_MAX_LENGTH = 40
export const MEMBERSHIP_TIER_DESCRIPTION_MAX_LENGTH = 200
/**
 * What a membership pays for besides the own-key allowance: the platform's capacity (space,
 * storage, network) and its services (AI workflows, courses). Short lines, shown as the tier's
 * benefits on the membership page.
 */
export const MEMBERSHIP_TIER_HIGHLIGHTS = { max: 6, length: 40 } as const
const TierHighlightsSchema = z.array(z.string().trim().min(1).max(MEMBERSHIP_TIER_HIGHLIGHTS.length)).max(MEMBERSHIP_TIER_HIGHLIGHTS.max)

/**
 * A tier's storage space, in bytes: from 100 MB to 100 TB. `null` on a tier means the platform
 * default. Lowering it (or a membership lapsing to a smaller tier) leaves the account over its
 * quota; the storage retention policy decides how long it has to clear the excess.
 */
export const MEMBERSHIP_STORAGE_BOUNDS = { min: 100 * 1024 ** 2, max: 100 * 1024 ** 4 } as const
const TierStorageSchema = z.number().int().min(MEMBERSHIP_STORAGE_BOUNDS.min).max(MEMBERSHIP_STORAGE_BOUNDS.max).nullable()

/** What a tier sells for: a fixed number of days at a fixed price. */
export const MEMBERSHIP_PLAN_BOUNDS = {
  days: { min: 1, max: 3650 },
  /** In fen: ¥0.01 to ¥1,000,000. */
  price: { min: 1, max: 100_000_000 },
  perTier: 6,
} as const

export const MembershipPlanInputSchema = z.object({
  /** Absent for a new plan; an existing plan keeps its id so past orders still name it. */
  id: z.string().min(1).optional(),
  durationDays: bounded(MEMBERSHIP_PLAN_BOUNDS.days),
  priceMinor: bounded(MEMBERSHIP_PLAN_BOUNDS.price),
  /** Shown struck through beside the price; must be higher than it. */
  listPriceMinor: bounded(MEMBERSHIP_PLAN_BOUNDS.price).nullable().default(null),
  /** Platform credits that buy this plan; null when it cannot be bought with credits. */
  creditPrice: z.number().int().min(1).max(10_000_000).nullable().default(null),
  enabled: z.boolean(),
})

const PlanListSchema = z.array(MembershipPlanInputSchema).max(MEMBERSHIP_PLAN_BOUNDS.perTier).superRefine((plans, context) => {
  const seen = new Set<number>()
  plans.forEach((plan, index) => {
    if (seen.has(plan.durationDays)) context.addIssue({ code: 'custom', path: [index, 'durationDays'], message: 'Each plan of a tier needs its own duration.' })
    seen.add(plan.durationDays)
    if (plan.listPriceMinor !== null && plan.listPriceMinor <= plan.priceMinor) {
      context.addIssue({ code: 'custom', path: [index, 'listPriceMinor'], message: 'The list price must be higher than the price.' })
    }
  })
})

export const MembershipPlanSchema = z.object({
  id: z.string().min(1),
  durationDays: z.number().int().positive(),
  priceMinor: z.number().int().positive(),
  listPriceMinor: z.number().int().positive().nullable(),
  currency: PaymentCurrencySchema,
  creditPrice: z.number().int().positive().nullable().default(null),
  enabled: z.boolean(),
})

export const SaveMembershipTierSchema = MembershipTierLimitsSchema.extend({
  name: z.string().trim().min(1).max(MEMBERSHIP_TIER_NAME_MAX_LENGTH),
  description: z.string().trim().max(MEMBERSHIP_TIER_DESCRIPTION_MAX_LENGTH).optional(),
  highlights: TierHighlightsSchema.default([]),
  storageQuotaBytes: TierStorageSchema.default(null),
  /** Omitted: the tier's plans are left as they are. */
  plans: PlanListSchema.optional(),
})

export const MembershipTierSchema = SaveMembershipTierSchema.extend({
  plans: z.array(MembershipPlanSchema),
  id: z.string().min(1),
  /** Display order, lowest first. */
  rank: z.number().int().nonnegative(),
  /** New accounts, and accounts whose tier lapsed or was removed, are on this tier. */
  isDefault: z.boolean(),
  /** Accounts explicitly assigned to this tier; default-tier members are not counted twice. */
  accountCount: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
})

/**
 * The growth master switch. Off — the default — every membership and invitation rule is
 * dormant: no quota is checked or counted, invite codes are ignored at sign-up, and the
 * member-facing pages are hidden. The request paths run exactly the code they ran before
 * the growth module existed.
 */
export const GrowthSwitchViewSchema = z.object({
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema.optional(),
})
export const SaveGrowthSwitchSchema = z.object({
  enabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
})

/** The quota switch inside the growth module: off, quotas are neither checked nor counted. */
export const QuotaEnforcementViewSchema = z.object({
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema.optional(),
})

export const MembershipTierListResponseSchema = z.object({
  items: z.array(MembershipTierSchema),
  enforcement: QuotaEnforcementViewSchema,
  /** Accounts that follow the default tier because they were never given one. */
  defaultAccountCount: z.number().int().nonnegative(),
  /** What a tier without its own storage space gives. */
  platformStorageQuotaBytes: z.number().int().nonnegative(),
  /** How long a member over a lowered quota has to clear it; absent while overage cleanup is off. */
  storageOverageGraceDays: z.number().int().positive().optional(),
})
export const MembershipTierResponseSchema = z.object({ item: MembershipTierSchema })
export const MembershipTierParamsSchema = z.object({ tierId: z.string().min(1) })
export const ReorderMembershipTiersSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(100) })
export const SaveQuotaEnforcementSchema = z.object({
  enabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
})

export const QuotaRewardSchema = z.object({
  image: bounded(QUOTA_BOUNDS.image),
  video: bounded(QUOTA_BOUNDS.video),
  token: bounded(QUOTA_BOUNDS.token),
})

/**
 * `registration` rewards as soon as the invitee's account exists; `phone_verified` waits
 * until the invitee holds a verified phone number, which is what makes a farm of throwaway
 * email accounts worthless.
 */
export const InviteRewardTriggerSchema = z.enum(['registration', 'phone_verified'])

export const InvitePolicyConfigSchema = z.object({
  enabled: z.boolean(),
  inviterReward: QuotaRewardSchema,
  inviteeReward: QuotaRewardSchema,
  rewardTrigger: InviteRewardTriggerSchema,
  /** Null: rewards never expire. */
  rewardValidDays: limit(QUOTA_BOUNDS.rewardValidDays),
  /** Lifetime cap on rewarded invitations per inviter. Null: uncapped. */
  maxRewardedInvites: limit(QUOTA_BOUNDS.maxRewardedInvites),
  /** An invitee registering from the inviter's own address earns nobody anything. */
  rejectSameIp: z.boolean(),
})

export const InvitePolicyViewSchema = z.object({
  config: InvitePolicyConfigSchema,
  defaults: InvitePolicyConfigSchema,
  source: z.enum(['default', 'database']),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema.optional(),
})
export const SaveInvitePolicySchema = z.object({
  config: InvitePolicyConfigSchema,
  expectedRevision: z.number().int().nonnegative(),
})

export const QuotaMeterSchema = z.object({
  kind: QuotaKindSchema,
  /** Spent in the current window; 0 when no window is open. */
  used: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative().nullable(),
  /** Unexpired reward balance, spent after the window allowance. */
  bonusRemaining: z.number().int().nonnegative(),
})

/**
 * Where an account's allowance comes from right now: a bought or assigned `member`ship, a
 * `trial`, the `default` tier (when the platform does not require a membership), or `none`
 * (a membership is required and the account has none: its own keys cannot be used).
 */
/**
 * Refusals of work on an account's own keys that a membership resolves: none yet (or the trial
 * ended while one is required), or this window's allowance for one kind is used up. The quota
 * codes name the capability they refused; `MEMBERSHIP_REQUIRED` covers every own-key capability.
 */
export const MEMBERSHIP_BLOCK_CODES = {
  MEMBERSHIP_REQUIRED: undefined,
  QUOTA_IMAGE_EXHAUSTED: 'image',
  QUOTA_VIDEO_EXHAUSTED: 'video',
  QUOTA_TOKEN_EXHAUSTED: 'llm',
} as const satisfies Record<string, 'image' | 'video' | 'llm' | undefined>
export type MembershipBlockCode = keyof typeof MEMBERSHIP_BLOCK_CODES
export const isMembershipBlockCode = (code: string | undefined): code is MembershipBlockCode =>
  code !== undefined && Object.hasOwn(MEMBERSHIP_BLOCK_CODES, code)

export const MembershipAccessSchema = z.enum(['member', 'trial', 'default', 'none'])
export const MembershipSourceSchema = z.enum(['trial', 'purchase', 'admin', 'voucher'])

export const AccountMembershipSchema = z.object({
  access: MembershipAccessSchema,
  /** Absent only with access `none`. */
  tier: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    windowHours: z.number().int().positive(),
    isDefault: z.boolean(),
  }).optional(),
  /** Absent for a permanent assignment and for the default tier. */
  expiresAt: IsoDateTimeSchema.optional(),
  /** The platform requires a membership once a trial ends. */
  requireMembership: z.boolean(),
  /** False while the platform switch is off: nothing is limited. */
  enforced: z.boolean(),
  /** The open window. Absent until the first counted use after the last one closed. */
  window: z.object({ startedAt: IsoDateTimeSchema, endsAt: IsoDateTimeSchema }).optional(),
  meters: z.array(QuotaMeterSchema),
  /** When the soonest-expiring reward with a balance lapses. */
  bonusExpiresAt: IsoDateTimeSchema.optional(),
})
export const AccountMembershipResponseSchema = z.object({ item: AccountMembershipSchema })

/**
 * An invitation is two records in one row. The relationship (who brought whom, through
 * which channel) is written for every valid code and never changes. The reward outcome is
 * decided by the policy snapshot and the risk facts:
 * - `none`: rewards were off when the invitee registered; only the relationship counts.
 * - `pending`: waiting for the trigger (a verified phone).
 * - `rewarded`: settled. The invitee got the welcome; see `inviterSkipReason` for the inviter.
 * - `rejected`: a risk rule paid nobody; see `rejectReason`.
 */
export const InvitationRewardStatusSchema = z.enum(['none', 'pending', 'rewarded', 'rejected'])
/** Why a risk rule paid neither side. */
export const InvitationRejectReasonSchema = z.enum(['same_ip'])
/** Why a settled invitation paid the invitee but not the inviter. */
export const InviterSkipReasonSchema = z.enum(['limit_reached', 'inviter_blocked'])
/** `link`: the code arrived in an invitation link; `code`: the visitor typed it. */
export const InvitationChannelSchema = z.enum(['link', 'code'])

export const AccountInviteOverviewSchema = z.object({
  code: z.string().min(1),
  policy: InvitePolicyConfigSchema.pick({
    enabled: true, inviterReward: true, inviteeReward: true, rewardTrigger: true, rewardValidDays: true,
  }),
  stats: z.object({
    /** Every relationship, rewarded or not. */
    invited: z.number().int().nonnegative(),
    /** Invitations that earned this inviter a reward. */
    rewarded: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    /** Relationships that earned this inviter nothing: rewards off, risk rejected or capped. */
    unrewarded: z.number().int().nonnegative(),
  }),
  /**
   * Every reward this account earned by inviting. `remaining` counts only balances that
   * have not expired, so granted = used + remaining + lapsed.
   */
  rewards: z.object({ granted: QuotaRewardSchema, used: QuotaRewardSchema, remaining: QuotaRewardSchema }),
})
export const AccountInviteOverviewResponseSchema = z.object({ item: AccountInviteOverviewSchema })

export const AccountInvitationSchema = z.object({
  id: z.string().min(1),
  /** Masked on the server: the inviter never sees the invitee's full name, phone or email. */
  invitee: z.object({ userId: z.string().min(1), name: z.string().min(1) }),
  createdAt: IsoDateTimeSchema,
  channel: InvitationChannelSchema,
  rewardStatus: InvitationRewardStatusSchema,
  rejectReason: InvitationRejectReasonSchema.optional(),
  inviterSkipReason: InviterSkipReasonSchema.optional(),
  /** This inviter's reward for the invitation; absent when they earned none. */
  reward: z.object({
    granted: QuotaRewardSchema,
    remaining: QuotaRewardSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  }).optional(),
})
export const AccountInvitationListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** Opaque keyset cursor from the previous page. */
  cursor: z.string().min(1).max(200).optional(),
})
export const AccountInvitationListResponseSchema = z.object({
  items: z.array(AccountInvitationSchema),
  nextCursor: z.string().optional(),
})

/**
 * Eight Crockford base32 characters (no I, L, O, U): about 1.1e12 codes. Case-insensitive
 * and free of look-alikes, because people read codes off posters and type them by hand.
 */
export const INVITE_CODE_LENGTH = 8
export const INVITE_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/
/** What a person typed, as the code it means: case, spaces, dashes and look-alikes forgiven. */
export const normalizeInviteCode = (raw: string): string =>
  raw.replace(/[\s-]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1')
export const InviteCodeSchema = z.string().transform(normalizeInviteCode).pipe(z.string().regex(INVITE_CODE_PATTERN))
export const InviteCodeParamsSchema = z.object({ code: z.string().min(1).max(32) })

/** What the sign-up screen shows about a code, from a link or typed by hand. */
export const PublicInviteSchema = z.object({
  valid: z.boolean(),
  inviterName: z.string().optional(),
  /** Present only while invitation rewards are on. */
  inviteeReward: QuotaRewardSchema.optional(),
  rewardTrigger: InviteRewardTriggerSchema.optional(),
})

/**
 * Who may use their own keys. A new account can start with a trial; once it ends the account
 * either falls back to the default tier, or — with `requireMembership` — needs a membership.
 */
export const MEMBERSHIP_TRIAL_DAYS = { min: 1, max: 365 } as const
export const MembershipAccessConfigSchema = z.object({
  trial: z.object({
    enabled: z.boolean(),
    days: bounded(MEMBERSHIP_TRIAL_DAYS),
    /** Null: the default tier at the moment of sign-up. */
    tierId: z.string().min(1).nullable(),
  }),
  requireMembership: z.boolean(),
})
export const MembershipAccessViewSchema = z.object({
  config: MembershipAccessConfigSchema,
  defaults: MembershipAccessConfigSchema,
  source: z.enum(['default', 'database']),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema.optional(),
  stats: z.object({
    /** Active accounts with no unexpired membership: who `requireMembership` stops. */
    withoutMembership: z.number().int().nonnegative(),
    onTrial: z.number().int().nonnegative(),
    /** Of those, the ones that never had a trial: switching growth on starts theirs. */
    trialEligible: z.number().int().nonnegative(),
  }),
})
export const SaveMembershipAccessSchema = z.object({
  config: MembershipAccessConfigSchema,
  expectedRevision: z.number().int().nonnegative(),
})

/** What buying a plan would do to the account's membership, computed before paying. */
export const MembershipPurchaseOutcomeSchema = z.object({
  /** `start`: begins now; `extend`: added after the current end; `switch`: replaces the current tier now. */
  kind: z.enum(['start', 'extend', 'switch']),
  startsAt: IsoDateTimeSchema,
  endsAt: IsoDateTimeSchema,
  /** Extra days converted from what is left of the current paid membership. */
  carriedDays: z.number().int().nonnegative(),
})
export const AccountMembershipPlanSchema = MembershipPlanSchema.omit({ enabled: true }).extend({
  /** Absent when the plan cannot be bought now (a permanent membership of the same tier). */
  outcome: MembershipPurchaseOutcomeSchema.optional(),
})
export const AccountMembershipCatalogSchema = z.object({
  tiers: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    highlights: z.array(z.string()),
    limits: MembershipTierLimitsSchema,
    /** Storage space a member of this tier gets, the platform default already resolved. */
    storageQuotaBytes: z.number().int().nonnegative(),
    /** The tier the account is on now. */
    current: z.boolean(),
    plans: z.array(AccountMembershipPlanSchema),
  })),
  methods: z.array(PublicPaymentMethodSchema),
  /** Paying with platform credits: offered while credits are visible to the account. */
  credits: z.object({ enabled: z.boolean(), balance: z.number() }).optional(),
})
export const AccountMembershipCatalogResponseSchema = z.object({ item: AccountMembershipCatalogSchema })

export const MembershipOrderStatusSchema = z.enum(['pending', 'paid', 'cancelled', 'expired'])
export const MembershipOrderSchema = z.object({
  id: z.string().min(1),
  orderNo: z.string().min(1),
  /** Absent once the plan was removed; the order keeps its own snapshot. */
  planId: z.string().min(1).optional(),
  tierName: z.string().min(1),
  durationDays: z.number().int().positive(),
  amountMinor: z.number().int().positive(),
  currency: PaymentCurrencySchema,
  /** How the order was paid: money through a payment method, or platform credits. */
  paymentKind: z.enum(['money', 'credits']).default('money'),
  creditAmount: z.number().positive().optional(),
  status: MembershipOrderStatusSchema,
  createdAt: IsoDateTimeSchema,
  /** When the order's payment code stops being payable. */
  expiresAt: IsoDateTimeSchema,
  paidAt: IsoDateTimeSchema.optional(),
  closedAt: IsoDateTimeSchema.optional(),
  /** The membership end this order produced. */
  membershipEndsAt: IsoDateTimeSchema.optional(),
  payment: z.object({
    id: z.string().min(1),
    tradeNo: z.string().min(1),
    status: PaymentStatusSchema,
    provider: PaymentProviderSchema,
    methodName: z.string().min(1),
    /** Present only while the payment can still be made. */
    checkout: PaymentCheckoutSchema.optional(),
  }).optional(),
})
export const MembershipOrderResponseSchema = z.object({ item: MembershipOrderSchema })
export const CreateMembershipOrderSchema = z.object({
  planId: z.string().min(1),
  methodId: z.string().min(1).optional(),
  payWith: z.enum(['money', 'credits']).default('money'),
}).refine(order => order.payWith === 'credits' || Boolean(order.methodId), { message: 'Choose a payment method.', path: ['methodId'] })
export const MembershipOrderParamsSchema = z.object({ orderId: z.string().min(1) })
export const MembershipOrderQuerySchema = z.object({
  /** Ask the provider now (throttled per payment) instead of only reading what is known. */
  sync: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
})
export const MembershipOrderListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
  status: MembershipOrderStatusSchema.optional(),
  /** Part of an order number or a tier name. */
  q: z.string().trim().min(1).max(64).optional(),
})
export const MembershipOrderListResponseSchema = z.object({
  items: z.array(MembershipOrderSchema),
  nextCursor: z.string().optional(),
})

export const AdminMembershipOrderSchema = MembershipOrderSchema.extend({
  account: z.object({ id: z.string().min(1), userId: z.string().min(1), name: z.string().min(1) }),
})
export const AdminMembershipOrderListQuerySchema = MembershipOrderListQuerySchema.extend({
  userId: z.string().min(1).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  environment: z.enum(['production', 'sandbox']).optional(),
}).refine(q => !q.from || !q.to || q.from <= q.to, { message: 'Choose an ordered date range.', path: ['to'] })
export const AdminMembershipOrderListResponseSchema = z.object({
  items: z.array(AdminMembershipOrderSchema),
  nextCursor: z.string().optional(),
})
export const AdminMembershipOrderResponseSchema = z.object({ item: AdminMembershipOrderSchema })

export const UpdateAdminUserMembershipSchema = z.object({
  /** Null puts the account back on the default tier. */
  tierId: z.string().min(1).nullable(),
  /** Null keeps the assignment until changed. A past instant is rejected. */
  expiresAt: IsoDateTimeSchema.nullable(),
})

export * from './membership-import.schemas'

export type QuotaKind = z.infer<typeof QuotaKindSchema>
export type GrowthSwitchView = z.infer<typeof GrowthSwitchViewSchema>
export type SaveGrowthSwitch = z.infer<typeof SaveGrowthSwitchSchema>
export type MembershipTierLimits = z.infer<typeof MembershipTierLimitsSchema>
export type SaveMembershipTier = z.input<typeof SaveMembershipTierSchema>
export type MembershipTier = z.infer<typeof MembershipTierSchema>
export type MembershipTierListResponse = z.infer<typeof MembershipTierListResponseSchema>
export type MembershipTierResponse = z.infer<typeof MembershipTierResponseSchema>
export type ReorderMembershipTiers = z.infer<typeof ReorderMembershipTiersSchema>
export type QuotaEnforcementView = z.infer<typeof QuotaEnforcementViewSchema>
export type SaveQuotaEnforcement = z.infer<typeof SaveQuotaEnforcementSchema>
export type QuotaReward = z.infer<typeof QuotaRewardSchema>
export type InviteRewardTrigger = z.infer<typeof InviteRewardTriggerSchema>
export type InvitePolicyConfig = z.infer<typeof InvitePolicyConfigSchema>
export type InvitePolicyView = z.infer<typeof InvitePolicyViewSchema>
export type SaveInvitePolicy = z.infer<typeof SaveInvitePolicySchema>
export type QuotaMeter = z.infer<typeof QuotaMeterSchema>
export type AccountMembership = z.infer<typeof AccountMembershipSchema>
export type AccountMembershipResponse = z.infer<typeof AccountMembershipResponseSchema>
export type InvitationRewardStatus = z.infer<typeof InvitationRewardStatusSchema>
export type InvitationRejectReason = z.infer<typeof InvitationRejectReasonSchema>
export type InviterSkipReason = z.infer<typeof InviterSkipReasonSchema>
export type InvitationChannel = z.infer<typeof InvitationChannelSchema>
export type AccountInviteOverview = z.infer<typeof AccountInviteOverviewSchema>
export type AccountInviteOverviewResponse = z.infer<typeof AccountInviteOverviewResponseSchema>
export type AccountInvitation = z.infer<typeof AccountInvitationSchema>
export type AccountInvitationListQuery = z.infer<typeof AccountInvitationListQuerySchema>
export type AccountInvitationListResponse = z.infer<typeof AccountInvitationListResponseSchema>
export type PublicInvite = z.infer<typeof PublicInviteSchema>
export type UpdateAdminUserMembership = z.infer<typeof UpdateAdminUserMembershipSchema>
export type MembershipPlanInput = z.input<typeof MembershipPlanInputSchema>
export type MembershipPlan = z.infer<typeof MembershipPlanSchema>
export type MembershipAccess = z.infer<typeof MembershipAccessSchema>
export type MembershipSource = z.infer<typeof MembershipSourceSchema>
export type MembershipAccessConfig = z.infer<typeof MembershipAccessConfigSchema>
export type MembershipAccessView = z.infer<typeof MembershipAccessViewSchema>
export type SaveMembershipAccess = z.infer<typeof SaveMembershipAccessSchema>
export type MembershipPurchaseOutcome = z.infer<typeof MembershipPurchaseOutcomeSchema>
export type AccountMembershipPlan = z.infer<typeof AccountMembershipPlanSchema>
export type AccountMembershipCatalog = z.infer<typeof AccountMembershipCatalogSchema>
export type AccountMembershipCatalogResponse = z.infer<typeof AccountMembershipCatalogResponseSchema>
export type MembershipOrderStatus = z.infer<typeof MembershipOrderStatusSchema>
export type MembershipOrder = z.infer<typeof MembershipOrderSchema>
export type MembershipOrderResponse = z.infer<typeof MembershipOrderResponseSchema>
export type CreateMembershipOrder = z.input<typeof CreateMembershipOrderSchema>
export type MembershipOrderListQuery = z.input<typeof MembershipOrderListQuerySchema>
export type MembershipOrderListResponse = z.infer<typeof MembershipOrderListResponseSchema>
export type AdminMembershipOrder = z.infer<typeof AdminMembershipOrderSchema>
export type AdminMembershipOrderListQuery = z.input<typeof AdminMembershipOrderListQuerySchema>
export type AdminMembershipOrderListResponse = z.infer<typeof AdminMembershipOrderListResponseSchema>
export type AdminMembershipOrderResponse = z.infer<typeof AdminMembershipOrderResponseSchema>

export * from './growth-analytics.schemas'

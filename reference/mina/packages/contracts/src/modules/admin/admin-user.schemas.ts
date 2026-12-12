import { RegisterSchema } from '../accounts/account.schemas'
import { z } from 'zod'

import {
  RiskStatusSchema,
  UserRoleSchema,
  UserStatusSchema,
} from '../accounts/account.schemas'
import { CreditAmountSchema } from '../billing/billing.schemas'
import { SupportedLocaleSchema } from '../../schemas/api-error.schemas'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * Where a request came from. Registration keeps one on the user row, every
 * session keeps its own, and the auth event log keeps one per attempt — the
 * three together are what an administrator reads when judging an account.
 */
export const AdminClientContextSchema = z.object({
  city: z.string().min(1).optional(),
  country: z.string().min(1).optional(),
  ipAddress: z.string().min(1).optional(),
  region: z.string().min(1).optional(),
  userAgent: z.string().min(1).optional(),
})

/** One row of the admin user table: the user, plus the account that pays for it. */
export const AdminUserSummarySchema = z.object({
  accountCreditBalance: z.number(),
  accountId: z.string().min(1).optional(),
  accountRiskStatus: RiskStatusSchema,
  accountStatus: UserStatusSchema,
  /** Granted per user: sees AI work details (prompts, models, calls). Administrators always do. */
  aiProcessVisible: z.boolean().default(false),
  avatarUpdatedAt: IsoDateTimeSchema.optional(),
  /** Set while `status` is `blocked`: when the ban started, who set it, why. */
  blockedAt: IsoDateTimeSchema.optional(),
  blockedByUserId: z.string().min(1).optional(),
  blockedReason: z.string().min(1).optional(),
  /** Absent on a permanent ban. A past instant means the ban has lapsed. */
  blockedUntil: IsoDateTimeSchema.optional(),
  createdAt: IsoDateTimeSchema,
  displayName: z.string().min(1).optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  id: z.string().min(1),
  lastLoginAt: IsoDateTimeSchema.optional(),
  lastLoginCountry: z.string().min(1).optional(),
  lastLoginIpAddress: z.string().min(1).optional(),
  /** Absent: the account follows the default tier. */
  membershipTierId: z.string().min(1).optional(),
  membershipTierName: z.string().min(1).optional(),
  membershipExpiresAt: IsoDateTimeSchema.optional(),
  preferredLocale: SupportedLocaleSchema.optional(),
  registeredCity: z.string().min(1).optional(),
  registeredCountry: z.string().min(1).optional(),
  registeredIpAddress: z.string().min(1).optional(),
  registeredRegion: z.string().min(1).optional(),
  riskStatus: RiskStatusSchema,
  role: UserRoleSchema,
  sessionCount: z.number().int().nonnegative(),
  status: UserStatusSchema,
  updatedAt: IsoDateTimeSchema,
  username: z.string().min(1).optional(),
})

export const AdminUserSortSchema = z.enum([
  'created_desc',
  'created_asc',
  'last_login_desc',
  'credit_desc',
  'credit_asc',
  'blocked_desc',
  'block_expiry_asc',
])

/**
 * The blacklist view. `in_force` is the list an operator acts on — every ban
 * that is still stopping someone right now; `expired` is the tail that has
 * lapsed but whose row has not been released yet; `permanent` and `temporary`
 * split the in-force list by whether it ends on its own.
 */
export const AdminUserBlockFilterSchema = z.enum(['in_force', 'temporary', 'permanent', 'expired'])

export const AdminUserListQuerySchema = z.object({
  /** Effective access includes administrators, who always have permission. */
  aiProcess: z.enum(['allowed', 'denied']).optional(),
  /** Narrows the list to the blacklist; see `AdminUserBlockFilterSchema`. */
  block: AdminUserBlockFilterSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  /** Offset paging: an admin table needs a total and jumpable pages, not a stream. */
  offset: z.coerce.number().int().min(0).default(0),
  riskStatus: RiskStatusSchema.optional(),
  role: UserRoleSchema.optional(),
  /** Matches username, email, display name, id, registration IP or domestic phone digits. */
  search: z.string().trim().min(1).max(200).optional(),
  sort: AdminUserSortSchema.default('created_desc'),
  status: UserStatusSchema.optional(),
})

export const AdminUserListResponseSchema = z.object({
  items: z.array(AdminUserSummarySchema),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
})

/** A live or historical session, with the network it was opened from. */
export const AdminUserSessionSchema = AdminClientContextSchema.extend({
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  id: z.string().min(1),
  revokedAt: IsoDateTimeSchema.optional(),
})

export const AdminAuthEventKindSchema = z.enum([
  'register_attempt',
  'register_success',
  'register_blocked',
  'login_success',
  'login_failure',
  'login_locked',
  'ip_blocked',
  'admin_moderation',
])

export const AdminUserAuthEventSchema = AdminClientContextSchema.extend({
  createdAt: IsoDateTimeSchema,
  id: z.string().min(1),
  kind: AdminAuthEventKindSchema,
})

/** One distinct address the user has been seen from, with how often and when. */
export const AdminUserIpUsageSchema = z.object({
  city: z.string().min(1).optional(),
  country: z.string().min(1).optional(),
  eventCount: z.number().int().positive(),
  firstSeenAt: IsoDateTimeSchema,
  ipAddress: z.string().min(1),
  lastSeenAt: IsoDateTimeSchema,
  region: z.string().min(1).optional(),
})

export const AdminUserDetailSchema = z.object({
  authEvents: z.array(AdminUserAuthEventSchema),
  ipUsage: z.array(AdminUserIpUsageSchema),
  sessions: z.array(AdminUserSessionSchema),
  user: AdminUserSummarySchema,
})

export const AdminUserResponseSchema = z.object({ item: AdminUserSummarySchema })
export const AdminUserDetailResponseSchema = z.object({ item: AdminUserDetailSchema })

/** Shared with the console's reason fields, so a field cannot outrun the rule. */
export const MODERATION_REASON_MAX_LENGTH = 500

const moderationReasonSchema = z.string().trim().min(1).max(MODERATION_REASON_MAX_LENGTH)

export const UpdateAdminUserStatusSchema = z.object({
  reason: moderationReasonSchema.optional(),
  status: UserStatusSchema,
})

export const UpdateAdminUserRiskSchema = z.object({
  reason: moderationReasonSchema.optional(),
  riskStatus: RiskStatusSchema,
})

export const UpdateAdminUserRoleSchema = z.object({
  role: UserRoleSchema,
})

/** Lets one user see AI work details the way administrators do, or takes that back. */
export const UpdateAdminUserAiProcessSchema = z.object({
  visible: z.boolean(),
})

/**
 * Adding someone to the blacklist. The server turns `durationHours` into the
 * deadline so a wrong browser clock cannot shorten or extend a ban; `null` is
 * the explicit permanent choice rather than an omitted field.
 */
export const BlockAdminUserSchema = z.object({
  /** Null bans permanently. One hour to ten years otherwise. */
  durationHours: z.number().int().min(1).max(87_600).nullable(),
  reason: moderationReasonSchema,
})

export const UnblockAdminUserSchema = z.object({
  reason: moderationReasonSchema.optional(),
})

export const AdjustAdminUserCreditsSchema = z.object({
  /**
   * Signed: positive tops the account up, negative deducts from it. Bounded by
   * what the ledger column can store, so an impossible figure is rejected as a
   * field error rather than failing as a database write.
   */
  amount: CreditAmountSchema.refine((value) => value !== 0, { message: 'Amount must not be zero.' }),
  reason: moderationReasonSchema,
})

export const AdminCreditAdjustmentResponseSchema = z.object({
  creditBalance: z.number(),
  item: AdminUserSummarySchema,
})

export type AdjustAdminUserCreditsInput = z.infer<typeof AdjustAdminUserCreditsSchema>
export type AdminAuthEventKind = z.infer<typeof AdminAuthEventKindSchema>
export type AdminClientContext = z.infer<typeof AdminClientContextSchema>
export type AdminCreditAdjustmentResponse = z.infer<typeof AdminCreditAdjustmentResponseSchema>
export type AdminUserAuthEvent = z.infer<typeof AdminUserAuthEventSchema>
export type AdminUserBlockFilter = z.infer<typeof AdminUserBlockFilterSchema>
export type BlockAdminUserInput = z.infer<typeof BlockAdminUserSchema>
export type UnblockAdminUserInput = z.infer<typeof UnblockAdminUserSchema>
export type AdminUserDetail = z.infer<typeof AdminUserDetailSchema>
export type AdminUserDetailResponse = z.infer<typeof AdminUserDetailResponseSchema>
export type AdminUserIpUsage = z.infer<typeof AdminUserIpUsageSchema>
export type AdminUserListQuery = z.infer<typeof AdminUserListQuerySchema>
export type AdminUserListResponse = z.infer<typeof AdminUserListResponseSchema>
export type AdminUserResponse = z.infer<typeof AdminUserResponseSchema>
export type AdminUserSession = z.infer<typeof AdminUserSessionSchema>
export type AdminUserSort = z.infer<typeof AdminUserSortSchema>
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>
export type UpdateAdminUserRiskInput = z.infer<typeof UpdateAdminUserRiskSchema>
export type UpdateAdminUserRoleInput = z.infer<typeof UpdateAdminUserRoleSchema>
export type UpdateAdminUserAiProcessInput = z.infer<typeof UpdateAdminUserAiProcessSchema>
export type UpdateAdminUserStatusInput = z.infer<typeof UpdateAdminUserStatusSchema>

export const CreateAdminUserSchema = RegisterSchema.omit({ inviteCode: true, inviteChannel: true }).extend({
  email: RegisterSchema.shape.email.optional(),
  role: UserRoleSchema.default('user'),
})
export type CreateAdminUserInput = z.infer<typeof CreateAdminUserSchema>

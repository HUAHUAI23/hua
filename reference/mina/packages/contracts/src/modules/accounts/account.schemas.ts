import { z } from 'zod'

import { SupportedLocaleSchema } from '../../schemas/api-error.schemas'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

export const UserRoleSchema = z.enum(['user', 'operator', 'admin'])
/** `system` follows the device's light or dark setting. */
export const ThemePreferenceSchema = z.enum(['light', 'dark', 'system'])
export const UserStatusSchema = z.enum(['active', 'restricted', 'blocked'])
export const RiskStatusSchema = z.enum(['normal', 'suspicious', 'blocked'])

export const UserSchema = z.object({
  id: z.string().min(1),
  /** An administrator let this user see AI work details (prompts, models, calls); admins always can. */
  aiProcessVisible: z.boolean().optional(),
  username: z.string().min(3).max(64).optional(),
  email: z.string().email().optional(),
  phone: z.string().regex(/^\+861[3-9]\d{9}$/).optional(),
  displayName: z.string().min(1).optional(),
  avatarStorageKey: z.string().min(1).optional(),
  avatarMimeType: z.string().min(1).optional(),
  avatarUpdatedAt: IsoDateTimeSchema.optional(),
  preferredLocale: SupportedLocaleSchema.optional(),
  /** Unset until the user picks one; the device then follows its own stored choice or the system. */
  preferredTheme: ThemePreferenceSchema.optional(),
  role: UserRoleSchema.default('user'),
  status: UserStatusSchema.default('active'),
  riskStatus: RiskStatusSchema.default('normal'),
  /**
   * The moderation block, carried on the user row so the login gate reads it
   * without a join. `status: 'blocked'` with no `blockedUntil` is a permanent
   * ban; with one it lifts by itself at that instant.
   */
  blockedAt: IsoDateTimeSchema.optional(),
  blockedUntil: IsoDateTimeSchema.optional(),
  blockedReason: z.string().min(1).optional(),
  blockedByUserId: z.string().min(1).optional(),
  registeredIpAddress: z.string().min(1).optional(),
  registeredCountry: z.string().min(1).optional(),
  registeredRegion: z.string().min(1).optional(),
  registeredCity: z.string().min(1).optional(),
  registeredUserAgent: z.string().min(1).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.optional(),
})

export const AccountSchema = z.object({
  id: z.string().min(1),
  ownerUserId: z.string().min(1),
  name: z.string().min(1),
  storageRootPrefix: z.string().min(1),
  creditBalance: z.number().default(0),
  /** Absent while the account is on the platform default storage quota. */
  storageQuotaBytes: z.number().int().nonnegative().optional(),
  status: UserStatusSchema.default('active'),
  riskStatus: RiskStatusSchema.default('normal'),
  riskReason: z.string().min(1).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.optional(),
})

export const AuthUserSchema = UserSchema.pick({
  id: true,
  username: true,
  email: true,
  phone: true,
  displayName: true,
  avatarUpdatedAt: true,
  preferredLocale: true,
  preferredTheme: true,
  role: true,
  createdAt: true,
  updatedAt: true,
})

export const AuthSessionSchema = z.object({
  expiresAt: IsoDateTimeSchema,
  id: z.string().min(1),
  /**
   * Set when an administrator opened this session through a sign-in link
   * instead of the owner signing in. Every screen that carries it says so, and
   * the credential-changing endpoints refuse it — a support session may read
   * and operate the account, never take it over.
   */
  impersonatedByUserId: z.string().min(1).optional(),
  token: z.string().min(32),
  userId: z.string().min(1),
})

export const AuthConfigSchema = z.object({
  registrationEnabled: z.boolean(),
  passwordLoginEnabled: z.boolean().default(true),
  passwordRegistrationEnabled: z.boolean().default(true),
  smsLoginEnabled: z.boolean().default(false),
  smsRegistrationEnabled: z.boolean().default(false),
  /** Whether sign-up offers an invitation code field. */
  invitationsEnabled: z.boolean().default(false),
  smsCaptcha: z.discriminatedUnion('provider', [z.object({
    provider: z.literal('aliyun'),
    sceneId: z.string().min(1),
    prefix: z.string().min(1),
    region: z.enum(['cn', 'sgp']),
  }), z.object({ provider: z.literal('altcha'), challengeUrl: z.string().startsWith('/api/auth/') })]).optional(),
})

export const AuthResponseSchema = z.object({
  session: AuthSessionSchema,
  user: AuthUserSchema,
})

export const LogoutResponseSchema = z.object({
  success: z.literal(true),
})

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9_.-]+$/)

const passwordSchema = z.string().min(8).max(256)

/**
 * The code from an invitation link. Loose on purpose: a stale or mistyped code must never
 * cost anyone their registration, so the server validates it and otherwise ignores it.
 */
const inviteCodeSchema = z.string().trim().min(1).max(32).optional()
/** How the code reached the form; recorded for attribution only, never trusted for rewards. */
const inviteChannelSchema = z.enum(['link', 'code']).optional()

export const RegisterSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email(),
  inviteCode: inviteCodeSchema,
  inviteChannel: inviteChannelSchema,
  password: passwordSchema,
  username: usernameSchema,
})

export const LoginSchema = z.object({
  identifier: z.string().trim().min(3).max(255),
  password: passwordSchema,
})

/** Domestic SMS only. Normalize all accepted spellings before identity lookup or throttling. */
export const SmsPhoneSchema = z.string().trim().max(16)
  .regex(/^(?:\+?86)?1[3-9]\d{9}$/)
  .transform((value) => `+86${value.slice(-11)}`)
export const SmsPurposeSchema = z.enum(['login', 'register'])
export const SendSmsCodeSchema = z.object({
  phone: SmsPhoneSchema,
  purpose: SmsPurposeSchema,
  captchaVerifyParam: z.string().min(1).max(16_384).optional(),
})
export const SendSmsCodeResponseSchema = z.object({
  challengeId: z.string().uuid(),
  expiresInSeconds: z.number().int().positive(),
  retryAfterSeconds: z.number().int().positive(),
})
export const SmsLoginSchema = z.object({
  phone: SmsPhoneSchema,
  challengeId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
})
export const SmsRegisterSchema = SmsLoginSchema.extend({
  displayName: z.string().trim().min(1).max(120).optional(),
  inviteCode: inviteCodeSchema,
  inviteChannel: inviteChannelSchema,
})
export const SendPhoneBindingCodeSchema = SendSmsCodeSchema.omit({ purpose: true }).extend({ currentPassword: passwordSchema })
export const BindPhoneSchema = SmsLoginSchema.extend({ currentPassword: passwordSchema })
export const AccountAuthMethodsSchema = z.object({ hasPassword: z.boolean() })
export const SendPasswordSetupCodeSchema = SendSmsCodeSchema.pick({ captchaVerifyParam: true })
export const SetInitialPasswordSchema = SmsLoginSchema.omit({ phone: true }).extend({ newPassword: passwordSchema })

export const AccountProfileSchema = AuthUserSchema

export const AccountProfileResponseSchema = z.object({
  user: AccountProfileSchema,
})

export const UpdateAccountProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
})

export const ChangePasswordSchema = z.object({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
})

export const ChangePasswordResponseSchema = z.object({
  success: z.literal(true),
})

export const UpdateAccountPreferencesSchema = z.object({
  preferredLocale: SupportedLocaleSchema,
  preferredTheme: ThemePreferenceSchema.optional(),
})

export const AccountStorageOverviewSchema = z.object({
  planName: z.string().min(1),
  quotaBytes: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
  /** `account`: an administrator's ceiling; `tier`: the membership tier's; `platform`: the default. */
  quotaSource: z.enum(['account', 'tier', 'platform']).optional(),
  /** The quota without a membership: the account's own ceiling, else the default tier's, else the platform's. */
  baseQuotaBytes: z.number().int().nonnegative().optional(),
  /** The quota once the current membership ends, when that is smaller. */
  fallback: z.object({ quotaBytes: z.number().int().nonnegative(), at: IsoDateTimeSchema }).optional(),
  /** When the live files first went over the quota; absent while within it. */
  overQuotaSince: IsoDateTimeSchema.optional(),
})

export const AccountBillingStatusSchema = z.enum(['inactive', 'active', 'past_due', 'cancelled'])

export const AccountBillingOverviewSchema = z.object({
  billingStatus: AccountBillingStatusSchema,
  creditBalance: z.number(),
  currency: z.string().min(1),
  planName: z.string().min(1),
})

export const AccountAvatarUploadResponseSchema = AccountProfileResponseSchema

export type Account = z.infer<typeof AccountSchema>
export type AccountAvatarUploadResponse = z.infer<typeof AccountAvatarUploadResponseSchema>
export type AccountBillingOverview = z.infer<typeof AccountBillingOverviewSchema>
export type AccountBillingStatus = z.infer<typeof AccountBillingStatusSchema>
export type AccountProfile = z.infer<typeof AccountProfileSchema>
export type AccountProfileResponse = z.infer<typeof AccountProfileResponseSchema>
export type AccountStorageOverview = z.infer<typeof AccountStorageOverviewSchema>
export type AuthConfig = z.infer<typeof AuthConfigSchema>
export type AuthResponse = z.infer<typeof AuthResponseSchema>
export type AuthSession = z.infer<typeof AuthSessionSchema>
export type AuthUser = z.infer<typeof AuthUserSchema>
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>
export type ChangePasswordResponse = z.infer<typeof ChangePasswordResponseSchema>
export type LoginInput = z.infer<typeof LoginSchema>
export type SendSmsCodeInput = z.infer<typeof SendSmsCodeSchema>
export type SendSmsCodeResponse = z.infer<typeof SendSmsCodeResponseSchema>
export type SmsLoginInput = z.infer<typeof SmsLoginSchema>
export type SmsRegisterInput = z.infer<typeof SmsRegisterSchema>
export type SmsPurpose = z.infer<typeof SmsPurposeSchema>
export type SendPhoneBindingCodeInput = z.infer<typeof SendPhoneBindingCodeSchema>
export type BindPhoneInput = z.infer<typeof BindPhoneSchema>
export type AccountAuthMethods = z.infer<typeof AccountAuthMethodsSchema>
export type SendPasswordSetupCodeInput = z.infer<typeof SendPasswordSetupCodeSchema>
export type SetInitialPasswordInput = z.infer<typeof SetInitialPasswordSchema>
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>
export type RegisterInput = z.infer<typeof RegisterSchema>
export type UpdateAccountPreferencesInput = z.infer<typeof UpdateAccountPreferencesSchema>
export type UpdateAccountProfileInput = z.infer<typeof UpdateAccountProfileSchema>
export type User = z.infer<typeof UserSchema>
export type RiskStatus = z.infer<typeof RiskStatusSchema>
export type UserStatus = z.infer<typeof UserStatusSchema>
export type UserRole = z.infer<typeof UserRoleSchema>
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>

/**
 * Whether a block still stops the account at `at`. Expiry is a property of the
 * row rather than of a release sweep having run, so the login gate and the
 * administration console agree the moment the deadline passes — the sweep only
 * tidies the stored status afterwards.
 */
export const isBlockInForce = (
  user: Pick<User, 'status' | 'blockedUntil'>,
  at: Date = new Date(),
): boolean =>
  user.status === 'blocked' && (!user.blockedUntil || Date.parse(user.blockedUntil) > at.getTime())

/** A stored block whose deadline has already passed, waiting to be released. */
export const isBlockExpired = (
  user: Pick<User, 'status' | 'blockedUntil'>,
  at: Date = new Date(),
): boolean =>
  user.status === 'blocked' && Boolean(user.blockedUntil) && Date.parse(user.blockedUntil!) <= at.getTime()

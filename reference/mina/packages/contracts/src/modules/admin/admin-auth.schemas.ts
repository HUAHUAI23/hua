import { z } from 'zod'

const positive = (max: number) => z.number().int().min(1).max(max)
export const AuthPolicySchema = z.object({
  registrationEnabled: z.boolean(),
  passwordLoginEnabled: z.boolean(),
  passwordRegistrationEnabled: z.boolean(),
  smsLoginEnabled: z.boolean(),
  smsRegistrationEnabled: z.boolean(),
  captchaProvider: z.enum(['off', 'altcha', 'aliyun']),
  sms: z.object({
    ttlSeconds: z.number().int().min(60).max(600),
    cooldownSeconds: z.number().int().min(60).max(600),
    maxAttempts: positive(10),
    phoneHourlyLimit: positive(100),
    phoneDailyLimit: positive(1000),
    ipHourlyLimit: positive(1000),
    ipDailyLimit: positive(10000),
    globalDailyLimit: positive(1000000),
  }),
  registrationIp: z.object({ limit: positive(1000), windowMinutes: positive(1440), blockMinutes: positive(43200) }),
  passwordLockout: z.object({ enabled: z.boolean(), threshold: positive(100), windowMinutes: positive(1440), durationMinutes: positive(1440) }),
}).superRefine((value, ctx) => {
  const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (!value.passwordLoginEnabled && !value.smsLoginEnabled) fail('passwordLoginEnabled', 'At least one login method must remain enabled.')
  if (value.registrationEnabled && value.passwordRegistrationEnabled && !value.passwordLoginEnabled) fail('passwordRegistrationEnabled', 'Password registration requires password login.')
  if (value.registrationEnabled && value.smsRegistrationEnabled && !value.smsLoginEnabled) fail('smsRegistrationEnabled', 'SMS registration requires SMS login.')
})
export type AuthPolicy = z.infer<typeof AuthPolicySchema>
export const UpdateAuthPolicySchema = z.object({
  policy: AuthPolicySchema,
  revision: z.number().int().nonnegative(),
  reason: z.string().trim().min(2).max(500),
})
export type UpdateAuthPolicy = z.infer<typeof UpdateAuthPolicySchema>
export const AuthLimitStatusSchema = z.object({
  id: z.string(), count: z.number(), limit: z.number(),
  expiresAt: z.string().datetime().nullable(), limited: z.boolean(),
})
export type AuthLimitStatus = z.infer<typeof AuthLimitStatusSchema>
export const AdminAuthOverviewSchema = z.object({
  policy: AuthPolicySchema, revision: z.number().int(), updatedAt: z.string().datetime().nullable(),
  source: z.enum(['environment', 'database']),
  capabilities: z.object({ sms: z.boolean(), altcha: z.boolean(), aliyun: z.boolean() }),
  globalUsage: AuthLimitStatusSchema,
  recentChanges: z.array(z.object({ id: z.string(), at: z.string().datetime(), actorId: z.string().nullable(), reason: z.string(), action: z.string() })),
})
export type AdminAuthOverview = z.infer<typeof AdminAuthOverviewSchema>
export const AdminUserAuthSchema = z.object({
  userId: z.string(), phone: z.string().nullable(),
  passwordLockedUntil: z.string().datetime().nullable(), failedLoginCount: z.number(),
  limits: z.array(AuthLimitStatusSchema), ips: z.array(z.string()),
})
export type AdminUserAuth = z.infer<typeof AdminUserAuthSchema>
export const AdminIpAuthSchema = z.object({
  ip: z.string(), blockedUntil: z.string().datetime().nullable(), registrationAttempts: z.number(),
  registrationLimit: z.number(), limits: z.array(AuthLimitStatusSchema),
})
export type AdminIpAuth = z.infer<typeof AdminIpAuthSchema>
export const AuthIpQuerySchema = z.object({ ip: z.union([z.ipv4(), z.ipv6()]) })
export const ResetUserAuthSchema = z.object({ scope: z.enum(['phone', 'password']), reason: z.string().trim().min(2).max(500) })
export const ResetIpAuthSchema = AuthIpQuerySchema.extend({ reason: z.string().trim().min(2).max(500) })

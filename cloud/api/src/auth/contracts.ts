import { z } from 'zod'

export const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const userCodePattern = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/

export const clientPlatformSchema = z.enum(['macos', 'windows', 'linux'])
export const deviceIdSchema = z.string().regex(UUID_V7_PATTERN)

export const createDeviceAuthorizationSchema = z.object({
  flow: z.literal('poll').optional(),
  pkce_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict()

export const deviceInfoSchema = z.object({
  device_id: deviceIdSchema,
  platform: clientPlatformSchema,
  arch: z.enum(['arm64', 'x64']),
  client_version: z.string().min(1).max(64),
  name: z.string().max(100).nullable().optional(),
}).strict()

export const exchangeAuthorizationCodeSchema = z.object({
  code: z.string().min(32).max(256),
  pkce_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  device_info: deviceInfoSchema,
}).strict()

export const pollDeviceSchema = exchangeAuthorizationCodeSchema.omit({ code: true }).extend({
  device_code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})

export const refreshTokenSchema = z.object({
  refresh_token: z.string().min(32).max(256),
}).strict()

export const loginFormSchema = z.object({
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
  user_code: z.string().regex(userCodePattern),
}).strict()

export const enterDeviceSchema = z.strictObject({
  user_code: z.string().trim().regex(/^[a-hj-np-z2-9]{4}-?[a-hj-np-z2-9]{4}$/i),
})

export const authorizeFormSchema = z.object({
  consent: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  user_code: z.string().regex(userCodePattern),
}).strict()

export type ClientPlatform = z.infer<typeof clientPlatformSchema>
export type DeviceInfo = z.infer<typeof deviceInfoSchema>

export function normalizeUserCode(value: string): string {
  return value.toUpperCase()
}

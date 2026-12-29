import { z } from 'zod'
import {
  authorizeFormSchema, clientPlatformSchema, createDeviceAuthorizationSchema, deviceIdSchema,
  deviceInfoSchema, enterDeviceSchema, pollDeviceSchema, exchangeAuthorizationCodeSchema, loginFormSchema, refreshTokenSchema,
} from '../auth/contracts.ts'

const nonempty = z.string().min(1)
export const clientHeaders = z.object({
  'X-Client-Platform': clientPlatformSchema,
  'X-Client-Version': nonempty.max(64),
  'X-Hua-Device-Id': deviceIdSchema,
})
export const pagination = z.strictObject({
  cursor: nonempty.optional(),
  limit: z.string().regex(/^[1-9][0-9]*$/).optional(),
})

export function page<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), next_cursor: nonempty.nullable() })
}

const seconds = z.int().positive()
const userCode = authorizeFormSchema.shape.user_code
const smsVerification = z.strictObject({
  challenge_id: z.uuid(),
  code: nonempty,
  user_code: userCode,
  confirm_registration: z.boolean().optional(),
})

/** M0 desktop requests are the same validators used by the live routes. */
export const accountSchemas = {
  CreateDeviceAuthorizationRequest: createDeviceAuthorizationSchema,
  CreateDeviceAuthorizationResponse: z.object({
    device_code: z.string().min(32), user_code: userCode, verify_url: z.url(), expires_in: seconds, interval: seconds.optional(),
  }),
  DeviceInfo: deviceInfoSchema,
  EnterDeviceForm: enterDeviceSchema,
  PollDeviceRequest: pollDeviceSchema,
  PollPending: z.object({ interval: seconds }),
  ExchangeAuthorizationCodeRequest: exchangeAuthorizationCodeSchema,
  RefreshTokenRequest: refreshTokenSchema,
  TokenSet: z.object({
    token_type: z.literal('Bearer'), access_token: nonempty, expires_in: seconds,
    refresh_token: nonempty, refresh_expires_in: seconds,
  }),
  CurrentAccount: z.object({
    user: z.object({ id: z.uuid(), display_name: z.string(), avatar_url: z.url().nullish() }),
    account: z.object({ id: z.uuid() }),
    membership: z.object({ tier: nonempty }),
  }),
  ApiError: z.object({
    code: z.string().regex(/^HUA_[A-Z0-9]+_[A-Z0-9_]+$/), message: z.string(), retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
  Devices: page(deviceInfoSchema.strip().extend({ last_active_at: z.iso.datetime() })),
  LoginForm: loginFormSchema,
  AuthorizeForm: authorizeFormSchema,
  SendSmsCode: z.strictObject({
    phone: nonempty, purpose: z.enum(['login', 'register']), captcha: nonempty,
  }),
  SmsChallenge: z.object({ challenge_id: z.uuid(), expires_at: z.iso.datetime() }),
  VerifySms: smsVerification.describe('Registration requires confirm_registration=true for the issued challenge.'),
  BrowserIdentity: z.object({ user_id: z.uuid() }),
}

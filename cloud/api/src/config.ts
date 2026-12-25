import { z } from 'zod'
import { assertAlertWebhookUrl, type AlertChannelConfig } from './ops/alerts.ts'

/** `{"active":"2","keys":{"1":"<base64>","2":"<base64>"}}`. Each key is 32 bytes. */
export const secretKeys = z.string().transform((text, context) => {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    // The parser quotes its input, which holds key material.
    context.addIssue({ code: 'custom', message: 'Invalid JSON' })
    return z.NEVER
  }
}).pipe(z.strictObject({
  active: z.string().min(1),
  keys: z.record(z.string().min(1), z.base64().transform(key => Buffer.from(key, 'base64')).refine(key => key.length === 32)),
})).refine(({ active, keys }) => Object.hasOwn(keys, active))

const configSchema = z.object({
  HUA_CLOUD_ENV: z.literal('development'),
  HUA_CLOUD_DATABASE_URL: z.string().min(1),
  HUA_CLOUD_REDIS_URL: z.string().min(1),
  HUA_CLOUD_JWT_SECRET: z.string().min(32),
  HUA_CLOUD_PUBLIC_URL: z.string().url(),
  HUA_CLOUD_PAYMENT_KEYS: secretKeys.optional(),
  HUA_CLOUD_ENTITLEMENT_KEYS: secretKeys.optional(),
  HUA_CLOUD_ALERT_CHANNEL: z.enum(['log', 'webhook']).optional(),
  HUA_CLOUD_ALERT_WEBHOOK_URL: z.string().url().optional(),
  HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: z.string().min(1).optional(),
  HUA_CLOUD_ISSUER: z.string().url().default('https://api.hua.local'),
  HUA_CLOUD_AUDIENCE: z.string().min(1).default('hua-desktop'),
})

const workerSchema = configSchema
  .pick({
    HUA_CLOUD_ENV: true,
    HUA_CLOUD_DATABASE_URL: true,
    HUA_CLOUD_PUBLIC_URL: true,
    HUA_CLOUD_ALERT_CHANNEL: true,
    HUA_CLOUD_ALERT_WEBHOOK_URL: true,
    HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: true,
  })
  .extend({ HUA_CLOUD_PAYMENT_KEYS: secretKeys })

function invalid(error: z.ZodError) {
  const keys = [...new Set(error.issues.map(issue => String(issue.path[0])))].join(', ')
  return new Error(`Invalid Cloud API configuration for: ${keys}`)
}

function publicOrigin(value: string) {
  const url = new URL(value)
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !localHttp) throw new Error('HUA_CLOUD_PUBLIC_URL must use HTTPS except on loopback')
  return url
}

/** Versioned AES-256 keys for a `SecretBox`. */
export interface SecretKeys {
  active: string
  keys: ReadonlyMap<string, Uint8Array>
}

/** Index parsed keys by version. */
export function toSecretKeys(value: z.infer<typeof secretKeys>): SecretKeys {
  return { active: value.active, keys: new Map(Object.entries(value.keys)) }
}

function parseAlertConfig(input: {
  HUA_CLOUD_ALERT_CHANNEL?: 'log' | 'webhook' | undefined
  HUA_CLOUD_ALERT_WEBHOOK_URL?: string | undefined
  HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN?: string | undefined
}): AlertChannelConfig {
  const {
    HUA_CLOUD_ALERT_CHANNEL: channel,
    HUA_CLOUD_ALERT_WEBHOOK_URL: webhookUrl,
    HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: bearerToken,
  } = input
  if (channel === 'log') {
    if (webhookUrl !== undefined || bearerToken !== undefined) {
      throw new Error('Invalid Cloud API configuration for: HUA_CLOUD_ALERT_CHANNEL')
    }
    return { kind: 'log' }
  }
  if (channel === 'webhook' || webhookUrl !== undefined || bearerToken !== undefined) {
    if (!webhookUrl) throw new Error('Invalid Cloud API configuration for: HUA_CLOUD_ALERT_WEBHOOK_URL')
    return {
      kind: 'webhook',
      url: assertAlertWebhookUrl(webhookUrl),
      ...(bearerToken !== undefined && { bearerToken }),
    }
  }
  return { kind: 'log' }
}

/**
 * Reads the keys that seal entitlement signing keys, for scripts that need no other setting.
 * @param env Process environment.
 * @returns Parsed keys. Throws without quoting the value when it is missing or invalid.
 */
export function loadEntitlementKeys(env: Record<string, string | undefined> = process.env): SecretKeys {
  const keys = secretKeys.safeParse(env.HUA_CLOUD_ENTITLEMENT_KEYS).data
  if (!keys) throw new Error('Invalid Cloud API configuration for: HUA_CLOUD_ENTITLEMENT_KEYS')
  return toSecretKeys(keys)
}

/**
 * Validates the settings of the background worker, which serves no requests and issues no sessions.
 * @param env Process environment.
 * @returns Parsed settings. Throws without quoting values when one is missing or invalid.
 */
export function loadWorkerConfig(env: Record<string, string | undefined> = process.env) {
  const parsed = workerSchema.safeParse(env)
  if (!parsed.success) throw invalid(parsed.error)
  const { HUA_CLOUD_DATABASE_URL, HUA_CLOUD_PUBLIC_URL, HUA_CLOUD_PAYMENT_KEYS } = parsed.data
  return {
    databaseUrl: HUA_CLOUD_DATABASE_URL,
    publicBaseUrl: publicOrigin(HUA_CLOUD_PUBLIC_URL).origin,
    paymentKeys: toSecretKeys(HUA_CLOUD_PAYMENT_KEYS),
    alerts: parseAlertConfig(parsed.data),
  }
}

export interface ApiConfig {
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly jwtSecret: Uint8Array
  readonly publicBaseUrl: string
  /** Decrypts stored payment channel configuration. Orders stay unmounted without it. */
  readonly paymentKeys: SecretKeys | undefined
  /** Decrypts entitlement signing keys. `GET /v1/entitlements` stays unmounted without it. */
  readonly entitlementKeys: SecretKeys | undefined
  readonly alerts: AlertChannelConfig
  readonly issuer: string
  readonly audience: string
  readonly cookieSecure: boolean
}

/** Validates cloud endpoint settings sourced from the role environment file. */
export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const parsed = configSchema.safeParse(env)
  if (!parsed.success) throw invalid(parsed.error)
  const publicUrl = publicOrigin(parsed.data.HUA_CLOUD_PUBLIC_URL)
  const { HUA_CLOUD_PAYMENT_KEYS, HUA_CLOUD_ENTITLEMENT_KEYS } = parsed.data
  return {
    databaseUrl: parsed.data.HUA_CLOUD_DATABASE_URL,
    redisUrl: parsed.data.HUA_CLOUD_REDIS_URL,
    jwtSecret: new TextEncoder().encode(parsed.data.HUA_CLOUD_JWT_SECRET),
    publicBaseUrl: publicUrl.origin,
    paymentKeys: HUA_CLOUD_PAYMENT_KEYS && toSecretKeys(HUA_CLOUD_PAYMENT_KEYS),
    entitlementKeys: HUA_CLOUD_ENTITLEMENT_KEYS && toSecretKeys(HUA_CLOUD_ENTITLEMENT_KEYS),
    alerts: parseAlertConfig(parsed.data),
    issuer: parsed.data.HUA_CLOUD_ISSUER,
    audience: parsed.data.HUA_CLOUD_AUDIENCE,
    cookieSecure: publicUrl.protocol === 'https:',
  }
}

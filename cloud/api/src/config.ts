import type { BlockList } from 'node:net'
import postgres from 'postgres'
import { createClient } from 'redis'
import { z } from 'zod'
import { parseTrustedProxies } from './client-ip.ts'
import { cloudEnvironment, ConfigError, deploymentViolations, type CloudEnvironment } from './environment.ts'
import { assertAlertWebhookUrl, type AlertChannelConfig } from './ops/alerts.ts'

const secretJson = z.string().transform((text, context) => {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    // The parser quotes its input, which holds key material.
    context.addIssue({ code: 'custom', message: 'Invalid JSON' })
    return z.NEVER
  }
})

const smsConfig = secretJson.pipe(z.strictObject({
  provider: z.literal('aliyun'),
  region: z.enum(['cn-hangzhou', 'cn-shanghai']),
  accessKeyId: z.string().regex(/^[A-Za-z0-9]+$/),
  accessKeySecret: z.string().trim().min(1),
  signName: z.string().trim().min(1),
  templateCode: z.string().regex(/^SMS_[0-9]+$/),
  secret: z.base64().transform(value => Buffer.from(value, 'base64')).refine(key => key.length === 32),
}))

/** `{"active":"2","keys":{"1":"<base64>","2":"<base64>"}}`. Each key is 32 bytes. */
export const secretKeys = secretJson.pipe(z.strictObject({
  active: z.string().min(1),
  keys: z.record(z.string().min(1), z.base64().transform(key => Buffer.from(key, 'base64')).refine(key => key.length === 32)),
})).refine(({ active, keys }) => Object.hasOwn(keys, active))

/** Whether a client can be built from a connection string. Neither client connects before it is used. */
function isAccepted(open: () => unknown): boolean {
  try {
    open()
    return true
  } catch (error) {
    // The message can quote the value, which holds a password.
    if (error instanceof Error) return false
    throw error
  }
}

const configSchema = z.object({
  HUA_CLOUD_ENV: cloudEnvironment,
  HUA_CLOUD_DATABASE_URL: z.string().min(1).refine(url => isAccepted(() => postgres(url))),
  HUA_CLOUD_REDIS_URL: z.string().min(1).refine(url => isAccepted(() => createClient({ url }))),
  HUA_CLOUD_JWT_SECRET: z.string().min(32),
  HUA_CLOUD_PUBLIC_URL: z.string().url(),
  HUA_CLOUD_SMS: smsConfig.optional(),
  HUA_CLOUD_PAYMENT_KEYS: secretKeys.optional(),
  HUA_CLOUD_ENTITLEMENT_KEYS: secretKeys.optional(),
  HUA_CLOUD_ALERT_CHANNEL: z.enum(['log', 'webhook']).optional(),
  HUA_CLOUD_ALERT_WEBHOOK_URL: z.string().url().optional(),
  HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: z.string().min(1).optional(),
  HUA_CLOUD_ISSUER: z.string().url().default('https://api.hua.local'),
  HUA_CLOUD_AUDIENCE: z.string().min(1).default('hua-desktop'),
  HUA_CLOUD_TRUSTED_PROXIES: z.string().default('').transform((text, context) => {
    const trusted = parseTrustedProxies(text)
    if (trusted) return trusted
    context.addIssue({ code: 'custom', message: 'Invalid proxy list' })
    return z.NEVER
  }),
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
  .extend({
    HUA_CLOUD_PAYMENT_KEYS: secretKeys,
    HUA_CLOUD_HOLD_REVIEW_MS: z.coerce.number().int().positive().max(86_400_000).default(86_400_000),
  })

/** The URL when it is HTTPS, or HTTP on loopback. */
function publicOrigin(value: string | undefined): URL | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined
  const url = new URL(value)
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return url.protocol === 'https:' || localHttp ? url : undefined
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

function parseAlertConfig(env: Record<string, string | undefined>): AlertChannelConfig {
  const {
    HUA_CLOUD_ALERT_CHANNEL: channel,
    HUA_CLOUD_ALERT_WEBHOOK_URL: webhookUrl,
    HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: bearerToken,
  } = env
  if (channel === 'log') {
    if (webhookUrl !== undefined || bearerToken !== undefined) {
      throw new ConfigError('Cloud API', ['HUA_CLOUD_ALERT_CHANNEL'])
    }
    return { kind: 'log' }
  }
  if (channel === 'webhook' || webhookUrl !== undefined || bearerToken !== undefined) {
    const invalidUrl = new ConfigError('Cloud API', ['HUA_CLOUD_ALERT_WEBHOOK_URL'])
    if (!webhookUrl) throw invalidUrl
    let url: string
    try {
      url = assertAlertWebhookUrl(webhookUrl)
    } catch (error) {
      if (error instanceof Error) throw invalidUrl
      throw error
    }
    return { kind: 'webhook', url, ...(bearerToken !== undefined && { bearerToken }) }
  }
  return { kind: 'log' }
}

/** Collects every invalid variable before throwing, so one deployment attempt reports all of them. */
function readSettings<Schema extends z.ZodObject>(schema: Schema, env: Record<string, string | undefined>) {
  const parsed = schema.safeParse(env)
  const invalid = parsed.success ? [] : parsed.error.issues.map(issue => String(issue.path[0]))
  invalid.push(...deploymentViolations(env, Object.keys(schema.shape)))
  const publicUrl = publicOrigin(env.HUA_CLOUD_PUBLIC_URL)
  if (!publicUrl) invalid.push('HUA_CLOUD_PUBLIC_URL')
  let alerts: AlertChannelConfig | undefined
  try {
    alerts = parseAlertConfig(env)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    invalid.push(...error.variables)
  }
  if (!parsed.success || !publicUrl || !alerts || invalid.length) throw new ConfigError('Cloud API', invalid)
  return { data: parsed.data, publicUrl, alerts }
}

/** Catalog and routing operators do not need the worker's payment keys. */
export function loadOpsDatabaseUrl(env = process.env) {
  const schema = configSchema.pick({ HUA_CLOUD_ENV: true, HUA_CLOUD_DATABASE_URL: true })
  const parsed = schema.safeParse(env)
  const invalid = deploymentViolations(env, Object.keys(schema.shape))
  if (!parsed.success || invalid.length) {
    throw new ConfigError('Cloud operations', [...invalid, ...(parsed.error?.issues.map(issue => String(issue.path[0])) ?? [])])
  }
  return parsed.data.HUA_CLOUD_DATABASE_URL
}

/**
 * Reads the keys that seal entitlement signing keys, for scripts that need no other setting.
 * @param env Process environment.
 * @returns Parsed keys. Throws without quoting the value when it is missing or invalid.
 */
export function loadEntitlementKeys(env: Record<string, string | undefined> = process.env): SecretKeys {
  const keys = secretKeys.safeParse(env.HUA_CLOUD_ENTITLEMENT_KEYS).data
  if (!keys) throw new ConfigError('Cloud API', ['HUA_CLOUD_ENTITLEMENT_KEYS'])
  return toSecretKeys(keys)
}

/**
 * Validates the settings of the background worker, which serves no requests and issues no sessions.
 * @param env Process environment.
 * @returns Parsed settings. Throws a {@link ConfigError} naming every missing or invalid variable.
 */
export function loadWorkerConfig(env: Record<string, string | undefined> = process.env) {
  const { data, publicUrl, alerts } = readSettings(workerSchema, env)
  return {
    environment: data.HUA_CLOUD_ENV,
    databaseUrl: data.HUA_CLOUD_DATABASE_URL,
    publicBaseUrl: publicUrl.origin,
    paymentKeys: toSecretKeys(data.HUA_CLOUD_PAYMENT_KEYS),
    holdReviewMs: data.HUA_CLOUD_HOLD_REVIEW_MS,
    alerts,
  }
}

export interface ApiConfig {
  readonly environment: CloudEnvironment
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly jwtSecret: Uint8Array
  readonly sms: z.infer<typeof smsConfig> | undefined
  readonly publicBaseUrl: string
  /** Decrypts stored payment channel configuration. Orders stay unmounted without it. */
  readonly paymentKeys: SecretKeys | undefined
  /** Decrypts entitlement signing keys. `GET /v1/entitlements` stays unmounted without it. */
  readonly entitlementKeys: SecretKeys | undefined
  readonly alerts: AlertChannelConfig
  readonly issuer: string
  readonly audience: string
  readonly cookieSecure: boolean
  /** Reverse proxies whose `X-Forwarded-For` names the client. */
  readonly trustedProxies: BlockList
}

/**
 * Validates cloud endpoint settings sourced from the role environment file.
 * @param env Process environment.
 * @returns Parsed settings. Throws a {@link ConfigError} naming every missing or invalid variable.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const { data, publicUrl, alerts } = readSettings(configSchema, env)
  const { HUA_CLOUD_PAYMENT_KEYS, HUA_CLOUD_ENTITLEMENT_KEYS } = data
  return {
    environment: data.HUA_CLOUD_ENV,
    databaseUrl: data.HUA_CLOUD_DATABASE_URL,
    redisUrl: data.HUA_CLOUD_REDIS_URL,
    sms: data.HUA_CLOUD_SMS,
    jwtSecret: new TextEncoder().encode(data.HUA_CLOUD_JWT_SECRET),
    publicBaseUrl: publicUrl.origin,
    paymentKeys: HUA_CLOUD_PAYMENT_KEYS && toSecretKeys(HUA_CLOUD_PAYMENT_KEYS),
    entitlementKeys: HUA_CLOUD_ENTITLEMENT_KEYS && toSecretKeys(HUA_CLOUD_ENTITLEMENT_KEYS),
    alerts,
    issuer: data.HUA_CLOUD_ISSUER,
    audience: data.HUA_CLOUD_AUDIENCE,
    cookieSecure: publicUrl.protocol === 'https:',
    trustedProxies: data.HUA_CLOUD_TRUSTED_PROXIES,
  }
}

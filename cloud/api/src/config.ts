import { z } from 'zod'

const configSchema = z.object({
  HUA_CLOUD_ENV: z.literal('development'),
  HUA_CLOUD_DATABASE_URL: z.string().min(1),
  HUA_CLOUD_REDIS_URL: z.string().min(1),
  HUA_CLOUD_JWT_SECRET: z.string().min(32),
  HUA_CLOUD_PUBLIC_URL: z.string().url(),
  HUA_CLOUD_ISSUER: z.string().url().default('https://api.hua.local'),
  HUA_CLOUD_AUDIENCE: z.string().min(1).default('hua-desktop'),
})

export interface ApiConfig {
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly jwtSecret: Uint8Array
  readonly publicBaseUrl: string
  readonly issuer: string
  readonly audience: string
  readonly cookieSecure: boolean
}

/** Validates cloud endpoint settings sourced from the role environment file. */
export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const parsed = configSchema.safeParse(env)
  if (!parsed.success) {
    const keys = parsed.error.issues.map(issue => issue.path.join('.')).join(', ')
    throw new Error(`Invalid Cloud API configuration for: ${keys}`)
  }
  const publicUrl = new URL(parsed.data.HUA_CLOUD_PUBLIC_URL)
  const localHttp = publicUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname)
  if (publicUrl.protocol !== 'https:' && !localHttp) {
    throw new Error('HUA_CLOUD_PUBLIC_URL must use HTTPS except on loopback')
  }
  return {
    databaseUrl: parsed.data.HUA_CLOUD_DATABASE_URL,
    redisUrl: parsed.data.HUA_CLOUD_REDIS_URL,
    jwtSecret: new TextEncoder().encode(parsed.data.HUA_CLOUD_JWT_SECRET),
    publicBaseUrl: publicUrl.origin,
    issuer: parsed.data.HUA_CLOUD_ISSUER,
    audience: parsed.data.HUA_CLOUD_AUDIENCE,
    cookieSecure: publicUrl.protocol === 'https:',
  }
}

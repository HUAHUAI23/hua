import { z } from 'zod'
import { loadConfig, secretKeys, toSecretKeys, type ApiConfig } from '../../api/src/config.ts'
import { ConfigError } from '../../api/src/environment.ts'
import type { AdmissionConfig } from './admission/redis.ts'
import type { LlmBilling } from './billing/limits.ts'
import type { StreamLimits } from './llm/stream.ts'

const count = z.int().positive()
const rule = (limit: number) => z.strictObject({ limit: count, window_ms: count }).prefault({ limit, window_ms: 60_000 })

/** Below the idle timeout of the listener, which would otherwise cut a waiting call off. */
const wait = count.max(240_000)

const llm = z.strictObject({
  provider: z.string().min(1),
  context_tokens: count,
  overhead_tokens: z.int().nonnegative(),
  /** Tiers that may call the model, with their priority in the queue. Higher goes first. */
  tiers: z.record(z.string().min(1), z.int()),
  images: z.strictObject({
    tokens_per_image: count, max_images: count, max_edge: count, max_bytes: count,
  }).optional(),
})

/** Contents of `HUA_CLOUD_GATEWAY_CONFIG`. Only `llm` is required. */
const gatewaySchema = z.strictObject({
  llm: z.record(z.string().min(1), llm),
  /** Calls served at once by all instances together. */
  concurrency: count.default(200),
  /** Calls sent at once to one provider channel. */
  channel_concurrency: count.default(50),
  delivery: z.strictObject({
    concurrency: count.default(2), max_bytes: count.default(134_217_728),
  }).prefault({}),
  queue: z.strictObject({ max_waiters: count, max_wait_ms: count }).prefault({ max_waiters: 200, max_wait_ms: 10_000 }),
  rate_limits: z.strictObject({ account: rule(60), device: rule(60), ip: rule(600) }).prefault({}),
  /** Oldest accepted idempotency key. A year at most, so that call records outlive every accepted key. */
  retry_window_ms: count.max(365 * 86_400_000).default(86_400_000),
  stream: z.strictObject({
    first_chunk_ms: wait.default(120_000), idle_ms: wait.default(120_000),
    total_ms: count.default(1_800_000), drain_ms: count.default(30_000),
  }).prefault({}),
})

const json = z.string().transform((text, context) => {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    // The parser quotes its input. The caller names the variable instead.
    context.addIssue({ code: 'custom', message: 'Invalid JSON' })
    return z.NEVER
  }
})

/** Price limits of one chat model and the tiers admitted to it. */
export type GatewayModel = LlmBilling & {
  /** Queue priority by tier. A tier that is not listed cannot call the model. */
  readonly tiers: ReadonlyMap<string, number>
}

/**
 * Validates the gateway settings. Sessions are verified with the same database, Redis and JWT settings as the API.
 * @param env Process environment.
 * @returns Parsed settings. Throws naming every invalid variable, or field of the JSON document, without quoting values.
 */
export function loadGatewayConfig(env: Record<string, string | undefined> = process.env) {
  const invalid: string[] = []
  let api: ApiConfig | undefined
  try {
    api = loadConfig(env)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    invalid.push(...error.variables)
  }
  const keys = secretKeys.safeParse(env.HUA_CLOUD_CHANNEL_KEYS)
  if (!keys.success) invalid.push('HUA_CLOUD_CHANNEL_KEYS')
  const parsed = json.pipe(gatewaySchema).safeParse(env.HUA_CLOUD_GATEWAY_CONFIG)
  if (!parsed.success) {
    invalid.push(...parsed.error.issues.map(({ path }) => ['HUA_CLOUD_GATEWAY_CONFIG', ...path].join('.')))
  }
  if (!api || !keys.success || !parsed.success) throw new ConfigError('Cloud gateway', invalid)
  const { llm, queue, rate_limits, stream, ...rest } = parsed.data
  const limit = ({ limit, window_ms }: { limit: number; window_ms: number }) => ({ limit, windowMs: window_ms })
  return {
    api,
    delivery: { concurrency: rest.delivery.concurrency, maxBytes: rest.delivery.max_bytes },
    channelKeys: toSecretKeys(keys.data),
    models: new Map(Object.entries(llm).map(([name, { provider, context_tokens, overhead_tokens, tiers, images }]): [string, GatewayModel] => [name, {
      provider, contextTokens: context_tokens, overheadTokens: overhead_tokens, tiers: new Map(Object.entries(tiers)),
      ...(images && { images: {
        tokensPerImage: images.tokens_per_image, maxImages: images.max_images,
        maxEdge: images.max_edge, maxBytes: images.max_bytes,
      } }),
    }])),
    channelConcurrency: rest.channel_concurrency,
    retryWindowMs: rest.retry_window_ms,
    admission: {
      rateLimits: { account: limit(rate_limits.account), device: limit(rate_limits.device), ip: limit(rate_limits.ip) },
      globalConcurrency: rest.concurrency,
      leaseTtlMs: 30_000,
      maxWaitMs: queue.max_wait_ms,
      pollIntervalMs: 200,
      maxWaiters: queue.max_waiters,
    } satisfies AdmissionConfig,
    stream: {
      leaseMs: 60_000, firstChunkMs: stream.first_chunk_ms, idleMs: stream.idle_ms,
      totalMs: stream.total_ms, drainMs: stream.drain_ms,
    } satisfies StreamLimits,
  }
}

import { AuthError } from './auth/errors.ts'

const RATE_LIMIT_SCRIPT = `
if ARGV[2] == 'check' then return { tonumber(redis.call('GET', KEYS[1]) or '0') + 1, redis.call('TTL', KEYS[1]) } end
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('TTL', KEYS[1]) }
`

export interface RateLimitResult {
  readonly allowed: boolean
  readonly retryAfterSeconds: number
}

/** Redis-backed fixed-window limiter used for authorization and password attempts. */
export interface RateLimiter {
  /** Checks the next attempt without counting it in check mode, otherwise increments atomically. */
  consume(key: string, limit: number, windowSeconds: number, mode?: 'check'): Promise<RateLimitResult>
}

type RedisEvalClient = {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>
}

/** Implements an atomic counter and expiry with one Redis script call. */
export class RedisRateLimiter implements RateLimiter {
  readonly #client: RedisEvalClient

  constructor(client: RedisEvalClient) {
    this.#client = client
  }

  async consume(key: string, limit: number, windowSeconds: number, mode?: 'check'): Promise<RateLimitResult> {
    try {
      const result = await this.#client.eval(RATE_LIMIT_SCRIPT, {
        keys: [key],
        arguments: [String(windowSeconds), mode ?? 'increment'],
      })
      if (!Array.isArray(result) || result.length !== 2) throw new Error('Unexpected Redis rate limit result')
      const count = Number(result[0])
      const retryAfterSeconds = Math.max(1, Number(result[1]))
      if (!Number.isSafeInteger(count) || !Number.isSafeInteger(retryAfterSeconds)) {
        throw new Error('Invalid Redis rate limit counters')
      }
      return { allowed: count <= limit, retryAfterSeconds }
    } catch (error) {
      if (error instanceof Error) {
        throw new AuthError('HUA_AUTH_RATE_LIMIT_UNAVAILABLE', 503, 'Authentication is temporarily unavailable', true)
      }
      throw new AuthError('HUA_AUTH_RATE_LIMIT_UNAVAILABLE', 503, 'Authentication is temporarily unavailable', true)
    }
  }
}

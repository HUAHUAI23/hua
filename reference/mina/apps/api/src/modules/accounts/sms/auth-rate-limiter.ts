import { createHash } from 'node:crypto'
import type { RequestClientContext } from '../../../lib/http/request-client'
import { HttpError } from '../../../lib/http/http-error'
import type { AuthRateLimit, SmsRepository } from './sms.repository'

export const rateLimitIdentity = (value: string) => createHash('sha256').update(value).digest('hex')

export class AuthRateLimiter {
  constructor(private readonly repository: SmsRepository, private readonly now = () => new Date()) {}

  async enforce(limits: AuthRateLimit[]) {
    // Earlier limits are intentionally retained when a later dimension rejects the request.
    for (const limit of limits) {
      const result = await this.repository.consumeRateLimit(limit, this.now())
      if (!result.allowed) {
        throw new HttpError(429, 'AUTH_RATE_LIMITED', {
          fallbackMessage: 'Too many attempts. Please try again later.',
          params: { retryAfterSeconds: result.retryAfterSeconds },
        })
      }
    }
  }

  async passwordAttempt(identifier: string, client: RequestClientContext) {
    await this.enforce([
      { key: `password:ip:${rateLimitIdentity(client.ipAddress ?? 'unknown')}`, limit: 50, windowSeconds: 900 },
      { key: `password:identifier:${rateLimitIdentity(identifier.trim().toLowerCase())}`, limit: 10, windowSeconds: 900 },
    ])
  }

  /** Anonymous invitation-code lookups: generous for a person typing, useless for enumeration. */
  async inviteLookup(client: RequestClientContext) {
    await this.enforce([{ key: `invite:lookup:ip:${rateLimitIdentity(client.ipAddress ?? 'unknown')}`, limit: 30, windowSeconds: 600 }])
  }

  async request(client: RequestClientContext) {
    await this.enforce([{ key: `auth:request:${rateLimitIdentity(client.ipAddress ?? 'unknown')}`, limit: 120, windowSeconds: 60 }])
  }
}

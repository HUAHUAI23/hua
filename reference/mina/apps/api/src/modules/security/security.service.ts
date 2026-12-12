import type { AuthPolicySource } from './auth-policy.service'
import { HttpError } from '../../lib/http/http-error'
import type { RequestClientContext } from '../../lib/http/request-client'
import type { AuthEventKind, SecurityRepository } from './security.repository'

export interface AuthLockoutConfig {
  durationMinutes: number
  enabled: boolean
  threshold: number
  windowMinutes: number
}

export interface RegistrationIpRateLimitConfig {
  blockMinutes: number
  limit: number
  windowMinutes: number
}

export interface SecurityServiceConfig {
  authLockout: AuthLockoutConfig
  registrationIpRateLimit: RegistrationIpRateLimitConfig
}

export interface AuthEventRecordInput extends RequestClientContext {
  accountId?: string
  identifier?: string
  kind: AuthEventKind
  metadata?: Record<string, unknown>
  userId?: string
}

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const minutesToMs = (minutes: number): number => minutes * 60 * 1000

export class SecurityService {
  constructor(
    private readonly repository: SecurityRepository,
    private readonly config: SecurityServiceConfig,
    private readonly policy?: AuthPolicySource,
  ) {}

  async getAuthLockoutConfig(): Promise<AuthLockoutConfig> {
    return (await this.policy?.get())?.passwordLockout ?? this.config.authLockout
  }

  async assertRegistrationAllowed(client: RequestClientContext): Promise<void> {
    const config = (await this.policy?.get())?.registrationIp ?? this.config.registrationIpRateLimit
    const ipAddress = client.ipAddress
    if (!ipAddress) {
      return
    }
    const now = new Date()
    const nowIso = now.toISOString()
    const block = await this.repository.findActiveRegistrationIpBlock(ipAddress, nowIso)
    if (block) {
      await this.recordAuthEvent({
        ...client,
        kind: 'register_blocked',
        metadata: { blockedUntil: block.blockedUntil, reason: block.reason },
      })
      throw new HttpError(429, 'REGISTRATION_IP_BLOCKED', {
        fallbackMessage: 'Registration from this network is temporarily blocked.',
        messageKey: 'api_error_registration_ip_blocked',
        params: { blockedUntil: block.blockedUntil },
      })
    }

    const sinceIso = new Date(now.getTime() - minutesToMs(config.windowMinutes)).toISOString()
    const count = await this.repository.countRegistrationAttemptsByIp(ipAddress, sinceIso)
    if (count > config.limit) {
      const blockedUntil = new Date(now.getTime() + minutesToMs(config.blockMinutes)).toISOString()
      await this.repository.upsertRegistrationIpBlock({
        blockedUntil,
        ipAddress,
        reason: 'registration_rate_limit',
        timestamp: nowIso,
      })
      await this.recordAuthEvent({
        ...client,
        kind: 'ip_blocked',
        metadata: {
          blockedUntil,
          limit: config.limit,
          windowMinutes: config.windowMinutes,
        },
      })
      throw new HttpError(429, 'REGISTRATION_RATE_LIMITED', {
        fallbackMessage: 'Too many registrations from this network.',
        messageKey: 'api_error_registration_rate_limited',
        params: { blockedUntil },
      })
    }
  }

  async recordAuthEvent(input: AuthEventRecordInput): Promise<void> {
    await this.repository.createAuthEvent({
      ...input,
      id: createId('auth_event'),
      timestamp: new Date().toISOString(),
    })
  }
}

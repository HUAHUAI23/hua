import type { AuthPolicySource } from '../../security/auth-policy.service'
import { createHmac, randomInt } from 'node:crypto'
import type { SendSmsCodeInput, SendSmsCodeResponse, SmsLoginInput, SmsPurpose } from '@mina/contracts/modules/accounts'
import { SendSmsCodeSchema, SmsLoginSchema } from '@mina/contracts/modules/accounts'
import { HttpError } from '../../../lib/http/http-error'
import type { RequestClientContext } from '../../../lib/http/request-client'
import { AuthRateLimiter, rateLimitIdentity } from './auth-rate-limiter'
import type { SmsRepository } from './sms.repository'
import { SmsProviderError, smsErrorDetails, type SmsDiagnosticLogger } from './sms-diagnostics'

export interface SmsSender { send(phone: string, code: string): Promise<void> }
export interface SmsCaptchaVerifier { verify(captchaVerifyParam: string, client?: RequestClientContext): Promise<boolean> }
type VerificationPurpose = SmsPurpose | 'bind' | 'password_setup'
export interface SmsConfig {
  secret: string
  ttlSeconds: number
  cooldownSeconds: number
  maxAttempts: number
  phoneHourlyLimit: number
  phoneDailyLimit: number
  ipHourlyLimit: number
  ipDailyLimit: number
  globalDailyLimit: number
}

export class SmsService {
  private readonly limiter: AuthRateLimiter
  private lastCleanup = 0
  constructor(
    private readonly repository: SmsRepository,
    private readonly sender: SmsSender,
    private readonly config: SmsConfig,
    private readonly captcha?: SmsCaptchaVerifier,
    private readonly now = () => new Date(),
    private readonly logger?: SmsDiagnosticLogger,
    private readonly policy?: AuthPolicySource,
  ) {
    if (config.secret.length < 32) throw new Error('SMS requires a secret of at least 32 characters.')
    this.limiter = new AuthRateLimiter(repository, now)
  }

  private digest(...parts: string[]) {
    return createHmac('sha256', this.config.secret).update(JSON.stringify(parts)).digest('hex')
  }

  async sendCode(raw: Omit<SendSmsCodeInput, 'purpose'> & { purpose: VerificationPurpose }, client: RequestClientContext, bindingUserId = ''): Promise<SendSmsCodeResponse> {
    const input = { ...SendSmsCodeSchema.omit({ purpose: true }).parse(raw), purpose: raw.purpose }
    if ((input.purpose === 'bind' || input.purpose === 'password_setup') && !bindingUserId) throw new Error('Account verification requires an authenticated user.')
    const policy = await this.policy?.get()
    const config = policy?.sms ?? this.config
    const now = this.now()
    const ip = rateLimitIdentity(client.ipAddress ?? 'unknown')
    const phone = this.digest('phone', input.phone)
    await this.limiter.enforce([{ key: `sms:request:${ip}`, limit: 20, windowSeconds: 600 }])
    if (this.captcha && (!policy || policy.captchaProvider !== 'off')) {
      if (!input.captchaVerifyParam || !(await this.captcha.verify(input.captchaVerifyParam, client))) {
        throw new HttpError(400, 'SMS_CAPTCHA_INVALID', 'Please complete the security verification again.')
      }
      // Also reject replay locally even if the external verifier accepts a token more than once.
      await this.limiter.enforce([{ key: `sms:captcha:${this.digest(input.captchaVerifyParam)}`, limit: 1, windowSeconds: 1200 }])
    }
    await this.limiter.enforce([
      { key: `sms:ip:hour:${ip}`, limit: config.ipHourlyLimit, windowSeconds: 3600 },
      { key: `sms:ip:day:${ip}`, limit: config.ipDailyLimit, windowSeconds: 86400 },
      // All purposes share phone quotas, so switching login/register cannot bypass cooldowns.
      { key: `sms:phone:cooldown:${phone}`, limit: 1, windowSeconds: config.cooldownSeconds },
      { key: `sms:phone:hour:${phone}`, limit: config.phoneHourlyLimit, windowSeconds: 3600 },
      { key: `sms:phone:day:${phone}`, limit: config.phoneDailyLimit, windowSeconds: 86400 },
      { key: 'sms:global:day', limit: config.globalDailyLimit, windowSeconds: 86400 },
    ])

    if (now.getTime() - this.lastCleanup > 600_000) {
      await this.repository.deleteExpired(now)
      this.lastCleanup = now.getTime()
    }
    const challengeId = crypto.randomUUID()
    const key = this.digest(input.purpose, input.phone, bindingUserId)
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0')
    await this.repository.saveChallenge({
      key, id: challengeId, codeHash: this.digest(key, challengeId, code),
      active: false, attemptsRemaining: config.maxAttempts,
      expiresAt: new Date(now.getTime() + config.ttlSeconds * 1000),
    })
    let stage = 'provider_send'
    try {
      await this.sender.send(input.phone, code)
      stage = 'activate_challenge'
      await this.repository.activateChallenge(key, challengeId)
    } catch (error) {
      this.logger?.error({
        event: 'sms_send_failed', stage, challengeId,
        ...(error instanceof SmsProviderError ? error.details : smsErrorDetails(error)),
      }, 'SMS delivery failed.')
      try {
        await this.repository.deleteChallenge(key, challengeId)
      } catch (cleanupError) {
        this.logger?.error({ event: 'sms_send_failed', stage: 'delete_challenge', challengeId, ...smsErrorDetails(cleanupError) }, 'Failed to clean up SMS challenge.')
      }
      // Retain quotas on timeout: the provider may already have sent and charged for the message.
      throw new HttpError(503, 'SMS_SEND_FAILED', 'SMS could not be sent. Please try again later.')
    }
    return {
      challengeId,
      expiresInSeconds: config.ttlSeconds,
      retryAfterSeconds: config.cooldownSeconds,
    }
  }

  async verifyCode(raw: SmsLoginInput, purpose: VerificationPurpose, client: RequestClientContext, bindingUserId = ''): Promise<void> {
    const input = SmsLoginSchema.parse(raw)
    await this.limiter.enforce([
      { key: `sms:verify:ip:${rateLimitIdentity(client.ipAddress ?? 'unknown')}`, limit: 30, windowSeconds: 600 },
      { key: `sms:verify:phone:${this.digest(input.phone)}`, limit: 15, windowSeconds: 600 },
    ])
    const key = this.digest(purpose, input.phone, bindingUserId)
    const valid = await this.repository.consumeChallenge({
      key, id: input.challengeId, codeHash: this.digest(key, input.challengeId, input.code), now: this.now(),
    })
    if (!valid) throw new HttpError(401, 'SMS_CODE_INVALID', 'The code is invalid or expired. Request a new code.')
  }
}

import { createHmac } from 'node:crypto'
import { AuthPolicySchema, UpdateAuthPolicySchema, type AuthPolicy, type AuthLimitStatus, type UpdateAuthPolicy } from '@mina/contracts/modules/admin'
import type { AuthConfig } from '@mina/contracts/modules/accounts'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { rateLimitIdentity } from '../accounts/sms/auth-rate-limiter'
import { normalizeClientIp } from '../../lib/http/request-client'
import { HttpError } from '../../lib/http/http-error'
import type { AuthControlUser, AuthPolicyRepository } from './auth-policy.repository'

export interface AuthPolicySource { get(): Promise<AuthPolicy> }
type Limit = { id: string; key: string; limit: number }
export class AuthPolicyService implements AuthPolicySource {
  constructor(
    private readonly repository: AuthPolicyRepository,
    private readonly defaults: AuthPolicy,
    readonly capabilities: { sms: boolean; altcha: boolean; aliyun: boolean },
    private readonly smsSecret: string,
    private readonly aliyunConfig?: AuthConfig['smsCaptcha'],
  ) { AuthPolicySchema.parse(defaults) }

  async get(): Promise<AuthPolicy> {
    return AuthPolicySchema.parse((await this.repository.readPolicy())?.policy ?? this.defaults)
  }

  /** The sign-in methods only; the accounts service adds what other modules contribute. */
  async publicConfig(): Promise<Omit<AuthConfig, 'invitationsEnabled'>> {
    const policy = await this.get()
    const { registrationEnabled, passwordLoginEnabled, passwordRegistrationEnabled, smsLoginEnabled, smsRegistrationEnabled } = policy
    const smsCaptcha = policy.captchaProvider === 'altcha'
      ? { provider: 'altcha' as const, challengeUrl: '/api/auth/captcha/challenge' }
      : policy.captchaProvider === 'aliyun' ? this.aliyunConfig : undefined
    // Persisted settings cannot advertise SMS if this deployment lacks the credentials.
    return { registrationEnabled, passwordLoginEnabled, passwordRegistrationEnabled,
      smsLoginEnabled: smsLoginEnabled && this.capabilities.sms,
      smsRegistrationEnabled: smsRegistrationEnabled && this.capabilities.sms,
      ...(smsCaptcha ? { smsCaptcha } : {}) }
  }

  async overview(actor: AuthActor) {
    assertAdmin(actor)
    const [record, recentChanges] = await Promise.all([this.repository.readPolicy(), this.repository.recentChanges()])
    const policy = AuthPolicySchema.parse(record?.policy ?? this.defaults)
    return { policy, revision: record?.revision ?? 0, updatedAt: record?.updatedAt ?? null,
      source: record ? 'database' as const : 'environment' as const, capabilities: this.capabilities,
      globalUsage: (await this.statuses([{ id: 'global_day', key: 'sms:global:day', limit: policy.sms.globalDailyLimit }]))[0]!, recentChanges }
  }

  async update(actor: AuthActor, raw: UpdateAuthPolicy) {
    assertAdmin(actor)
    const { policy, revision, reason } = UpdateAuthPolicySchema.parse(raw)
    if (!policy.passwordLoginEnabled && !(await this.requireUser(actor.userId)).phone) {
      throw new HttpError(409, 'AUTH_ADMIN_PHONE_REQUIRED', 'Bind a phone number to your administrator account before disabling password sign-in.')
    }
    if (((policy.smsLoginEnabled || policy.smsRegistrationEnabled) && !this.capabilities.sms) ||
      (policy.captchaProvider !== 'off' && !this.capabilities[policy.captchaProvider])) {
      throw new HttpError(400, 'AUTH_PROVIDER_NOT_CONFIGURED', 'The selected provider is not configured on the server.')
    }
    if (!await this.repository.savePolicy(policy, revision, { actorId: actor.userId, reason, action: 'auth_policy_updated' })) {
      throw new HttpError(409, 'AUTH_POLICY_CONFLICT', 'Settings changed. Refresh before saving again.')
    }
    return this.overview(actor)
  }

  private digest(...parts: string[]) { return createHmac('sha256', this.smsSecret).update(JSON.stringify(parts)).digest('hex') }

  private userLimits(user: AuthControlUser, policy: AuthPolicy): Limit[] {
    const phone = user.phone ? this.digest('phone', user.phone) : undefined
    return [
      ...(phone ? [
        { id: 'phone_cooldown', key: `sms:phone:cooldown:${phone}`, limit: 1 },
        { id: 'phone_hour', key: `sms:phone:hour:${phone}`, limit: policy.sms.phoneHourlyLimit },
        { id: 'phone_day', key: `sms:phone:day:${phone}`, limit: policy.sms.phoneDailyLimit },
        { id: 'phone_verify', key: `sms:verify:phone:${this.digest(user.phone!)}`, limit: 15 },
      ] : []),
      { id: 'password_bind', key: `password:identifier:${rateLimitIdentity(`phone-bind:${user.id}`)}`, limit: 10 },
      ...[user.username, user.email].filter((s): s is string => Boolean(s)).map((identifier, i) => ({
        id: i === 0 ? 'password_identifier' : 'password_email', key: `password:identifier:${rateLimitIdentity(identifier.trim().toLowerCase())}`, limit: 10,
      })),
    ]
  }

  private ipLimits(ip: string, policy: AuthPolicy): Limit[] {
    const hash = rateLimitIdentity(ip)
    return [
      { id: 'ip_auth', key: `auth:request:${hash}`, limit: 120 },
      { id: 'ip_sms_request', key: `sms:request:${hash}`, limit: 20 },
      { id: 'ip_hour', key: `sms:ip:hour:${hash}`, limit: policy.sms.ipHourlyLimit },
      { id: 'ip_day', key: `sms:ip:day:${hash}`, limit: policy.sms.ipDailyLimit },
      { id: 'ip_verify', key: `sms:verify:ip:${hash}`, limit: 30 },
      { id: 'ip_password', key: `password:ip:${hash}`, limit: 50 },
      { id: 'ip_captcha', key: `captcha:request:${hash}`, limit: 30 },
    ]
  }

  private async statuses(limits: Limit[]): Promise<AuthLimitStatus[]> {
    const rows = await this.repository.readLimits(limits.map(l => l.key), new Date())
    return limits.map(limit => {
      const row = rows.find(r => r.key === limit.key)
      return { id: limit.id, limit: limit.limit, count: row?.count ?? 0,
        expiresAt: row?.expiresAt ?? null, limited: (row?.count ?? 0) >= limit.limit }
    })
  }

  private async requireUser(id: string) {
    const user = await this.repository.findUser(id)
    if (!user) throw new HttpError(404, 'ADMIN_USER_NOT_FOUND', 'User not found.')
    return user
  }

  async user(actor: AuthActor, userId: string) {
    assertAdmin(actor)
    const [user, policy] = await Promise.all([this.requireUser(userId), this.get()])
    return { userId, phone: user.phone, passwordLockedUntil: user.passwordLockedUntil, failedLoginCount: user.failedLoginCount,
      limits: await this.statuses(this.userLimits(user, policy)), ips: user.ips }
  }

  async resetUser(actor: AuthActor, userId: string, input: { scope: 'phone' | 'password'; reason: string }) {
    assertAdmin(actor)
    const [user, policy] = await Promise.all([this.requireUser(userId), this.get()])
    const limits = this.userLimits(user, policy).filter(l => input.scope === 'phone' ? l.id.startsWith('phone_') : l.id.startsWith('password_'))
    await this.repository.reset(limits.map(l => l.key), { actorId: actor.userId, userId, reason: input.reason, action: `auth_reset_${input.scope}` }, input.scope === 'password' ? userId : undefined)
    return this.user(actor, userId)
  }

  async ip(actor: AuthActor, rawIp: string) {
    assertAdmin(actor)
    const ip = normalizeClientIp(rawIp)
    if (!ip) throw new HttpError(400, 'VALIDATION_FAILED', 'A valid IP address is required.')
    const policy = await this.get()
    const now = new Date()
    const status = await this.repository.readIp(ip, new Date(now.getTime() - policy.registrationIp.windowMinutes * 60000), now)
    return { ip, blockedUntil: status.blockedUntil, registrationAttempts: status.attempts,
      registrationLimit: policy.registrationIp.limit, limits: await this.statuses(this.ipLimits(ip, policy)) }
  }

  async resetIp(actor: AuthActor, rawIp: string, reason: string) {
    assertAdmin(actor)
    const ip = normalizeClientIp(rawIp)
    if (!ip) throw new HttpError(400, 'VALIDATION_FAILED', 'A valid IP address is required.')
    const limits = this.ipLimits(ip, await this.get())
    await this.repository.reset(limits.map(l => l.key), { actorId: actor.userId, ip, reason, action: 'auth_reset_ip' }, undefined, ip)
    return this.ip(actor, ip)
  }
}

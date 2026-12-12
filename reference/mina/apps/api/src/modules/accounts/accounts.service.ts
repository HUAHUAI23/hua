import { CreateAdminUserSchema, type CreateAdminUserInput } from '@mina/contracts/modules/admin'
import { assertAdmin, assertNotImpersonated } from './authorization'
import type { AuthPolicyService } from '../security/auth-policy.service'
import type { AltchaCaptchaService } from './sms/altcha-captcha'
import { AuthConfigSchema, BindPhoneSchema, SendPhoneBindingCodeSchema, SendSmsCodeSchema, SmsLoginSchema, SmsRegisterSchema, SmsPhoneSchema, SendPasswordSetupCodeSchema, SetInitialPasswordSchema, type SendPasswordSetupCodeInput, type SetInitialPasswordInput } from '@mina/contracts/modules/accounts'
import type {
  AuthConfig,
  SendPhoneBindingCodeInput,
  BindPhoneInput,
  AuthResponse,
  AuthSession,
  AuthUser,
  LoginInput,
  RegisterInput,
  User,
  SendSmsCodeInput,
  SmsLoginInput,
  SmsRegisterInput,
} from '@mina/contracts/modules/accounts'

import { HttpError } from '../../lib/http/http-error'
import type { RequestClientContext } from '../../lib/http/request-client'
import { appLogger } from '../../lib/logger/logger'
import type { SecurityService } from '../security/security.service'
import type { AuthActor } from './auth-context'
import type { AccountsRepository } from './accounts.repository'
import { hashPassword, verifyPassword } from './password'
import { createSessionToken, hashSessionToken } from './session-token'
import type { SmsService } from './sms/sms.service'
import type { AuthRateLimiter } from './sms/auth-rate-limiter'
import { DEFAULT_ACCOUNT_CREDIT_BALANCE } from './accounts.data'

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7
/**
 * A support session is deliberately short. An administrator answering a
 * question does not need a week inside someone else's account, and a link that
 * was forwarded or left open stops working the same afternoon.
 */
const IMPERSONATION_SESSION_TTL_MS = 1000 * 60 * 60

/**
 * The half of the support-link store this service needs: claim a link, then say
 * which session it opened. Issuing and revoking links live in the
 * administration console; redeeming one is a sign-in, so it lives here.
 */
export interface ImpersonationGrantStore {
  attachSession(grantId: string, sessionId: string): Promise<void>
  consumeGrant(tokenHash: string, nowIso: string): Promise<
    { createdByUserId: string; id: string; reason: string; targetUserId: string } | undefined
  >
}
type AccountHookLogger = Pick<typeof appLogger, 'error'>

const normalizeEmail = (email: string): string => email.trim().toLowerCase()

const normalizeUsername = (username: string): string => username.trim().toLowerCase()

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/**
 * The message a blocked user gets. A timed ban says when it lifts, because
 * "blocked, come back later" with no date is what turns a 24-hour suspension
 * into a support ticket.
 */
const accountBlocked = (user: User): HttpError =>
  user.blockedUntil
    ? new HttpError(403, 'ACCOUNT_BLOCKED', {
      fallbackMessage: `This account is blocked until ${user.blockedUntil}.`,
      messageKey: 'api_error_account_blocked_until',
      params: { until: user.blockedUntil },
    })
    : new HttpError(403, 'ACCOUNT_BLOCKED', {
      fallbackMessage: 'This account is blocked.',
      messageKey: 'api_error_account_blocked',
    })

export const toAuthUser = (user: User): AuthUser => ({
  ...(user.avatarUpdatedAt ? { avatarUpdatedAt: user.avatarUpdatedAt } : {}),
  createdAt: user.createdAt,
  displayName: user.displayName,
  email: user.email,
  phone: user.phone,
  id: user.id,
  preferredLocale: user.preferredLocale,
  preferredTheme: user.preferredTheme,
  role: user.role,
  updatedAt: user.updatedAt,
  username: user.username,
})

export interface AccountsServiceHooks {
  onAccountCreated?(accountId: string): Promise<void>
  onUserRegistered?(input: {
    accountId: string
    userId: string
    /** From the invitation link or the code field the person signed up with, unvalidated. */
    inviteCode?: string
    inviteChannel?: 'link' | 'code'
    /** The account was created with a verified phone number. */
    phoneVerified?: boolean
    client?: RequestClientContext
  }): Promise<void>
  /** A verified phone number was bound to an existing account. */
  onPhoneVerified?(input: { userId: string }): Promise<void>
  /** Read from memory on every auth config request: whether sign-up takes invitation codes. */
  invitationsEnabled?(): boolean
}

export class AccountsService {
  constructor(
    private readonly accountsRepository: AccountsRepository,
    private readonly hooks: AccountsServiceHooks = {},
    private readonly logger: AccountHookLogger = appLogger,
    private readonly securityService?: SecurityService,
    private readonly config: Partial<AuthConfig> = {},
    private readonly smsService?: SmsService,
    private readonly authRateLimiter?: AuthRateLimiter,
    private readonly policyService?: AuthPolicyService,
    private readonly altcha?: AltchaCaptchaService,
    private readonly impersonationGrants?: ImpersonationGrantStore,
  ) {}

  async getAuthConfig(): Promise<AuthConfig> {
    const config = AuthConfigSchema.parse({ registrationEnabled: true, ...(this.policyService ? await this.policyService.publicConfig() : this.config) })
    return {
      ...config,
      invitationsEnabled: this.hooks.invitationsEnabled?.() ?? false,
      registrationEnabled: config.registrationEnabled && (config.passwordRegistrationEnabled || config.smsRegistrationEnabled),
      passwordRegistrationEnabled: config.registrationEnabled && config.passwordRegistrationEnabled,
      smsRegistrationEnabled: config.registrationEnabled && config.smsRegistrationEnabled,
    }
  }

  async createCaptchaChallenge(client: RequestClientContext) {
    if (!this.altcha || (await this.getAuthConfig()).smsCaptcha?.provider !== 'altcha') {
      throw new HttpError(404, 'CAPTCHA_UNAVAILABLE', 'Security verification is unavailable.')
    }
    return this.altcha.create(client)
  }

  async assertAuthRequestAllowed(client: RequestClientContext) {
    await this.authRateLimiter?.request(client)
  }

  async login(input: LoginInput, client: RequestClientContext = {}): Promise<AuthResponse> {
    if (!(await this.getAuthConfig()).passwordLoginEnabled) {
      throw new HttpError(403, 'AUTH_METHOD_DISABLED', 'This authentication method is disabled.')
    }
    const identifier = input.identifier.trim()
    const phone = SmsPhoneSchema.safeParse(identifier)
    await this.authRateLimiter?.passwordAttempt(phone.success ? phone.data : identifier, client)
    const user = identifier.includes('@')
      ? await this.accountsRepository.findUserByEmail(normalizeEmail(identifier))
      : await this.accountsRepository.findUserByUsername(normalizeUsername(identifier))
        ?? (phone.success ? await this.accountsRepository.findUserByPhone(phone.data) : undefined)

    if (!user) {
      await this.securityService?.recordAuthEvent({
        ...client,
        identifier,
        kind: 'login_failure',
        metadata: { reason: 'unknown_identifier' },
      })
      throw new HttpError(401, 'INVALID_CREDENTIALS', {
        fallbackMessage: 'Invalid username or password.',
        messageKey: 'api_error_auth_invalid_credentials',
      })
    }

    const credential = await this.accountsRepository.findPasswordCredentialByUserId(user.id)
    const now = new Date()
    if (credential?.lockedUntil && Date.parse(credential.lockedUntil) > now.getTime()) {
      await this.securityService?.recordAuthEvent({
        ...client,
        identifier,
        kind: 'login_locked',
        metadata: { lockedUntil: credential.lockedUntil },
        userId: user.id,
      })
      throw new HttpError(423, 'ACCOUNT_LOCKED', {
        fallbackMessage: 'Account is temporarily locked.',
        messageKey: 'api_error_auth_invalid_credentials',
        params: { lockedUntil: credential.lockedUntil },
      })
    }
    if (!credential || !(await verifyPassword(input.password, credential.passwordHash))) {
      if (credential) {
        await this.recordLoginFailure(user.id, credential, client, identifier, now)
      } else {
        await this.securityService?.recordAuthEvent({
          ...client,
          identifier,
          kind: 'login_failure',
          metadata: { reason: 'missing_credential' },
          userId: user.id,
        })
      }
      throw new HttpError(401, 'INVALID_CREDENTIALS', {
        fallbackMessage: 'Invalid username or password.',
        messageKey: 'api_error_auth_invalid_credentials',
      })
    }

    await this.assertUserNotBlocked(user)
    await this.requireAccount(user.id)
    await this.accountsRepository.resetLoginFailures(user.id, now.toISOString())
    await this.securityService?.recordAuthEvent({
      ...client,
      identifier,
      kind: 'login_success',
      userId: user.id,
    })

    return {
      session: await this.createSession(user.id, client),
      user: toAuthUser(user),
    }
  }

  /**
   * A blocked user is cut off at the door: no new session, and every session it
   * already holds stops resolving. `restricted` deliberately still signs in —
   * the operation guard is what stops it spending, so an administrator can
   * restrict an account without locking the owner out of their own data.
   *
   * A ban with a deadline stops applying the instant it passes, whether or not
   * the release sweep has run. The row is put right here as well, because the
   * operation guard reads the stored account status rather than this check.
   */
  private async assertUserNotBlocked(user: User): Promise<void> {
    if (user.status !== 'blocked') {
      return
    }
    if (!user.blockedUntil || Date.parse(user.blockedUntil) > Date.now()) {
      throw accountBlocked(user)
    }
    await this.accountsRepository.releaseExpiredBlock(user.id, new Date().toISOString())
  }

  async getActorForSessionToken(token: string): Promise<AuthActor> {
    const { account, session, user } = await this.requireValidSession(token)
    return {
      accountId: account.id,
      ...(session.impersonatedByUserId ? { impersonatedByUserId: session.impersonatedByUserId } : {}),
      role: user.role,
      ...(user.aiProcessVisible ? { aiProcessVisible: true } : {}),
      userId: user.id,
    }
  }

  /**
   * Signs the holder of a support link in as the user it was issued for. The
   * token is the only credential, so it is single-use, short-lived and checked
   * against the same block gate an ordinary sign-in passes through — an
   * administrator cannot enter an account that has since been banned.
   */
  async redeemImpersonationLink(token: string, client: RequestClientContext = {}): Promise<AuthResponse> {
    await this.authRateLimiter?.request(client)
    const grant = await this.impersonationGrants?.consumeGrant(
      hashSessionToken(token),
      new Date().toISOString(),
    )
    if (!grant) {
      await this.securityService?.recordAuthEvent({
        ...client,
        kind: 'login_failure',
        metadata: { method: 'impersonation', reason: 'invalid_or_used_link' },
      })
      throw new HttpError(401, 'ADMIN_IMPERSONATION_LINK_INVALID', {
        fallbackMessage: 'This sign-in link is invalid, already used or expired.',
        messageKey: 'api_error_admin_impersonation_link_invalid',
      })
    }

    const user = await this.accountsRepository.findUserById(grant.targetUserId)
    if (!user) {
      throw new HttpError(404, 'ADMIN_USER_NOT_FOUND', {
        fallbackMessage: 'User not found.',
        messageKey: 'api_error_admin_user_not_found',
      })
    }
    await this.assertUserNotBlocked(user)
    await this.requireAccount(user.id)

    const session = await this.createSession(user.id, client, grant.createdByUserId)
    await this.impersonationGrants?.attachSession(grant.id, session.id)
    // Written against the entered account, so its own history shows who came in
    // and why, next to the user's real sign-ins.
    await this.securityService?.recordAuthEvent({
      ...client,
      kind: 'login_success',
      metadata: {
        actorUserId: grant.createdByUserId,
        grantId: grant.id,
        method: 'impersonation',
        reason: grant.reason,
        sessionId: session.id,
      },
      userId: user.id,
    })

    return { session, user: toAuthUser(user) }
  }

  /**
   * Resolve the current session for a still-valid token. Lets a client
   * that restored its token from local storage re-establish the
   * session cookie (which browser `<img>` and websocket requests rely
   * on) without a fresh password login.
   */
  async getCurrentSession(token: string | undefined): Promise<AuthResponse> {
    if (!token) {
      throw new HttpError(401, 'UNAUTHENTICATED', {
        fallbackMessage: 'Authentication is required.',
        messageKey: 'api_error_unauthenticated',
      })
    }
    const { session, user } = await this.requireValidSession(token)
    return {
      session: {
        expiresAt: session.expiresAt,
        id: session.id,
        ...(session.impersonatedByUserId ? { impersonatedByUserId: session.impersonatedByUserId } : {}),
        token,
        userId: session.userId,
      },
      user: toAuthUser(user),
    }
  }

  private async requireValidSession(token: string) {
    const context = await this.accountsRepository.findSessionContextByTokenHash(hashSessionToken(token))
    const session = context?.session
    if (!context || !session || session.revokedAt || Date.parse(session.expiresAt) <= Date.now()) {
      throw new HttpError(401, 'UNAUTHENTICATED', {
        fallbackMessage: 'Authentication is required.',
        messageKey: 'api_error_unauthenticated',
      })
    }

    const { user } = context
    await this.assertUserNotBlocked(user)
    if (!context.account) {
      throw new HttpError(409, 'ACCOUNT_NOT_INITIALIZED', {
        fallbackMessage: 'User account is not initialized.',
        messageKey: 'api_error_account_not_initialized',
      })
    }
    return { account: context.account, session, user }
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) {
      return
    }
    await this.accountsRepository.revokeSessionByTokenHash(hashSessionToken(token), new Date().toISOString(), 'logout')
  }

  async register(input: RegisterInput, client: RequestClientContext = {}): Promise<AuthResponse> {
    if (!(await this.getAuthConfig()).registrationEnabled) {
      throw new HttpError(403, 'REGISTRATION_DISABLED', {
        fallbackMessage: 'Registration is currently closed.',
        messageKey: 'api_error_registration_disabled',
      })
    }
    if (!(await this.getAuthConfig()).passwordRegistrationEnabled) {
      throw new HttpError(403, 'AUTH_METHOD_DISABLED', 'This authentication method is disabled.')
    }
    const email = normalizeEmail(input.email)
    const username = normalizeUsername(input.username)
    await this.securityService?.recordAuthEvent({
      ...client,
      identifier: email,
      kind: 'register_attempt',
      metadata: { username },
    })
    await this.securityService?.assertRegistrationAllowed(client)

    if (await this.accountsRepository.findUserByEmail(email)) {
      throw new HttpError(409, 'EMAIL_ALREADY_REGISTERED', {
        fallbackMessage: 'Email is already registered.',
        messageKey: 'api_error_email_already_registered',
      })
    }

    if (await this.accountsRepository.findUserByUsername(username)) {
      throw new HttpError(409, 'USERNAME_ALREADY_REGISTERED', {
        fallbackMessage: 'Username is already registered.',
        messageKey: 'api_error_username_already_registered',
      })
    }

    return this.createRegisteredUser({
      email,
      username,
      password: input.password,
      displayName: input.displayName,
      ...(input.inviteCode ? { inviteCode: input.inviteCode, ...(input.inviteChannel ? { inviteChannel: input.inviteChannel } : {}) } : {}),
    }, client)
  }

  private async requireSms(purpose: 'login' | 'register'): Promise<SmsService> {
    const config = await this.getAuthConfig()
    if (purpose === 'register' && !config.registrationEnabled) {
      throw new HttpError(403, 'REGISTRATION_DISABLED', 'Registration is currently closed.')
    }
    if (!(purpose === 'login' ? config.smsLoginEnabled : config.smsRegistrationEnabled)) {
      throw new HttpError(403, 'AUTH_METHOD_DISABLED', 'This authentication method is disabled.')
    }
    if (!this.smsService) throw new HttpError(503, 'SMS_UNAVAILABLE', 'SMS authentication is unavailable.')
    return this.smsService
  }

  async sendSmsCode(raw: SendSmsCodeInput, client: RequestClientContext = {}) {
    const input = SendSmsCodeSchema.parse(raw)
    return (await this.requireSms(input.purpose)).sendCode(input, client)
  }

  async loginWithSms(raw: SmsLoginInput, client: RequestClientContext = {}): Promise<AuthResponse> {
    const sms = await this.requireSms('login')
    const input = SmsLoginSchema.parse(raw)
    await sms.verifyCode(input, 'login', client)
    let user = await this.accountsRepository.findUserByPhone(input.phone)
    if (!user) {
      // Keep both the global sign-up switch and the SMS-specific method switch
      // authoritative when SMS sign-in doubles as first-time registration.
      await this.requireSms('register')
      try {
        const auth = await this.registerVerifiedPhone({ phone: input.phone }, client, 'sms_login_auto')
        await this.securityService?.recordAuthEvent({
          ...client,
          kind: 'login_success',
          metadata: { autoRegistered: true, method: 'sms' },
          userId: auth.user.id,
        })
        return auth
      } catch (error) {
        // A second verified request can race the first one. Reuse the account
        // created by the winner instead of turning a successful login into a
        // duplicate-registration error.
        if (!(error instanceof HttpError) || error.code !== 'PHONE_ALREADY_REGISTERED') throw error
        user = await this.accountsRepository.findUserByPhone(input.phone)
      }
    }
    if (!user) throw new HttpError(401, 'SMS_ACCOUNT_NOT_FOUND', 'No account uses this phone number. Please register first.')
    await this.assertUserNotBlocked(user)
    await this.requireAccount(user.id)
    await this.securityService?.recordAuthEvent({ ...client, kind: 'login_success', userId: user.id, metadata: { method: 'sms' } })
    return { session: await this.createSession(user.id, client), user: toAuthUser(user) }
  }

  async registerWithSms(raw: SmsRegisterInput, client: RequestClientContext = {}): Promise<AuthResponse> {
    const sms = await this.requireSms('register')
    const input = SmsRegisterSchema.parse(raw)
    await sms.verifyCode(input, 'register', client)
    return this.registerVerifiedPhone({
      phone: input.phone,
      username: `u_${crypto.randomUUID().replaceAll('-', '')}`,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      ...(input.inviteCode ? { inviteCode: input.inviteCode, ...(input.inviteChannel ? { inviteChannel: input.inviteChannel } : {}) } : {}),
    }, client, 'sms_register')
  }

  private async registerVerifiedPhone(input: {
    phone: string
    username?: string
    displayName?: string
    inviteCode?: string
    inviteChannel?: 'link' | 'code'
  }, client: RequestClientContext, source: 'sms_login_auto' | 'sms_register'): Promise<AuthResponse> {
    await this.securityService?.recordAuthEvent({ ...client, kind: 'register_attempt', metadata: { method: 'sms', source } })
    await this.securityService?.assertRegistrationAllowed(client)
    if (await this.accountsRepository.findUserByPhone(input.phone)) {
      throw new HttpError(409, 'PHONE_ALREADY_REGISTERED', 'This phone number already has an account. Please log in.')
    }

    try {
      return await this.createRegisteredUser({
        phone: input.phone,
        username: input.username ?? `u_${crypto.randomUUID().replaceAll('-', '')}`,
        displayName: input.displayName?.trim() || input.phone.replace(/^\+86/, ''),
        ...(input.inviteCode ? { inviteCode: input.inviteCode, ...(input.inviteChannel ? { inviteChannel: input.inviteChannel } : {}) } : {}),
      }, client)
    } catch (error) {
      const cause = error instanceof Error ? error.cause ?? error : error
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505') {
        throw new HttpError(409, 'PHONE_ALREADY_REGISTERED', 'This phone number already has an account. Please log in.')
      }
      throw error
    }
  }

  async getAccountAuthMethods(actor: AuthActor) {
    return { hasPassword: Boolean(await this.accountsRepository.findPasswordCredentialByUserId(actor.userId)) }
  }

  private async requirePasswordSetupPhone(actor: AuthActor): Promise<string> {
    assertNotImpersonated(actor)
    if (!(await this.getAuthConfig()).passwordLoginEnabled) throw new HttpError(403, 'AUTH_METHOD_DISABLED', 'This login method is disabled.')
    const user = await this.accountsRepository.findUserById(actor.userId)
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.')
    await this.assertUserNotBlocked(user)
    if (await this.accountsRepository.findPasswordCredentialByUserId(actor.userId)) {
      throw new HttpError(409, 'ACCOUNT_PASSWORD_ALREADY_SET', { fallbackMessage: 'A password is already set. Verify the current password to change it.', messageKey: 'api_error_account_password_already_set' })
    }
    if (!user.phone) throw new HttpError(409, 'ACCOUNT_PASSWORD_PHONE_REQUIRED', { fallbackMessage: 'A verified phone number is required.', messageKey: 'api_error_account_password_phone_required' })
    return user.phone
  }

  async sendPasswordSetupCode(actor: AuthActor, raw: SendPasswordSetupCodeInput, client: RequestClientContext) {
    const input = SendPasswordSetupCodeSchema.parse(raw)
    const phone = await this.requirePasswordSetupPhone(actor)
    return (await this.requireSms('login')).sendCode({ ...input, phone, purpose: 'password_setup' }, client, actor.userId)
  }

  async setInitialPassword(actor: AuthActor, raw: SetInitialPasswordInput, client: RequestClientContext) {
    const input = SetInitialPasswordSchema.parse(raw)
    const phone = await this.requirePasswordSetupPhone(actor)
    await (await this.requireSms('login')).verifyCode({ ...input, phone }, 'password_setup', client, actor.userId)
    const created = await this.accountsRepository.createInitialPasswordCredential({ userId: actor.userId, passwordHash: await hashPassword(input.newPassword) })
    if (!created) throw new HttpError(409, 'ACCOUNT_PASSWORD_ALREADY_SET', { fallbackMessage: 'A password is already set. Verify the current password to change it.', messageKey: 'api_error_account_password_already_set' })
    return { success: true as const }
  }

  private async assertPhoneBindingAllowed(actor: AuthActor, password: string, client: RequestClientContext) {
    assertNotImpersonated(actor)
    await this.requireSms('login')
    await this.authRateLimiter?.passwordAttempt(`phone-bind:${actor.userId}`, client)
    const user = await this.accountsRepository.findUserById(actor.userId)
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.')
    await this.assertUserNotBlocked(user)
    if (user.phone) throw new HttpError(409, 'PHONE_ALREADY_BOUND', 'This account already has a verified phone number.')
    const credential = await this.accountsRepository.findPasswordCredentialByUserId(actor.userId)
    if (!credential || !(await verifyPassword(password, credential.passwordHash))) {
      throw new HttpError(401, 'ACCOUNT_CURRENT_PASSWORD_INVALID', 'Current password is invalid.')
    }
  }

  async sendPhoneBindingCode(actor: AuthActor, raw: SendPhoneBindingCodeInput, client: RequestClientContext) {
    const input = SendPhoneBindingCodeSchema.parse(raw)
    await this.assertPhoneBindingAllowed(actor, input.currentPassword, client)
    return (await this.requireSms('login')).sendCode({ ...input, purpose: 'bind' }, client, actor.userId)
  }

  async bindPhone(actor: AuthActor, raw: BindPhoneInput, client: RequestClientContext) {
    const input = BindPhoneSchema.parse(raw)
    await this.assertPhoneBindingAllowed(actor, input.currentPassword, client)
    await (await this.requireSms('login')).verifyCode(input, 'bind', client, actor.userId)
    if (await this.accountsRepository.findUserByPhone(input.phone)) {
      throw new HttpError(409, 'PHONE_ALREADY_REGISTERED', 'This phone number already has an account. Please log in.')
    }
    let user: User | undefined
    try { user = await this.accountsRepository.bindInitialPhone(actor.userId, input.phone) } catch (error) {
      const cause = error instanceof Error ? error.cause ?? error : error
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505') {
        throw new HttpError(409, 'PHONE_ALREADY_REGISTERED', 'This phone number already has an account. Please log in.')
      }
      throw error
    }
    if (!user) throw new HttpError(409, 'PHONE_ALREADY_BOUND', 'This account already has a verified phone number.')
    try { await this.hooks.onPhoneVerified?.({ userId: user.id }) } catch (error) {
      this.logger.error({ error, userId: user.id }, 'Phone verification hook failed.')
    }
    return { user: toAuthUser(user) }
  }

  async createUserAsAdmin(actor: AuthActor, raw: CreateAdminUserInput): Promise<User> {
    assertAdmin(actor)
    const input = CreateAdminUserSchema.parse(raw)
    const username = normalizeUsername(input.username)
    const email = input.email ? normalizeEmail(input.email) : undefined
    if (await this.accountsRepository.findUserByUsername(username)) throw new HttpError(409, 'USERNAME_ALREADY_REGISTERED', { fallbackMessage: 'Username is already registered.', messageKey: 'api_error_username_already_registered' })
    if (email && await this.accountsRepository.findUserByEmail(email)) throw new HttpError(409, 'EMAIL_ALREADY_REGISTERED', { fallbackMessage: 'Email is already registered.', messageKey: 'api_error_email_already_registered' })
    const userId = createId('user')
    let result: Awaited<ReturnType<AccountsRepository['registerUserWithAccount']>>
    try {
      result = await this.accountsRepository.registerUserWithAccount({
        createdByAdminId: actor.userId,
        user: { id: userId, username, ...(email ? { email } : {}), displayName: input.displayName?.trim() || undefined, role: input.role },
        account: { id: createId('account'), name: input.displayName?.trim() || username, ownerUserId: userId, storageRootPrefix: `users/${userId}`, creditBalance: DEFAULT_ACCOUNT_CREDIT_BALANCE },
        passwordCredential: { userId, passwordHash: await hashPassword(input.password) },
      })
    } catch (error) {
      const cause = error instanceof Error ? error.cause ?? error : error
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505') throw new HttpError(409, 'ADMIN_USER_ALREADY_EXISTS', { fallbackMessage: 'The username or email is already registered.', messageKey: 'api_error_admin_user_already_exists' })
      throw error
    }
    try { await this.hooks.onAccountCreated?.(result.account.id) } catch (error) {
      this.logger.error({ accountId: result.account.id, error }, 'Account creation hook failed.')
    }
    try { await this.hooks.onUserRegistered?.({ accountId: result.account.id, userId }) } catch (error) {
      this.logger.error({ userId, error }, 'User registration hook failed.')
    }
    // Administrative creation never issues a session or changes the caller's identity.
    return await this.accountsRepository.findUserById(userId) ?? result.user
  }

  private async createRegisteredUser(input: {
    username: string; email?: string; phone?: string; password?: string; displayName?: string | undefined
    inviteCode?: string; inviteChannel?: 'link' | 'code'
  }, client: RequestClientContext): Promise<AuthResponse> {
    const { email, username } = input
    const userId = createId('user')
    const { account, user } = await this.accountsRepository.registerUserWithAccount({
      account: {
        creditBalance: DEFAULT_ACCOUNT_CREDIT_BALANCE,
        id: createId('account'),
        name: input.displayName?.trim() || username,
        ownerUserId: userId,
        storageRootPrefix: `users/${userId}`,
      },
      ...(input.password ? { passwordCredential: {
        passwordHash: await hashPassword(input.password),
        userId,
      } } : {}),
      user: {
        displayName: input.displayName?.trim() || undefined,
        ...(email ? { email } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        id: userId,
        ...(client.city ? { registeredCity: client.city } : {}),
        ...(client.country ? { registeredCountry: client.country } : {}),
        ...(client.ipAddress ? { registeredIpAddress: client.ipAddress } : {}),
        ...(client.region ? { registeredRegion: client.region } : {}),
        ...(client.userAgent ? { registeredUserAgent: client.userAgent } : {}),
        role: 'user',
        username,
      },
    })
    try {
      await this.hooks.onAccountCreated?.(account.id)
    } catch (error) {
      this.logger.error({ accountId: account.id, error }, 'Account creation hook failed.')
    }

    // Registration must survive a failing hook: the account exists either way, and the
    // avatar is re-derivable from the user id.
    try {
      await this.hooks.onUserRegistered?.({
        accountId: account.id,
        userId: user.id,
        ...(input.inviteCode ? { inviteCode: input.inviteCode } : {}),
        ...(input.inviteChannel ? { inviteChannel: input.inviteChannel } : {}),
        phoneVerified: Boolean(input.phone),
        client,
      })
    } catch (error) {
      this.logger.error({ accountId: account.id, error, userId: user.id }, 'User registration hook failed.')
    }
    const registeredUser = await this.accountsRepository.findUserById(user.id) ?? user

    await this.securityService?.recordAuthEvent({
      ...client,
      accountId: account.id,
      ...(email ? { identifier: email } : {}),
      kind: 'register_success',
      metadata: { username },
      userId: user.id,
    })

    return {
      session: await this.createSession(user.id, client),
      user: toAuthUser(registeredUser),
    }
  }

  private async requireAccount(userId: string) {
    const account = await this.accountsRepository.findAccountByOwnerUserId(userId)
    if (!account) {
      throw new HttpError(409, 'ACCOUNT_NOT_INITIALIZED', {
        fallbackMessage: 'User account is not initialized.',
        messageKey: 'api_error_account_not_initialized',
      })
    }
    return account
  }

  private async recordLoginFailure(
    userId: string,
    credential: Awaited<ReturnType<AccountsRepository['findPasswordCredentialByUserId']>>,
    client: RequestClientContext,
    identifier: string,
    now: Date,
  ): Promise<void> {
    if (!credential) {
      return
    }
    const lockout = await this.securityService?.getAuthLockoutConfig()
    const windowMs = (lockout?.windowMinutes ?? 15) * 60 * 1000
    const windowStartedAt =
      credential.failedLoginWindowStartedAt &&
        now.getTime() - Date.parse(credential.failedLoginWindowStartedAt) <= windowMs
        ? credential.failedLoginWindowStartedAt
        : now.toISOString()
    const failedLoginCount = windowStartedAt === credential.failedLoginWindowStartedAt
      ? credential.failedLoginCount + 1
      : 1
    const shouldLock =
      Boolean(lockout?.enabled) &&
      (lockout?.durationMinutes ?? 0) > 0 &&
      failedLoginCount >= (lockout?.threshold ?? Number.POSITIVE_INFINITY)
    const lockedUntil = shouldLock
      ? new Date(now.getTime() + (lockout?.durationMinutes ?? 0) * 60 * 1000).toISOString()
      : undefined

    await this.accountsRepository.recordLoginFailure(userId, {
      failedLoginCount,
      failedLoginWindowStartedAt: windowStartedAt,
      lastFailedAt: now.toISOString(),
      ...(lockedUntil ? { lockedUntil } : {}),
    })
    await this.securityService?.recordAuthEvent({
      ...client,
      identifier,
      kind: shouldLock ? 'login_locked' : 'login_failure',
      metadata: {
        failedLoginCount,
        ...(lockedUntil ? { lockedUntil } : {}),
      },
      userId,
    })
  }

  private async createSession(
    userId: string,
    client: RequestClientContext = {},
    impersonatedByUserId?: string,
  ): Promise<AuthSession> {
    const token = createSessionToken()
    const ttlMs = impersonatedByUserId ? IMPERSONATION_SESSION_TTL_MS : SESSION_TTL_MS
    const expiresAt = new Date(Date.now() + ttlMs).toISOString()

    return this.accountsRepository.createSession({
      expiresAt,
      id: createId('session'),
      client,
      ...(impersonatedByUserId ? { impersonatedByUserId } : {}),
      token,
      tokenHash: hashSessionToken(token),
      userId,
    })
  }

}

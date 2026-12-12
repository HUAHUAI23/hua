
import type { Account, AuthSession, User } from '@mina/contracts/modules/accounts'

import type {
  AccountsRepository,
  CreateSessionInput,
  PasswordCredential,
  RegisterUserWithAccountInput,
  StoredSession,
  UpdateUserAvatarInput,
  UpdateUserPreferencesInput,
  UpdateUserProfileInput,
} from '../../../modules/accounts/accounts.repository'
import { clone } from '../shared/clone'

export class FakeAccountsRepository implements AccountsRepository {
  readonly #accounts = new Map<string, Account>()
  readonly #passwordCredentials = new Map<string, PasswordCredential>()
  readonly #sessions = new Map<string, StoredSession & { revocationReason?: string; token: string }>()
  readonly #users = new Map<string, User>()

  constructor(initialUsers: User[] = []) {
    for (const user of initialUsers) {
      this.#users.set(user.id, clone(user))
    }
  }

  async addPasswordCredential(input: NonNullable<RegisterUserWithAccountInput['passwordCredential']>): Promise<PasswordCredential> {
    const now = new Date().toISOString()
    const credential: PasswordCredential = {
      createdAt: now,
      failedLoginCount: 0,
      mustResetPassword: false,
      passwordHash: input.passwordHash,
      passwordVersion: 1,
      updatedAt: now,
      userId: input.userId,
    }
    this.#passwordCredentials.set(input.userId, credential)
    return clone(credential)
  }

  async addAccount(input: RegisterUserWithAccountInput['account']): Promise<Account> {
    const now = new Date().toISOString()
    const account: Account = {
      createdAt: now,
      creditBalance: input.creditBalance ?? 0,
      id: input.id,
      name: input.name,
      ownerUserId: input.ownerUserId,
      riskStatus: 'normal',
      storageRootPrefix: input.storageRootPrefix,
      status: 'active',
      updatedAt: now,
    }
    this.#accounts.set(account.id, account)
    return clone(account)
  }

  async createSession(input: CreateSessionInput): Promise<AuthSession> {
    const session = {
      ...(input.client?.city ? { city: input.client.city } : {}),
      ...(input.client?.country ? { country: input.client.country } : {}),
      createdAt: new Date().toISOString(),
      expiresAt: input.expiresAt,
      id: input.id,
      ...(input.impersonatedByUserId ? { impersonatedByUserId: input.impersonatedByUserId } : {}),
      ...(input.client?.ipAddress ? { ipAddress: input.client.ipAddress } : {}),
      ...(input.client?.region ? { region: input.client.region } : {}),
      token: input.token,
      tokenHash: input.tokenHash,
      ...(input.client?.userAgent ? { userAgent: input.client.userAgent } : {}),
      userId: input.userId,
    }
    this.#sessions.set(input.id, session)
    return clone({
      expiresAt: session.expiresAt,
      id: session.id,
      ...(input.impersonatedByUserId ? { impersonatedByUserId: input.impersonatedByUserId } : {}),
      token: session.token,
      userId: session.userId,
    })
  }

  async addUser(input: RegisterUserWithAccountInput['user']): Promise<User> {
    const now = new Date().toISOString()
    const user: User = {
      createdAt: now,
      displayName: input.displayName,
      email: input.email,
      phone: input.phone,
      id: input.id,
      ...(input.preferredLocale ? { preferredLocale: input.preferredLocale } : {}),
      ...(input.registeredCity ? { registeredCity: input.registeredCity } : {}),
      ...(input.registeredCountry ? { registeredCountry: input.registeredCountry } : {}),
      ...(input.registeredIpAddress ? { registeredIpAddress: input.registeredIpAddress } : {}),
      ...(input.registeredRegion ? { registeredRegion: input.registeredRegion } : {}),
      ...(input.registeredUserAgent ? { registeredUserAgent: input.registeredUserAgent } : {}),
      riskStatus: 'normal',
      role: input.role,
      status: 'active',
      updatedAt: now,
      username: input.username,
    }
    this.#users.set(user.id, user)
    return clone(user)
  }

  async registerUserWithAccount(input: RegisterUserWithAccountInput): Promise<{ account: Account; user: User }> {
    const user = await this.addUser(input.user)
    if (input.passwordCredential) await this.addPasswordCredential(input.passwordCredential)
    const account = await this.addAccount(input.account)
    return { account, user }
  }

  async findPasswordCredentialByUserId(userId: string): Promise<PasswordCredential | undefined> {
    const credential = this.#passwordCredentials.get(userId)
    return credential ? clone(credential) : undefined
  }

  async findAccountByOwnerUserId(userId: string): Promise<Account | undefined> {
    const account = [...this.#accounts.values()].find((item) => item.ownerUserId === userId)
    return account ? clone(account) : undefined
  }

  async findAccountById(id: string): Promise<Account | undefined> {
    const account = this.#accounts.get(id)
    return account ? clone(account) : undefined
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | undefined> {
    const session = [...this.#sessions.values()].find((item) => item.tokenHash === tokenHash)
    return session ? clone(session) : undefined
  }

  async findSessionContextByTokenHash(tokenHash: string) {
    const session = await this.findSessionByTokenHash(tokenHash)
    const user = session ? await this.findUserById(session.userId) : undefined
    if (!session || !user) return undefined
    const account = await this.findAccountByOwnerUserId(user.id)
    return { ...(account ? { account } : {}), session, user }
  }

  async findSessionByIdForTest(id: string): Promise<StoredSession | undefined> {
    const session = this.#sessions.get(id)
    return session ? clone(session) : undefined
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    revokedAtIso: string,
    reason: 'expired' | 'logout' | 'rotation' | 'security',
  ): Promise<void> {
    const session = [...this.#sessions.values()].find((item) => item.tokenHash === tokenHash)
    if (!session) {
      return
    }
    this.#sessions.set(session.id, {
      ...session,
      revokedAt: revokedAtIso,
      revocationReason: reason,
    })
  }

  async findUserByEmail(email: string): Promise<User | undefined> {
    const normalizedEmail = email.toLowerCase()
    const user = [...this.#users.values()].find((item) => item.email?.toLowerCase() === normalizedEmail)
    return user ? clone(user) : undefined
  }

  async findUserByPhone(phone: string): Promise<User | undefined> {
    const user = [...this.#users.values()].find((item) => item.phone === phone)
    return user ? clone(user) : undefined
  }

  async bindInitialPhone(userId: string, phone: string): Promise<User | undefined> {
    const user = this.#users.get(userId)
    if (!user || user.phone) return undefined
    if ([...this.#users.values()].some((item) => item.phone === phone)) throw Object.assign(new Error('Duplicate phone'), { code: '23505' })
    const updated = { ...user, phone, updatedAt: new Date().toISOString() }
    this.#users.set(userId, updated)
    return clone(updated)
  }

  async findUserById(id: string): Promise<User | undefined> {
    const user = this.#users.get(id)
    return user ? clone(user) : undefined
  }

  async releaseExpiredBlock(userId: string, nowIso: string): Promise<User | undefined> {
    const user = this.#users.get(userId)
    if (
      !user
      || user.status !== 'blocked'
      || !user.blockedUntil
      || Date.parse(user.blockedUntil) > Date.parse(nowIso)
    ) {
      return undefined
    }
    const released: User = {
      ...user,
      blockedAt: undefined,
      blockedByUserId: undefined,
      blockedReason: undefined,
      blockedUntil: undefined,
      status: 'active',
      updatedAt: nowIso,
    }
    this.#users.set(userId, released)
    const account = [...this.#accounts.values()].find((item) => item.ownerUserId === userId)
    if (account) {
      this.#accounts.set(account.id, { ...account, status: 'active', updatedAt: nowIso })
    }
    return clone(released)
  }

  async findUserByUsername(username: string): Promise<User | undefined> {
    const normalizedUsername = username.toLowerCase()
    const user = [...this.#users.values()].find((item) => item.username?.toLowerCase() === normalizedUsername)
    return user ? clone(user) : undefined
  }

  async updatePasswordCredential(
    userId: string,
    passwordHash: string,
    updatedAtIso: string,
  ): Promise<PasswordCredential> {
    const credential = this.#passwordCredentials.get(userId)
    if (!credential) {
      throw new Error('Password credential was not updated.')
    }
    const updated: PasswordCredential = {
      ...credential,
      passwordHash,
      passwordVersion: credential.passwordVersion + 1,
      updatedAt: updatedAtIso,
    }
    this.#passwordCredentials.set(userId, updated)
    return clone(updated)
  }

  async createInitialPasswordCredential(input: { userId: string; passwordHash: string }): Promise<boolean> {
    if (this.#passwordCredentials.has(input.userId)) return false
    const timestamp = new Date().toISOString()
    this.#passwordCredentials.set(input.userId, {
      ...input, createdAt: timestamp, updatedAt: timestamp, failedLoginCount: 0, mustResetPassword: false, passwordVersion: 1,
    })
    return true
  }

  async recordLoginFailure(
    userId: string,
    input: {
      failedLoginCount: number
      failedLoginWindowStartedAt: string
      lastFailedAt: string
      lockedUntil?: string
    },
  ): Promise<PasswordCredential> {
    const credential = this.#passwordCredentials.get(userId)
    if (!credential) {
      throw new Error('Password credential was not updated.')
    }
    const updated: PasswordCredential = {
      ...credential,
      failedLoginCount: input.failedLoginCount,
      failedLoginWindowStartedAt: input.failedLoginWindowStartedAt,
      lastFailedAt: input.lastFailedAt,
      ...(input.lockedUntil ? { lockedUntil: input.lockedUntil } : {}),
      updatedAt: input.lastFailedAt,
    }
    this.#passwordCredentials.set(userId, updated)
    return clone(updated)
  }

  async resetLoginFailures(userId: string, lastUsedAtIso: string): Promise<PasswordCredential> {
    const credential = this.#passwordCredentials.get(userId)
    if (!credential) {
      throw new Error('Password credential was not updated.')
    }
    const updated: PasswordCredential = {
      ...credential,
      failedLoginCount: 0,
      lastUsedAt: lastUsedAtIso,
      updatedAt: lastUsedAtIso,
    }
    delete updated.failedLoginWindowStartedAt
    delete updated.lastFailedAt
    delete updated.lockedUntil
    this.#passwordCredentials.set(userId, updated)
    return clone(updated)
  }

    async updateUserAvatar(input: UpdateUserAvatarInput): Promise<User> {
    const user = this.#users.get(input.userId)
    if (!user) {
      throw new Error('User avatar was not updated.')
    }
    const updated: User = {
      ...user,
      avatarMimeType: input.avatarMimeType,
      avatarStorageKey: input.avatarStorageKey,
      avatarUpdatedAt: input.avatarUpdatedAt,
      updatedAt: input.updatedAt,
    }
    this.#users.set(input.userId, updated)
    return clone(updated)
  }

  /** Recreates a pre-generated-avatar account, the only way one exists after registration seeds one. */
  removeUserAvatarForTest(userId: string): void {
    const user = this.#users.get(userId)
    if (!user) {
      throw new Error('User avatar was not cleared.')
    }
    const { avatarMimeType: _mimeType, avatarStorageKey: _storageKey, avatarUpdatedAt: _updatedAt, ...rest } = user
    this.#users.set(userId, rest)
  }

  async updateUserPreferences(input: UpdateUserPreferencesInput): Promise<User> {
    const user = this.#users.get(input.userId)
    if (!user) {
      throw new Error('User preferences were not updated.')
    }
    const updated: User = {
      ...user,
      preferredLocale: input.preferredLocale,
      ...(input.preferredTheme ? { preferredTheme: input.preferredTheme } : {}),
      updatedAt: input.updatedAt,
    }
    this.#users.set(input.userId, updated)
    return clone(updated)
  }

  /**
   * Read/write access for the admin double, which moderates the same users,
   * accounts and sessions this repository stores. Kept narrow on purpose: the
   * two doubles have to share one store or a block in one is invisible to the
   * other.
   */
  snapshotUsers(): User[] {
    return [...this.#users.values()].map((user) => clone(user))
  }

  snapshotAccounts(): Account[] {
    return [...this.#accounts.values()].map((account) => clone(account))
  }

  snapshotSessions(): StoredSession[] {
    return [...this.#sessions.values()].map(({ token: _token, ...session }) => clone(session))
  }

  writeUser(user: User): void {
    this.#users.set(user.id, clone(user))
  }

  writeAccount(account: Account): void {
    this.#accounts.set(account.id, clone(account))
  }

  revokeSessionsForUser(userId: string, revokedAtIso: string): number {
    let revoked = 0
    for (const [id, session] of this.#sessions) {
      if (session.userId !== userId || session.revokedAt) {
        continue
      }
      this.#sessions.set(id, { ...session, revokedAt: revokedAtIso, revocationReason: 'security' })
      revoked += 1
    }
    return revoked
  }

  async updateUserProfile(input: UpdateUserProfileInput): Promise<User> {
    const user = this.#users.get(input.userId)
    if (!user) {
      throw new Error('User profile was not updated.')
    }
    const updated: User = {
      ...user,
      displayName: input.displayName,
      updatedAt: input.updatedAt,
    }
    this.#users.set(input.userId, updated)
    return clone(updated)
  }
}

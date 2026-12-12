import type { Account, AuthSession, User } from '@mina/contracts/modules/accounts'
import type { RequestClientContext } from '../../lib/http/request-client'

export interface PasswordCredential {
  createdAt: string
  failedLoginCount: number
  failedLoginWindowStartedAt?: string
  lastFailedAt?: string
  lastUsedAt?: string
  lockedUntil?: string
  mustResetPassword: boolean
  passwordHash: string
  passwordVersion: number
  updatedAt: string
  userId: string
}

export interface CreateUserRecordInput {
  displayName: string | undefined
  email?: string
  phone?: string
  id: string
  preferredLocale?: User['preferredLocale']
  registeredCity?: string
  registeredCountry?: string
  registeredIpAddress?: string
  registeredRegion?: string
  registeredUserAgent?: string
  role: User['role']
  username: string
}

export interface CreateAccountRecordInput {
  creditBalance?: number
  id: string
  name: string
  ownerUserId: string
  storageRootPrefix: string
}

export interface CreatePasswordCredentialInput {
  passwordHash: string
  userId: string
}

export interface RegisterUserWithAccountInput {
  createdByAdminId?: string
  account: CreateAccountRecordInput
  passwordCredential?: CreatePasswordCredentialInput
  user: CreateUserRecordInput
}

export interface CreateSessionInput {
  client?: RequestClientContext
  expiresAt: string
  id: string
  /** Set only for a session opened by an administrator's support sign-in link. */
  impersonatedByUserId?: string
  token: string
  tokenHash: string
  userId: string
}

export interface StoredSession {
  city?: string
  country?: string
  createdAt: string
  expiresAt: string
  id: string
  impersonatedByUserId?: string
  ipAddress?: string
  region?: string
  revokedAt?: string
  tokenHash: string
  userAgent?: string
  userId: string
}

export interface AccountsRepository {
  createInitialPasswordCredential(input: CreatePasswordCredentialInput): Promise<boolean>
  createSession(input: CreateSessionInput): Promise<AuthSession>
  findAccountById(accountId: string): Promise<Account | undefined>
  findAccountByOwnerUserId(userId: string): Promise<Account | undefined>
  findPasswordCredentialByUserId(userId: string): Promise<PasswordCredential | undefined>
  findSessionByTokenHash(tokenHash: string): Promise<StoredSession | undefined>
  /** The session, its user and the user's own account in one read; every authenticated request needs all three. */
  findSessionContextByTokenHash(tokenHash: string): Promise<{ account?: Account; session: StoredSession; user: User } | undefined>
  findUserByEmail(email: string): Promise<User | undefined>
  findUserByPhone(phone: string): Promise<User | undefined>
  bindInitialPhone(userId: string, phone: string): Promise<User | undefined>
  findUserById(id: string): Promise<User | undefined>
  findUserByUsername(username: string): Promise<User | undefined>
  registerUserWithAccount(input: RegisterUserWithAccountInput): Promise<{ account: Account; user: User }>
  /**
   * Lifts this user's ban if its deadline has passed, and the owned account
   * with it. Called from the sign-in path: the gate already treats a lapsed ban
   * as lifted, but the operation guard reads the stored account status, so a
   * user let back in would otherwise be unable to spend until the background
   * sweep caught up — or forever, in a deployment with the scheduler off.
   */
  releaseExpiredBlock(userId: string, nowIso: string): Promise<User | undefined>
  recordLoginFailure(userId: string, input: {
    failedLoginCount: number
    failedLoginWindowStartedAt: string
    lastFailedAt: string
    lockedUntil?: string
  }): Promise<PasswordCredential>
  resetLoginFailures(userId: string, lastUsedAtIso: string): Promise<PasswordCredential>
  revokeSessionByTokenHash(tokenHash: string, revokedAtIso: string, reason: 'expired' | 'logout' | 'rotation' | 'security'): Promise<void>
  updatePasswordCredential(userId: string, passwordHash: string, updatedAtIso: string): Promise<PasswordCredential>
  updateUserAvatar(input: UpdateUserAvatarInput): Promise<User>
  updateUserPreferences(input: UpdateUserPreferencesInput): Promise<User>
  updateUserProfile(input: UpdateUserProfileInput): Promise<User>
}

export interface UpdateUserAvatarInput {
  avatarMimeType: string
  avatarStorageKey: string
  avatarUpdatedAt: string
  userId: string
  updatedAt: string
}

export interface UpdateUserPreferencesInput {
  preferredLocale: NonNullable<User['preferredLocale']>
  /** Left as it is when absent. */
  preferredTheme?: NonNullable<User['preferredTheme']>
  updatedAt: string
  userId: string
}

export interface UpdateUserProfileInput {
  displayName: string
  updatedAt: string
  userId: string
}

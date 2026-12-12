import type { Account, AuthSession, User } from '@mina/contracts/modules/accounts'
import { AccountSchema, UserSchema } from '@mina/contracts/modules/accounts'
import { and, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts, authEvents, sessions, userPasswordCredentials, users } from '../../db/schema'
import type {
  AccountsRepository,
  CreatePasswordCredentialInput,
  CreateSessionInput,
  PasswordCredential,
  RegisterUserWithAccountInput,
  StoredSession,
  UpdateUserAvatarInput,
  UpdateUserPreferencesInput,
  UpdateUserProfileInput,
} from './accounts.repository'

type AccountRow = typeof accounts.$inferSelect
type UserRow = typeof users.$inferSelect
type PasswordCredentialRow = typeof userPasswordCredentials.$inferSelect
type SessionRow = typeof sessions.$inferSelect

const toIso = (value: Date): string => value.toISOString()

const userFromRow = (row: UserRow): User =>
  UserSchema.parse({
    id: row.id,
    ...(row.username ? { username: row.username } : {}),
    ...(row.email ? { email: row.email } : {}),
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.displayName ? { displayName: row.displayName } : {}),
    ...(row.avatarStorageKey ? { avatarStorageKey: row.avatarStorageKey } : {}),
    ...(row.avatarMimeType ? { avatarMimeType: row.avatarMimeType } : {}),
    ...(row.avatarUpdatedAt ? { avatarUpdatedAt: toIso(row.avatarUpdatedAt) } : {}),
    ...(row.preferredLocale ? { preferredLocale: row.preferredLocale } : {}),
    ...(row.preferredTheme ? { preferredTheme: row.preferredTheme } : {}),
    role: row.role,
    ...(row.aiProcessVisible ? { aiProcessVisible: true } : {}),
    status: row.status,
    riskStatus: row.riskStatus,
    ...(row.registeredIpAddress ? { registeredIpAddress: row.registeredIpAddress } : {}),
    ...(row.registeredCountry ? { registeredCountry: row.registeredCountry } : {}),
    ...(row.registeredRegion ? { registeredRegion: row.registeredRegion } : {}),
    ...(row.registeredCity ? { registeredCity: row.registeredCity } : {}),
    ...(row.registeredUserAgent ? { registeredUserAgent: row.registeredUserAgent } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
  })

const passwordCredentialFromRow = (row: PasswordCredentialRow): PasswordCredential => ({
  createdAt: toIso(row.createdAt),
  failedLoginCount: row.failedLoginCount,
  ...(row.failedLoginWindowStartedAt ? { failedLoginWindowStartedAt: toIso(row.failedLoginWindowStartedAt) } : {}),
  ...(row.lastFailedAt ? { lastFailedAt: toIso(row.lastFailedAt) } : {}),
  ...(row.lastUsedAt ? { lastUsedAt: toIso(row.lastUsedAt) } : {}),
  ...(row.lockedUntil ? { lockedUntil: toIso(row.lockedUntil) } : {}),
  mustResetPassword: row.mustResetPassword,
  passwordHash: row.passwordHash,
  passwordVersion: row.passwordVersion,
  updatedAt: toIso(row.updatedAt),
  userId: row.userId,
})

const accountFromRow = (row: AccountRow): Account =>
  AccountSchema.parse({
    creditBalance: Number(row.creditBalance),
    id: row.id,
    ownerUserId: row.ownerUserId,
    name: row.name,
    storageRootPrefix: row.storageRootPrefix,
    ...(row.storageQuotaBytes === null ? {} : { storageQuotaBytes: Number(row.storageQuotaBytes) }),
    riskReason: row.riskReason ?? undefined,
    riskStatus: row.riskStatus,
    status: row.status,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
  })

const sessionFromRow = (row: SessionRow, token: string): AuthSession => ({
  expiresAt: toIso(row.expiresAt),
  id: row.id,
  ...(row.impersonatedByUserId ? { impersonatedByUserId: row.impersonatedByUserId } : {}),
  token,
  userId: row.userId,
})

const storedSessionFromRow = (row: SessionRow): StoredSession => ({
  ...(row.city ? { city: row.city } : {}),
  ...(row.country ? { country: row.country } : {}),
  createdAt: toIso(row.createdAt),
  expiresAt: toIso(row.expiresAt),
  id: row.id,
  ...(row.impersonatedByUserId ? { impersonatedByUserId: row.impersonatedByUserId } : {}),
  ...(row.ipAddress ? { ipAddress: row.ipAddress } : {}),
  ...(row.region ? { region: row.region } : {}),
  ...(row.revokedAt ? { revokedAt: toIso(row.revokedAt) } : {}),
  tokenHash: row.tokenHash,
  ...(row.userAgent ? { userAgent: row.userAgent } : {}),
  userId: row.userId,
})

export class DrizzleAccountsRepository implements AccountsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async createSession(input: CreateSessionInput): Promise<AuthSession> {
    const [row] = await this.db
      .insert(sessions)
      .values({
        city: input.client?.city ?? null,
        country: input.client?.country ?? null,
        expiresAt: new Date(input.expiresAt),
        id: input.id,
        impersonatedByUserId: input.impersonatedByUserId ?? null,
        ipAddress: input.client?.ipAddress ?? null,
        region: input.client?.region ?? null,
        tokenHash: input.tokenHash,
        userAgent: input.client?.userAgent ?? null,
        userId: input.userId,
      })
      .returning()

    if (!row) {
      throw new Error('Session was not created.')
    }

    return sessionFromRow(row, input.token)
  }

  async registerUserWithAccount(input: RegisterUserWithAccountInput): Promise<{ account: Account; user: User }> {
    const result = await this.db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(users)
        .values({
          displayName: input.user.displayName ?? null,
          email: input.user.email ?? null,
          phone: input.user.phone ?? null,
          id: input.user.id,
          preferredLocale: input.user.preferredLocale ?? null,
          registeredCity: input.user.registeredCity ?? null,
          registeredCountry: input.user.registeredCountry ?? null,
          registeredIpAddress: input.user.registeredIpAddress ?? null,
          registeredRegion: input.user.registeredRegion ?? null,
          registeredUserAgent: input.user.registeredUserAgent ?? null,
          role: input.user.role,
          username: input.user.username,
        })
        .returning()

      if (!userRow) {
        throw new Error('User was not created.')
      }

      if (input.passwordCredential) {
        await tx.insert(userPasswordCredentials).values(input.passwordCredential)
      }

      const [accountRow] = await tx
        .insert(accounts)
        .values({
          creditBalance: String(input.account.creditBalance ?? 0),
          id: input.account.id,
          name: input.account.name,
          ownerUserId: input.account.ownerUserId,
          storageRootPrefix: input.account.storageRootPrefix,
        })
        .returning()

      if (!accountRow) {
        throw new Error('Account was not created.')
      }

      if (input.createdByAdminId) await tx.insert(authEvents).values({
        id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: input.user.id,
        metadata: { action: 'user.create', actorUserId: input.createdByAdminId, role: input.user.role },
      })
      return {
        account: accountFromRow(accountRow),
        user: userFromRow(userRow),
      }
    })

    return result
  }

  async findPasswordCredentialByUserId(userId: string): Promise<PasswordCredential | undefined> {
    const [row] = await this.db
      .select()
      .from(userPasswordCredentials)
      .where(eq(userPasswordCredentials.userId, userId))
      .limit(1)

    return row ? passwordCredentialFromRow(row) : undefined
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
    const timestamp = new Date(input.lastFailedAt)
    const [row] = await this.db
      .update(userPasswordCredentials)
      .set({
        failedLoginCount: input.failedLoginCount,
        failedLoginWindowStartedAt: new Date(input.failedLoginWindowStartedAt),
        lastFailedAt: timestamp,
        lockedUntil: input.lockedUntil ? new Date(input.lockedUntil) : null,
        updatedAt: timestamp,
      })
      .where(eq(userPasswordCredentials.userId, userId))
      .returning()

    if (!row) {
      throw new Error('Password credential was not updated.')
    }

    return passwordCredentialFromRow(row)
  }

  async releaseExpiredBlock(userId: string, nowIso: string): Promise<User | undefined> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(users)
        .set({
          blockedAt: null,
          blockedByUserId: null,
          blockedReason: null,
          blockedUntil: null,
          status: 'active',
          updatedAt: new Date(nowIso),
        })
        .where(and(
          eq(users.id, userId),
          eq(users.status, 'blocked'),
          isNotNull(users.blockedUntil),
          lte(users.blockedUntil, new Date(nowIso)),
        ))
        .returning()

      if (!row) {
        return undefined
      }
      await tx
        .update(accounts)
        .set({ status: 'active', updatedAt: new Date(nowIso) })
        .where(eq(accounts.ownerUserId, userId))
      return userFromRow(row)
    })
  }

  async resetLoginFailures(userId: string, lastUsedAtIso: string): Promise<PasswordCredential> {
    const timestamp = new Date(lastUsedAtIso)
    const [row] = await this.db
      .update(userPasswordCredentials)
      .set({
        failedLoginCount: 0,
        failedLoginWindowStartedAt: null,
        lastFailedAt: null,
        lastUsedAt: timestamp,
        lockedUntil: null,
        updatedAt: timestamp,
      })
      .where(eq(userPasswordCredentials.userId, userId))
      .returning()

    if (!row) {
      throw new Error('Password credential was not updated.')
    }

    return passwordCredentialFromRow(row)
  }

  async findAccountById(accountId: string): Promise<Account | undefined> {
    const [row] = await this.db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1)
    return row ? accountFromRow(row) : undefined
  }

  async findAccountByOwnerUserId(userId: string): Promise<Account | undefined> {
    const [row] = await this.db.select().from(accounts).where(eq(accounts.ownerUserId, userId)).limit(1)
    return row ? accountFromRow(row) : undefined
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | undefined> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1)
    return row ? storedSessionFromRow(row) : undefined
  }

  async findSessionContextByTokenHash(tokenHash: string) {
    const [row] = await this.db.select({ account: accounts, session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .leftJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1)
    if (!row) return undefined
    return {
      ...(row.account ? { account: accountFromRow(row.account) } : {}),
      session: storedSessionFromRow(row.session),
      user: userFromRow(row.user),
    }
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    revokedAtIso: string,
    reason: 'expired' | 'logout' | 'rotation' | 'security',
  ): Promise<void> {
    await this.db
      .update(sessions)
      .set({
        revokedAt: new Date(revokedAtIso),
        revocationReason: reason,
        updatedAt: new Date(revokedAtIso),
      })
      .where(eq(sessions.tokenHash, tokenHash))
  }

  async findUserByEmail(email: string): Promise<User | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.email, email)).limit(1)
    return row ? userFromRow(row) : undefined
  }

  async findUserByPhone(phone: string): Promise<User | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.phone, phone)).limit(1)
    return row ? userFromRow(row) : undefined
  }

  async bindInitialPhone(userId: string, phone: string): Promise<User | undefined> {
    const [row] = await this.db.update(users).set({ phone, updatedAt: new Date() })
      .where(and(eq(users.id, userId), isNull(users.phone))).returning()
    return row ? userFromRow(row) : undefined
  }

  async findUserById(id: string): Promise<User | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1)
    return row ? userFromRow(row) : undefined
  }

  async findUserByUsername(username: string): Promise<User | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.username, username)).limit(1)
    return row ? userFromRow(row) : undefined
  }

  async updatePasswordCredential(
    userId: string,
    passwordHash: string,
    updatedAtIso: string,
  ): Promise<PasswordCredential> {
    const [row] = await this.db
      .update(userPasswordCredentials)
      .set({
        passwordHash,
        passwordVersion: sql`${userPasswordCredentials.passwordVersion} + 1`,
        updatedAt: new Date(updatedAtIso),
      })
      .where(eq(userPasswordCredentials.userId, userId))
      .returning()

    if (!row) {
      throw new Error('Password credential was not updated.')
    }

    return passwordCredentialFromRow(row)
  }

  async createInitialPasswordCredential(input: CreatePasswordCredentialInput): Promise<boolean> {
    const rows = await this.db.insert(userPasswordCredentials).values(input)
      .onConflictDoNothing({ target: userPasswordCredentials.userId }).returning({ userId: userPasswordCredentials.userId })
    return rows.length === 1
  }

  async updateUserAvatar(input: UpdateUserAvatarInput): Promise<User> {
    const [row] = await this.db
      .update(users)
      .set({
        avatarMimeType: input.avatarMimeType,
        avatarStorageKey: input.avatarStorageKey,
        avatarUpdatedAt: new Date(input.avatarUpdatedAt),
        updatedAt: new Date(input.updatedAt),
      })
      .where(eq(users.id, input.userId))
      .returning()

    if (!row) {
      throw new Error('User avatar was not updated.')
    }

    return userFromRow(row)
  }

  async updateUserPreferences(input: UpdateUserPreferencesInput): Promise<User> {
    const [row] = await this.db
      .update(users)
      .set({
        preferredLocale: input.preferredLocale,
        ...(input.preferredTheme ? { preferredTheme: input.preferredTheme } : {}),
        updatedAt: new Date(input.updatedAt),
      })
      .where(eq(users.id, input.userId))
      .returning()

    if (!row) {
      throw new Error('User preferences were not updated.')
    }

    return userFromRow(row)
  }

  async updateUserProfile(input: UpdateUserProfileInput): Promise<User> {
    const [row] = await this.db
      .update(users)
      .set({
        displayName: input.displayName,
        updatedAt: new Date(input.updatedAt),
      })
      .where(eq(users.id, input.userId))
      .returning()

    if (!row) {
      throw new Error('User profile was not updated.')
    }

    return userFromRow(row)
  }
}

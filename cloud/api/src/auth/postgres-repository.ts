import { and, eq, gt, isNull } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'
import { accounts, authSessions, deviceAuthorizations, devices, passwordCredentials, users } from '../db/schema.ts'
import type { AuthRepository, NewAuthorization, NewAuthorizedSession } from './repository.ts'

/** PostgreSQL implementation with row-locked, single-use auth-code and token updates. */
export class PostgresAuthRepository implements AuthRepository {
  readonly #db: CloudDatabase

  constructor(db: CloudDatabase) {
    this.#db = db
  }

  async createAuthorization(input: NewAuthorization): Promise<boolean> {
    const rows = await this.#db.insert(deviceAuthorizations).values({
      id: input.id,
      deviceCodeHash: input.deviceCodeHash,
      userCode: input.userCode,
      pkceChallenge: input.pkceChallenge,
      deviceId: input.deviceId,
      platform: input.platform,
      clientVersion: input.clientVersion,
      expiresAt: input.expiresAt,
    }).onConflictDoNothing().returning({ id: deviceAuthorizations.id })
    return rows.length === 1
  }

  async findAuthorizationByUserCode(userCode: string) {
    const [row] = await this.#db.select({
      id: deviceAuthorizations.id,
      status: deviceAuthorizations.status,
      expiresAt: deviceAuthorizations.expiresAt,
    }).from(deviceAuthorizations).where(eq(deviceAuthorizations.userCode, userCode)).limit(1)
    return row ?? null
  }

  async approveAuthorization(userCode: string, userId: string, codeHash: string, codeExpiresAt: Date, now: Date): Promise<boolean> {
    const rows = await this.#db.update(deviceAuthorizations).set({
      status: 'approved',
      userId,
      authorizationCodeHash: codeHash,
      authorizationCodeExpiresAt: codeExpiresAt,
    }).where(and(
      eq(deviceAuthorizations.userCode, userCode),
      eq(deviceAuthorizations.status, 'pending'),
      gt(deviceAuthorizations.expiresAt, now),
    )).returning({ id: deviceAuthorizations.id })
    return rows.length === 1
  }

  async findAuthorizationByCodeHash(codeHash: string) {
    const [row] = await this.#db.select({
      id: deviceAuthorizations.id,
      userId: deviceAuthorizations.userId,
      deviceId: deviceAuthorizations.deviceId,
      pkceChallenge: deviceAuthorizations.pkceChallenge,
      expiresAt: deviceAuthorizations.expiresAt,
      authorizationCodeExpiresAt: deviceAuthorizations.authorizationCodeExpiresAt,
      authorizationCodeUsedAt: deviceAuthorizations.authorizationCodeUsedAt,
    }).from(deviceAuthorizations).where(and(
      eq(deviceAuthorizations.authorizationCodeHash, codeHash),
      eq(deviceAuthorizations.status, 'approved'),
    )).limit(1)
    if (!row?.userId || !row.authorizationCodeExpiresAt) return null
    return { ...row, userId: row.userId, authorizationCodeExpiresAt: row.authorizationCodeExpiresAt }
  }

  async consumeAuthorizationCodeAndCreateSession(input: NewAuthorizedSession): Promise<boolean> {
    return this.#db.transaction(async (tx) => {
      const [authorization] = await tx.update(deviceAuthorizations).set({
        status: 'consumed',
        authorizationCodeUsedAt: input.codeNow,
      }).where(and(
        eq(deviceAuthorizations.authorizationCodeHash, input.codeHash),
        eq(deviceAuthorizations.deviceId, input.device.device_id),
        eq(deviceAuthorizations.userId, input.userId),
        eq(deviceAuthorizations.status, 'approved'),
        isNull(deviceAuthorizations.authorizationCodeUsedAt),
        gt(deviceAuthorizations.authorizationCodeExpiresAt, input.codeNow),
      )).returning({ userId: deviceAuthorizations.userId })
      if (!authorization?.userId) return false
      await tx.insert(devices).values({
        id: input.device.device_id,
        userId: input.userId,
        platform: input.device.platform,
        arch: input.device.arch,
        clientVersion: input.device.client_version,
        name: input.device.name ?? null,
        lastSeenAt: input.now,
        revokedAt: null,
      }).onConflictDoUpdate({
        target: devices.id,
        set: {
          userId: input.userId,
          platform: input.device.platform,
          arch: input.device.arch,
          clientVersion: input.device.client_version,
          name: input.device.name ?? null,
          lastSeenAt: input.now,
          revokedAt: null,
        },
      })
      await tx.update(authSessions).set({ revokedAt: input.now, updatedAt: input.now }).where(and(
        eq(authSessions.deviceId, input.device.device_id),
        isNull(authSessions.revokedAt),
      ))
      await tx.insert(authSessions).values({
        id: input.id,
        userId: input.userId,
        deviceId: input.device.device_id,
        refreshTokenHash: input.refreshTokenHash,
        expiresAt: input.expiresAt,
        createdAt: input.now,
        updatedAt: input.now,
      })
      return true
    })
  }

  async findCredential(username: string) {
    const [row] = await this.#db.select({
      userId: passwordCredentials.userId,
      passwordHash: passwordCredentials.passwordHash,
    }).from(passwordCredentials)
      .innerJoin(users, eq(users.id, passwordCredentials.userId))
      .where(eq(users.email, username)).limit(1)
    return row ?? null
  }

  async rotateRefreshToken(oldHash: string, deviceId: string, nextHash: string, expiresAt: Date, now: Date) {
    return this.#db.transaction(async (tx) => {
      const [session] = await tx.select({
        id: authSessions.id,
        userId: authSessions.userId,
        deviceId: authSessions.deviceId,
        expiresAt: authSessions.expiresAt,
        revokedAt: authSessions.revokedAt,
      }).from(authSessions).where(eq(authSessions.refreshTokenHash, oldHash)).for('update').limit(1)
      if (!session || session.deviceId !== deviceId || session.revokedAt || session.expiresAt <= now) return null
      const rows = await tx.update(authSessions).set({
        refreshTokenHash: nextHash,
        expiresAt,
        updatedAt: now,
      }).where(and(
        eq(authSessions.id, session.id),
        eq(authSessions.refreshTokenHash, oldHash),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now),
      )).returning({ id: authSessions.id })
      if (rows.length !== 1) return null
      await tx.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, deviceId))
      return { id: session.id, userId: session.userId, deviceId: session.deviceId }
    })
  }

  async findRefreshSession(refreshTokenHash: string, deviceId: string, now: Date) {
    const [session] = await this.#db.select({
      id: authSessions.id,
      userId: authSessions.userId,
      deviceId: authSessions.deviceId,
    }).from(authSessions).where(and(
      eq(authSessions.refreshTokenHash, refreshTokenHash),
      eq(authSessions.deviceId, deviceId),
      isNull(authSessions.revokedAt),
      gt(authSessions.expiresAt, now),
    )).limit(1)
    return session ?? null
  }

  async revokeRefreshToken(refreshTokenHash: string, now: Date): Promise<void> {
    await this.#db.update(authSessions).set({ revokedAt: now, updatedAt: now }).where(and(
      eq(authSessions.refreshTokenHash, refreshTokenHash),
      isNull(authSessions.revokedAt),
    ))
  }

  async findProfile(userId: string) {
    const [row] = await this.#db.select({
      userId: users.id,
      displayName: users.displayName,
      avatarUrl: users.avatarUrl,
      accountId: accounts.id,
      membershipTier: accounts.membershipTier,
    }).from(users).innerJoin(accounts, eq(accounts.ownerUserId, users.id)).where(eq(users.id, userId)).limit(1)
    return row ?? null
  }

  async isSessionActive(sessionId: string, userId: string, deviceId: string, now: Date): Promise<boolean> {
    const [row] = await this.#db.select({ id: authSessions.id }).from(authSessions).innerJoin(
      devices,
      and(eq(devices.id, authSessions.deviceId), isNull(devices.revokedAt)),
    ).where(and(
      eq(authSessions.id, sessionId),
      eq(authSessions.userId, userId),
      eq(authSessions.deviceId, deviceId),
      isNull(authSessions.revokedAt),
      gt(authSessions.expiresAt, now),
    )).limit(1)
    return row !== undefined
  }
}

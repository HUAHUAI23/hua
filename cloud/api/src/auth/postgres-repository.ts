import { and, asc, eq, gt, isNull } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'
import { accounts, authSessions, deviceAuthorizations, devices, passwordCredentials, users } from '../db/schema.ts'
import type { AuthRepository, NewAuthorization, NewAuthorizedSession } from './repository.ts'

/** Both the account and its owner must be active in the caller's snapshot. */
export async function isActiveAccount(db: Pick<CloudDatabase, 'select'>, accountId: string) {
  const [row] = await db.select({ id: accounts.id }).from(accounts)
    .innerJoin(users, eq(users.id, accounts.ownerUserId))
    .where(and(eq(accounts.id, accountId), eq(accounts.status, 'active'), eq(users.status, 'active')))
  return Boolean(row)
}

function pendingAuthorization(userCode: string, now: Date, flow: string) {
  return and(
    eq(deviceAuthorizations.userCode, userCode),
    eq(deviceAuthorizations.flow, flow),
    eq(deviceAuthorizations.status, 'pending'),
    gt(deviceAuthorizations.expiresAt, now),
  )
}

/** PostgreSQL implementation with row-locked, single-use auth-code and token updates. */
export class PostgresAuthRepository implements AuthRepository {
  readonly #db: CloudDatabase

  constructor(db: CloudDatabase) {
    this.#db = db
  }

  async createAuthorization(input: NewAuthorization): Promise<boolean> {
    const rows = await this.#db.insert(deviceAuthorizations).values({
      id: input.id,
      flow: input.flow,
      createdAt: input.createdAt,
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
    const [row] = await this.#db.select().from(deviceAuthorizations).where(eq(deviceAuthorizations.userCode, userCode)).limit(1)
    return row ?? null
  }

  async findPollAuthorization(deviceCodeHash: string) {
    const [row] = await this.#db.select().from(deviceAuthorizations).where(and(
      eq(deviceAuthorizations.flow, 'poll'), eq(deviceAuthorizations.deviceCodeHash, deviceCodeHash),
    )).limit(1)
    return row ?? null
  }

  async expireAuthorization(userCode: string, now: Date, flow: NewAuthorization['flow']): Promise<boolean> {
    const rows = await this.#db.update(deviceAuthorizations).set({
      status: flow === 'poll' ? 'denied' : 'expired', expiresAt: flow === 'poll' ? undefined : now,
    }).where(pendingAuthorization(userCode, now, flow)).returning({ id: deviceAuthorizations.id })
    return rows.length === 1
  }

  async approveAuthorization(userCode: string, userId: string, codeHash: string | null, codeExpiresAt: Date, now: Date): Promise<boolean> {
    const rows = await this.#db.update(deviceAuthorizations).set({
      status: 'approved',
      userId,
      authorizationCodeHash: codeHash,
      authorizationCodeExpiresAt: codeExpiresAt,
    }).where(pendingAuthorization(userCode, now, codeHash === null ? 'poll' : 'callback')).returning({ id: deviceAuthorizations.id })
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
      // Lock in the same order as revocation before consuming a previously approved grant.
      await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, input.device.device_id)).for('update')
      const [authorization] = await tx.update(deviceAuthorizations).set({
        status: 'consumed',
        authorizationCodeUsedAt: input.codeNow,
      }).where(and(
        eq(deviceAuthorizations.flow, input.flow),
        eq(input.flow === 'poll' ? deviceAuthorizations.deviceCodeHash : deviceAuthorizations.authorizationCodeHash, input.codeHash),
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

  async listDevices(userId: string, after: string | undefined, limit: number) {
    return this.#db.select({
      deviceId: devices.id,
      platform: devices.platform,
      arch: devices.arch,
      clientVersion: devices.clientVersion,
      name: devices.name,
      lastSeenAt: devices.lastSeenAt,
    }).from(devices).where(and(
      eq(devices.userId, userId),
      isNull(devices.revokedAt),
      after ? gt(devices.id, after) : undefined,
    )).orderBy(asc(devices.id)).limit(limit)
  }

  async revokeDevice(userId: string, deviceId: string, now: Date) {
    return this.#db.transaction(async tx => {
      const owned = and(eq(devices.id, deviceId), eq(devices.userId, userId))
      const [device] = await tx.select({ revokedAt: devices.revokedAt }).from(devices).where(owned).for('update')
      if (!device) return false
      await tx.update(deviceAuthorizations).set({ status: 'expired' }).where(and(
        eq(deviceAuthorizations.deviceId, deviceId), eq(deviceAuthorizations.userId, userId),
        eq(deviceAuthorizations.status, 'approved'),
      ))
      if (device.revokedAt) return true
      await tx.update(devices).set({ revokedAt: now }).where(owned)
      await tx.update(authSessions).set({ revokedAt: now, updatedAt: now }).where(and(
        eq(authSessions.deviceId, deviceId),
        eq(authSessions.userId, userId),
        isNull(authSessions.revokedAt),
      ))
      return true
    })
  }

  async findCredential(username: string) {
    const [row] = await this.#db.select({
      userId: passwordCredentials.userId,
      passwordHash: passwordCredentials.passwordHash,
    }).from(passwordCredentials)
      .innerJoin(users, eq(users.id, passwordCredentials.userId))
      .innerJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(and(eq(users.email, username), eq(users.status, 'active'), eq(accounts.status, 'active'))).limit(1)
    return row ?? null
  }

  async rotateRefreshToken(oldHash: string, deviceId: string, nextHash: string, expiresAt: Date, now: Date) {
    return this.#db.transaction(async (tx) => {
      // Login, rotation and revocation all lock the device before its sessions.
      const [device] = await tx.select({ userId: devices.userId }).from(devices)
        .where(and(eq(devices.id, deviceId), isNull(devices.revokedAt))).for('update')
      if (!device) return null
      const [session] = await tx.update(authSessions).set({
        refreshTokenHash: nextHash,
        expiresAt,
        updatedAt: now,
      }).where(and(
        eq(authSessions.deviceId, deviceId),
        eq(authSessions.userId, device.userId),
        eq(authSessions.refreshTokenHash, oldHash),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now),
      )).returning({ id: authSessions.id, userId: authSessions.userId, deviceId: authSessions.deviceId })
      if (!session) return null
      await tx.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, deviceId))
      return session
    })
  }

  async findRefreshSession(refreshTokenHash: string, deviceId: string, now: Date) {
    const [session] = await this.#db.select({
      id: authSessions.id,
      userId: authSessions.userId,
      deviceId: authSessions.deviceId,
    }).from(authSessions).innerJoin(devices, and(
      eq(devices.id, authSessions.deviceId), eq(devices.userId, authSessions.userId), isNull(devices.revokedAt),
    )).where(and(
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
    }).from(users).innerJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(and(eq(users.id, userId), eq(users.status, 'active'), eq(accounts.status, 'active'))).limit(1)
    return row ?? null
  }

  async isSessionActive(sessionId: string, userId: string, deviceId: string, now: Date): Promise<boolean> {
    const [row] = await this.#db.select({ id: authSessions.id }).from(authSessions).innerJoin(
      devices,
      and(eq(devices.id, authSessions.deviceId), eq(devices.userId, authSessions.userId), isNull(devices.revokedAt)),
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

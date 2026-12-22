import type { AccountProfile, AuthRepository, NewAuthorization, NewAuthorizedSession, NewSession } from '../src/auth/repository.ts'
import { AuthService } from '../src/auth/service.ts'
import { createApiApp, type ApiDependencies } from '../src/app.ts'
import type { RateLimiter } from '../src/rate-limit.ts'

const userId = '019b0000-0000-7000-8000-000000000001'
const accountId = '019b0000-0000-7000-8000-000000000002'
export class RouteRepository implements AuthRepository {
  readonly profiles = new Map<string, AccountProfile>([[userId, {
    userId, accountId, displayName: 'Hua Test', avatarUrl: null, membershipTier: 'free',
  }]])
  readonly devices = new Map<string, NewSession & { revokedAt?: Date }>()
  readonly attempts = new Map<string, NewAuthorization & {
    status: string
    userId?: string
    codeHash?: string
    codeExpiresAt?: Date
    usedAt?: Date
  }>()
  readonly sessions = new Map<string, { id: string; userId: string; deviceId: string; expiresAt: Date; revokedAt?: Date }>()

  async createAuthorization(input: NewAuthorization): Promise<boolean> {
    this.attempts.set(input.id, { ...input, status: 'pending' })
    return true
  }

  async findAuthorizationByUserCode(userCode: string) {
    const row = [...this.attempts.values()].find((attempt) => attempt.userCode === userCode)
    return row ? { id: row.id, deviceId: row.deviceId, status: row.status, expiresAt: row.expiresAt } : null
  }

  async expireAuthorization(userCode: string, now: Date): Promise<boolean> {
    const row = [...this.attempts.values()].find(attempt => attempt.userCode === userCode)
    if (!row || row.status !== 'pending' || row.expiresAt <= now) return false
    row.status = 'expired'
    row.expiresAt = now
    return true
  }

  async approveAuthorization(userCode: string, authorizedUserId: string, codeHash: string, codeExpiresAt: Date, now: Date): Promise<boolean> {
    const row = [...this.attempts.values()].find((attempt) => attempt.userCode === userCode)
    if (!row || row.status !== 'pending' || row.expiresAt <= now) return false
    Object.assign(row, { status: 'approved', userId: authorizedUserId, codeHash, codeExpiresAt })
    return true
  }

  async findAuthorizationByCodeHash(codeHash: string) {
    const row = [...this.attempts.values()].find((attempt) => attempt.codeHash === codeHash)
    if (!row?.userId || !row.codeExpiresAt) return null
    return {
      id: row.id,
      userId: row.userId,
      deviceId: row.deviceId,
      pkceChallenge: row.pkceChallenge,
      expiresAt: row.expiresAt,
      authorizationCodeExpiresAt: row.codeExpiresAt,
      authorizationCodeUsedAt: row.usedAt ?? null,
    }
  }

  async consumeAuthorizationCodeAndCreateSession(input: NewAuthorizedSession): Promise<boolean> {
    const { codeHash, codeNow: now } = input
    const row = [...this.attempts.values()].find((attempt) => attempt.codeHash === codeHash)
    if (!row?.userId || !row.codeExpiresAt || row.deviceId !== input.device.device_id || row.status !== 'approved' || row.usedAt || row.codeExpiresAt <= now) return false
    row.status = 'consumed'
    row.usedAt = now
    await this.createSession(input)
    return true
  }

  async findCredential(username: string) {
    return username === 'test@example.com' ? { userId, passwordHash: 'test-password-hash' } : null
  }

  async listDevices(owner: string, after: string | undefined, limit: number) {
    return [...this.devices.values()]
      .filter(row => row.userId === owner && !row.revokedAt && (!after || row.device.device_id > after))
      .sort((a, b) => a.device.device_id.localeCompare(b.device.device_id))
      .slice(0, limit)
      .map(({ device, now }) => ({
        deviceId: device.device_id, platform: device.platform, arch: device.arch,
        clientVersion: device.client_version, name: device.name ?? null, lastSeenAt: now,
      }))
  }

  async revokeDevice(owner: string, id: string, now: Date) {
    const device = this.devices.get(owner + id)
    if (!device) return false
    device.revokedAt ??= now
    for (const session of this.sessions.values()) {
      if (session.userId === owner && session.deviceId === id) session.revokedAt ??= now
    }
    return true
  }

  async createSession(input: NewSession): Promise<void> {
    await this.revokeDevice(input.userId, input.device.device_id, input.now)
    this.devices.set(input.userId + input.device.device_id, input)
    this.sessions.set(input.refreshTokenHash, {
      id: input.id,
      userId: input.userId,
      deviceId: input.device.device_id,
      expiresAt: input.expiresAt,
    })
  }

  async rotateRefreshToken(oldHash: string, requestedDeviceId: string, nextHash: string, expiresAt: Date, now: Date) {
    const session = this.sessions.get(oldHash)
    if (!session || session.deviceId !== requestedDeviceId || session.revokedAt || session.expiresAt <= now) return null
    const device = this.devices.get(session.userId + requestedDeviceId)
    if (!device || device.revokedAt) return null
    device.now = now
    this.sessions.delete(oldHash)
    session.expiresAt = expiresAt
    this.sessions.set(nextHash, session)
    return { id: session.id, userId: session.userId, deviceId: session.deviceId }
  }

  async findRefreshSession(refreshTokenHash: string, requestedDeviceId: string, now: Date) {
    const session = this.sessions.get(refreshTokenHash)
    if (!session || session.deviceId !== requestedDeviceId || session.revokedAt || session.expiresAt <= now) return null
    return { id: session.id, userId: session.userId, deviceId: session.deviceId }
  }

  async revokeRefreshToken(refreshTokenHash: string, now: Date): Promise<void> {
    const session = this.sessions.get(refreshTokenHash)
    if (session) session.revokedAt = now
  }

  async findProfile(requestedUserId: string) {
    return this.profiles.get(requestedUserId) ?? null
  }

  async isSessionActive(sessionId: string, requestedUserId: string, requestedDeviceId: string, now: Date): Promise<boolean> {
    return [...this.sessions.values()].some((session) => session.id === sessionId
      && session.userId === requestedUserId
      && session.deviceId === requestedDeviceId
      && !session.revokedAt
      && session.expiresAt > now)
  }
}

export function createAuthFixture(now = new Date('2026-12-14T00:00:00.000Z')) {
  const repository = new RouteRepository()
  return { ...createAuthApp(repository, now), repository }
}

export function createAuthApp(
  repository: AuthRepository, now: Date, sms?: ApiDependencies['sms'], smsCaptchaPng?: ApiDependencies['smsCaptchaPng'],
  listPlans?: ApiDependencies['listPlans'],
) {
  const auth = new AuthService(repository, {
    verify: async (password, hash) => password === 'correct-password' && hash === 'test-password-hash',
  }, {
    publicBaseUrl: 'https://cloud.example.test',
    issuer: 'https://cloud.example.test',
    audience: 'hua-desktop',
    jwtSecret: crypto.getRandomValues(new Uint8Array(32)),
  }, () => new Date(now))
  const windows = new Map<string, { count: number; until: number }>()
  const rateLimiter: RateLimiter = {
    async consume(key, limit, seconds) {
      const time = now.getTime()
      let entry = windows.get(key)
      if (!entry || entry.until <= time) {
        entry = { count: 0, until: time + seconds * 1000 }
        windows.set(key, entry)
      }
      entry.count++
      return { allowed: entry.count <= limit, retryAfterSeconds: Math.ceil((entry.until - time) / 1000) }
    },
  }
  return {
    auth, rateLimiter,
    app: createApiApp({
      auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true,
      ...(smsCaptchaPng && { smsCaptchaPng }),
      clientIp: () => '192.0.2.1',
      ...(sms && { sms }),
      ...(listPlans && { listPlans }),
    }),
  }
}

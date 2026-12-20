import type { AccountProfile, AuthRepository, NewAuthorization, NewAuthorizedSession, NewSession } from '../src/auth/repository.ts'
import { AuthService } from '../src/auth/service.ts'
import { createApiApp } from '../src/app.ts'
import type { RateLimiter } from '../src/rate-limit.ts'

const userId = '019b0000-0000-7000-8000-000000000001'
const accountId = '019b0000-0000-7000-8000-000000000002'
class RouteRepository implements AuthRepository {
  readonly profiles = new Map<string, AccountProfile>([[userId, {
    userId, accountId, displayName: 'Hua Test', avatarUrl: null, membershipTier: 'free',
  }]])
  readonly devices = new Map<string, NewSession>()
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
    return row ? { id: row.id, status: row.status, expiresAt: row.expiresAt } : null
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

  async createSession(input: NewSession): Promise<void> {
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
  const auth = new AuthService(repository, {
    verify: async (password, hash) => password === 'correct-password' && hash === 'test-password-hash',
  }, {
    publicBaseUrl: 'https://cloud.example.test',
    issuer: 'https://cloud.example.test',
    audience: 'hua-desktop',
    jwtSecret: crypto.getRandomValues(new Uint8Array(32)),
  }, () => new Date(now))
  const rateLimiter: RateLimiter = {
    consume: async () => ({ allowed: true, retryAfterSeconds: 60 }),
  }
  return {
    auth, repository,
    app: createApiApp({ auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true }),
  }
}

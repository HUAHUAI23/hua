import { describe, expect, it } from 'bun:test'
import type { DeviceInfo } from './contracts.ts'
import { hashOpaqueToken, pkceS256 } from './crypto.ts'
import { AuthService } from './service.ts'
import type {
  AccountProfile,
  AuthRepository,
  AuthorizationCodeRecord,
  NewAuthorization,
  NewAuthorizedSession,
  NewSession,
  PasswordHasher,
  RefreshSession,
  UserCredential,
} from './repository.ts'

const startTime = new Date('2026-12-14T00:00:00.000Z')
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const userId = '019b0000-0000-7000-8000-000000000001'
const accountId = '019b0000-0000-7000-8000-000000000002'
const deviceId = '019b0000-0000-7000-8000-000000000003'
const profile: AccountProfile = {
  userId,
  displayName: 'Hua Test',
  avatarUrl: null,
  accountId,
  membershipTier: 'free',
}
const device: DeviceInfo = {
  device_id: deviceId,
  platform: 'linux',
  arch: 'x64',
  client_version: '0.2.3-alpha.4',
  name: 'Test desktop',
}
const client = { deviceId, platform: 'linux' as const, clientVersion: device.client_version }

class MemoryAuthRepository implements AuthRepository {
  readonly attempts = new Map<string, NewAuthorization & { status: string; userId?: string; codeHash?: string; codeExpiresAt?: Date; usedAt?: Date }>()
  readonly sessions = new Map<string, { id: string; userId: string; deviceId: string; expiresAt: Date; revokedAt?: Date }>()
  readonly credentials = new Map<string, UserCredential>()
  currentTime = new Date(startTime)
  profileError: Error | null = null

  async createAuthorization(input: NewAuthorization): Promise<boolean> {
    if ([...this.attempts.values()].some((attempt) => attempt.userCode === input.userCode)) return false
    this.attempts.set(input.id, { ...input, status: 'pending' })
    return true
  }

  async findAuthorizationByUserCode(userCode: string) {
    const row = [...this.attempts.values()].find((attempt) => attempt.userCode === userCode)
    return row ? { id: row.id, status: row.status, expiresAt: row.expiresAt } : null
  }

  async approveAuthorization(userCode: string, approvedUserId: string, codeHash: string, codeExpiresAt: Date, now: Date): Promise<boolean> {
    const row = [...this.attempts.values()].find((attempt) => attempt.userCode === userCode)
    if (!row || row.status !== 'pending' || row.expiresAt <= now) return false
    Object.assign(row, { status: 'approved', userId: approvedUserId, codeHash, codeExpiresAt })
    return true
  }

  async findAuthorizationByCodeHash(codeHash: string): Promise<AuthorizationCodeRecord | null> {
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
    this.sessions.set(input.refreshTokenHash, {
      id: input.id,
      userId: row.userId,
      deviceId: input.device.device_id,
      expiresAt: input.expiresAt,
    })
    return true
  }

  async findCredential(username: string): Promise<UserCredential | null> {
    return this.credentials.get(username) ?? null
  }

  async createSession(input: NewSession): Promise<void> {
    this.sessions.set(input.refreshTokenHash, {
      id: input.id,
      userId: input.userId,
      deviceId: input.device.device_id,
      expiresAt: input.expiresAt,
    })
  }

  async rotateRefreshToken(oldHash: string, requestedDeviceId: string, nextHash: string, expiresAt: Date, now: Date): Promise<RefreshSession | null> {
    const session = this.sessions.get(oldHash)
    if (!session || session.deviceId !== requestedDeviceId || session.revokedAt || session.expiresAt <= now) return null
    this.sessions.delete(oldHash)
    session.expiresAt = expiresAt
    this.sessions.set(nextHash, session)
    return { id: session.id, userId: session.userId, deviceId: session.deviceId }
  }

  async findRefreshSession(refreshTokenHash: string, requestedDeviceId: string, now: Date): Promise<RefreshSession | null> {
    const session = this.sessions.get(refreshTokenHash)
    if (!session || session.deviceId !== requestedDeviceId || session.revokedAt || session.expiresAt <= now) return null
    return { id: session.id, userId: session.userId, deviceId: session.deviceId }
  }

  async revokeRefreshToken(refreshTokenHash: string, now: Date): Promise<void> {
    const session = this.sessions.get(refreshTokenHash)
    if (session) session.revokedAt = now
  }

  async findProfile(requestedUserId: string): Promise<AccountProfile | null> {
    if (this.profileError) {
      const error = this.profileError
      this.profileError = null
      throw error
    }
    return requestedUserId === profile.userId ? profile : null
  }

  async isSessionActive(sessionId: string, requestedUserId: string, requestedDeviceId: string, now: Date): Promise<boolean> {
    return [...this.sessions.values()].some((session) => session.id === sessionId
      && session.userId === requestedUserId
      && session.deviceId === requestedDeviceId
      && !session.revokedAt
      && session.expiresAt > now)
  }
}

const passwordHasher: PasswordHasher = {
  verify: async (password, hash) => password === 'correct-password' && hash === 'hashed-password',
}

function createHarness(jwtSecret: Uint8Array = new TextEncoder().encode('an-example-secret-that-is-at-least-32-bytes-long')) {
  const repository = new MemoryAuthRepository()
  repository.credentials.set('test@example.com', { userId, passwordHash: 'hashed-password' })
  let now = new Date(startTime)
  const auth = new AuthService(repository, passwordHasher, {
    publicBaseUrl: 'https://cloud.example.test',
    issuer: 'https://cloud.example.test',
    audience: 'hua-desktop',
    jwtSecret,
  }, () => new Date(now))
  return { auth, repository, advance: (ms: number) => { now = new Date(now.getTime() + ms) } }
}

describe('CLD-0 authentication service', () => {
  it('creates a ten-minute authorization with only a digest of the opaque device code', async () => {
    const { auth, repository } = createHarness()
    const response = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    const saved = [...repository.attempts.values()][0]
    if (!saved) throw new Error('Expected authorization attempt to be persisted')
    expect(response.expires_in).toBe(600)
    expect(response.verify_url).toBe('https://cloud.example.test/auth/authorize')
    expect(response.device_code).not.toBe(saved?.deviceCodeHash)
    expect(saved.deviceCodeHash).toBe(hashOpaqueToken(response.device_code))
    expect(saved.expiresAt.getTime() - startTime.getTime()).toBe(600_000)
  })

  it('requires valid account credentials without revealing an unknown user', async () => {
    const { auth } = createHarness()
    expect(await auth.authenticateUser('TEST@example.com', 'correct-password')).toEqual({ userId })
    await expect(auth.authenticateUser('missing@example.com', 'wrong')).rejects.toMatchObject({ code: 'HUA_AUTH_CREDENTIALS_INVALID' })
    await expect(auth.authenticateUser('test@example.com', 'wrong')).rejects.toMatchObject({ code: 'HUA_AUTH_CREDENTIALS_INVALID' })
  })

  it('checks PKCE and device identity, consumes the browser code once, and rotates refresh tokens', async () => {
    const { auth, repository } = createHarness()
    const authorization = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    const callbackCode = await auth.approveDevice(authorization.user_code, userId)

    await expect(auth.exchangeAuthorizationCode({
      code: callbackCode,
      verifier: `${verifier}x`,
      device,
      client,
    })).rejects.toMatchObject({ code: 'HUA_AUTH_PKCE_INVALID' })

    const mismatchedClient = { ...client, deviceId: '019b0000-0000-7000-8000-000000000004' }
    await expect(auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client: mismatchedClient }))
      .rejects.toMatchObject({ code: 'HUA_AUTH_DEVICE_INVALID' })

    const firstTokens = await auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client })
    expect(firstTokens.token_type).toBe('Bearer')
    expect(firstTokens.expires_in).toBe(3_600)
    expect(firstTokens.refresh_expires_in).toBe(7_776_000)
    await expect(auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client }))
      .rejects.toMatchObject({ code: 'HUA_AUTH_CODE_USED' })

    const profileResult = await auth.currentAccount(firstTokens.access_token)
    expect(profileResult.membershipTier).toBe('free')
    const rotated = await auth.rotateRefreshToken(firstTokens.refresh_token, client)
    expect(rotated.refresh_token).not.toBe(firstTokens.refresh_token)
    await expect(auth.rotateRefreshToken(firstTokens.refresh_token, client))
      .rejects.toMatchObject({ code: 'HUA_AUTH_REFRESH_INVALID' })
    expect(await auth.currentAccount(rotated.access_token)).toMatchObject({ userId, accountId })
    await auth.revokeRefreshToken(rotated.refresh_token)
    await expect(auth.currentAccount(rotated.access_token)).rejects.toMatchObject({ code: 'HUA_AUTH_TOKEN_INVALID' })
    await auth.revokeRefreshToken('missing-refresh-token')
    expect(await repository.isSessionActive('missing', userId, deviceId, startTime)).toBe(false)
  })

  it('expires device authorization and access tokens at their stated times', async () => {
    const { auth, advance } = createHarness()
    const authorization = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    advance(600_000)
    await expect(auth.assertPendingDevice(authorization.user_code)).rejects.toMatchObject({ code: 'HUA_AUTH_DEVICE_EXPIRED' })
    await expect(auth.approveDevice(authorization.user_code, userId)).rejects.toMatchObject({ code: 'HUA_AUTH_DEVICE_EXPIRED' })
  })

  it('keeps an authorization code usable when profile lookup fails before session creation', async () => {
    const { auth, repository } = createHarness()
    const authorization = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    const callbackCode = await auth.approveDevice(authorization.user_code, userId)
    repository.profileError = new Error('temporary profile lookup failure')

    await expect(auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client })).rejects.toThrow('temporary profile lookup failure')
    const attempt = [...repository.attempts.values()][0]
    expect(attempt?.usedAt).toBeUndefined()
    expect(repository.sessions.size).toBe(0)
    await expect(auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client })).resolves.toMatchObject({ token_type: 'Bearer' })
  })

  it('does not consume an authorization code when access-token signing fails', async () => {
    const signingFailure = new Proxy(new TextEncoder().encode('an-example-secret-that-is-at-least-32-bytes-long'), {
      get() { throw new Error('temporary signing failure') },
    })
    const { auth, repository } = createHarness(signingFailure)
    const authorization = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    const callbackCode = await auth.approveDevice(authorization.user_code, userId)

    await expect(auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client })).rejects.toThrow('temporary signing failure')
    const attempt = [...repository.attempts.values()][0]
    expect(attempt?.usedAt).toBeUndefined()
    expect(repository.sessions.size).toBe(0)
  })

  it('keeps the previous refresh token usable when profile lookup fails before rotation', async () => {
    const { auth, repository } = createHarness()
    const authorization = await auth.createDeviceAuthorization({ pkceChallenge: pkceS256(verifier), client })
    const callbackCode = await auth.approveDevice(authorization.user_code, userId)
    const tokens = await auth.exchangeAuthorizationCode({ code: callbackCode, verifier, device, client })
    const oldHash = hashOpaqueToken(tokens.refresh_token)
    repository.profileError = new Error('temporary profile lookup failure')

    await expect(auth.rotateRefreshToken(tokens.refresh_token, client)).rejects.toThrow('temporary profile lookup failure')
    expect(repository.sessions.has(oldHash)).toBe(true)
    const rotated = await auth.rotateRefreshToken(tokens.refresh_token, client)
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token)
  })

  it('signs short browser sessions for one-use consent', async () => {
    const { auth, advance } = createHarness()
    const token = await auth.createBrowserSession({ userId })
    expect(await auth.readBrowserSession(token)).toEqual({ userId })
    advance(900_000)
    expect(await auth.readBrowserSession(token)).toBeNull()
  })
})

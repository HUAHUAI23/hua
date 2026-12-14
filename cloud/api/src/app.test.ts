import { describe, expect, it } from 'bun:test'
import type { DeviceInfo } from './auth/contracts.ts'
import { pkceS256 } from './auth/crypto.ts'
import type { AuthRepository, NewAuthorization, NewAuthorizedSession, NewSession } from './auth/repository.ts'
import { AuthService } from './auth/service.ts'
import { createApiApp } from './app.ts'
import type { RateLimiter } from './rate-limit.ts'

const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const userId = '019b0000-0000-7000-8000-000000000001'
const accountId = '019b0000-0000-7000-8000-000000000002'
const deviceId = '019b0000-0000-7000-8000-000000000003'
const device: DeviceInfo = {
  device_id: deviceId,
  platform: 'linux',
  arch: 'x64',
  client_version: '0.2.3-alpha.4',
  name: 'Hua test desktop',
}
const clientHeaders = {
  'X-Hua-Device-Id': deviceId,
  'X-Client-Platform': 'linux',
  'X-Client-Version': device.client_version,
}

class RouteRepository implements AuthRepository {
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
    return requestedUserId === userId ? {
      userId,
      displayName: 'Hua Test',
      avatarUrl: null,
      accountId,
      membershipTier: 'free',
    } : null
  }

  async isSessionActive(sessionId: string, requestedUserId: string, requestedDeviceId: string, now: Date): Promise<boolean> {
    return [...this.sessions.values()].some((session) => session.id === sessionId
      && session.userId === requestedUserId
      && session.deviceId === requestedDeviceId
      && !session.revokedAt
      && session.expiresAt > now)
  }
}

function setup() {
  const now = new Date('2026-12-14T00:00:00.000Z')
  const repository = new RouteRepository()
  const auth = new AuthService(repository, {
    verify: async (password, hash) => password === 'correct-password' && hash === 'test-password-hash',
  }, {
    publicBaseUrl: 'https://cloud.example.test',
    issuer: 'https://cloud.example.test',
    audience: 'hua-desktop',
    jwtSecret: new TextEncoder().encode('route-test-secret-has-more-than-thirty-two-bytes'),
  }, () => new Date(now))
  const rateLimiter: RateLimiter = {
    consume: async () => ({ allowed: true, retryAfterSeconds: 60 }),
  }
  return {
    repository,
    app: createApiApp({ auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true }),
  }
}

describe('Cloud API routes', () => {
  it('runs the browser consent flow, callback exchange, account read, and refresh rotation', async () => {
    const { app } = setup()
    const deviceResponse = await app.request('/v1/auth/device', {
      method: 'POST',
      headers: { ...clientHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pkce_challenge: pkceS256(verifier) }),
    })
    expect(deviceResponse.status).toBe(201)
    const authorization = await deviceResponse.json() as { user_code: string; verify_url: string; expires_in: number }
    expect(authorization).toMatchObject({ verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600 })

    const loginPage = await app.request(`/auth/authorize?user_code=${authorization.user_code}`)
    expect(loginPage.status).toBe(200)
    expect(await loginPage.text()).toContain('Sign in to your Hua account')

    const loginResponse = await app.request('/auth/login', {
      method: 'POST',
      headers: {
        Origin: 'https://cloud.example.test',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ username: 'test@example.com', password: 'correct-password', user_code: authorization.user_code }),
    })
    expect(loginResponse.status).toBe(303)
    expect(loginResponse.headers.get('location')).toContain('/auth/authorize?user_code=')
    const cookieHeader = loginResponse.headers.get('set-cookie')
    if (!cookieHeader) throw new Error('Expected browser login session cookie')
    expect(cookieHeader).toContain('HttpOnly')
    expect(cookieHeader).toContain('SameSite=Lax')
    expect(cookieHeader).toContain('Secure')
    const cookie = cookieHeader.split(';', 1)[0]
    if (!cookie) throw new Error('Expected browser login session cookie value')

    const consentPage = await app.request(`/auth/authorize?user_code=${authorization.user_code}`, { headers: { Cookie: cookie } })
    expect(await consentPage.text()).toContain('Authorize this device?')
    const consentResponse = await app.request('/auth/authorize', {
      method: 'POST',
      headers: {
        Origin: 'https://cloud.example.test',
        Cookie: cookie,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ user_code: authorization.user_code }),
    })
    expect(consentResponse.status).toBe(303)
    const callback = new URL(consentResponse.headers.get('location') ?? '')
    expect(callback.protocol).toBe('hua:')
    expect(callback.hostname).toBe('auth')
    const code = callback.searchParams.get('code')
    if (!code) throw new Error('Expected callback code')

    const tokenResponse = await app.request('/v1/auth/token', {
      method: 'POST',
      headers: { ...clientHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, pkce_verifier: verifier, device_info: device }),
    })
    expect(tokenResponse.status).toBe(200)
    const tokens = await tokenResponse.json() as { access_token: string; refresh_token: string }

    const meResponse = await app.request('/v1/me', {
      headers: { ...clientHeaders, Authorization: `Bearer ${tokens.access_token}` },
    })
    expect(meResponse.status).toBe(200)
    expect(await meResponse.json()).toEqual({
      user: { id: userId, display_name: 'Hua Test', avatar_url: null },
      account: { id: accountId },
      membership: { tier: 'free' },
    })

    const refreshResponse = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: { ...clientHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: tokens.refresh_token }),
    })
    expect(refreshResponse.status).toBe(200)
    const rotatedTokens = await refreshResponse.json() as { access_token: string; refresh_token: string }

    const logoutResponse = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
    })
    expect(logoutResponse.status).toBe(204)
    expect(await logoutResponse.text()).toBe('')
    const repeatedLogout = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
    })
    expect(repeatedLogout.status).toBe(204)
    const refreshAfterLogout = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: { ...clientHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
    })
    expect(refreshAfterLogout.status).toBe(401)
    const unknownLogout = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'a-token-that-does-not-exist-and-is-long-enough' }),
    })
    expect(unknownLogout.status).toBe(204)
    const malformedLogout = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'short' }),
    })
    expect(malformedLogout.status).toBe(400)

    const afterLogout = await app.request('/v1/me', {
      headers: { ...clientHeaders, Authorization: `Bearer ${rotatedTokens.access_token}` },
    })
    expect(afterLogout.status).toBe(401)
  })

  it('rejects unrecognized request fields and malformed device ids', async () => {
    const { app } = setup()
    const response = await app.request('/v1/auth/device', {
      method: 'POST',
      headers: { ...clientHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pkce_challenge: pkceS256(verifier), extra: true }),
    })
    expect(response.status).toBe(400)
    const body = await response.json() as { code: string }
    expect(body.code).toBe('HUA_AUTH_BAD_REQUEST')

    const malformed = await app.request('/v1/auth/device', {
      method: 'POST',
      headers: { ...clientHeaders, 'X-Hua-Device-Id': 'not-a-uuid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pkce_challenge: pkceS256(verifier) }),
    })
    expect(malformed.status).toBe(400)
  })

  it('requires same-origin consent POSTs and a bearer token for account reads', async () => {
    const { app } = setup()
    const invalidOrigin = await app.request('/auth/login', {
      method: 'POST',
      headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(),
    })
    expect(invalidOrigin.status).toBe(403)

    const me = await app.request('/v1/me', { headers: clientHeaders })
    expect(me.status).toBe(401)
    expect(me.headers.get('Referrer-Policy')).toBe('no-referrer')
  })
})

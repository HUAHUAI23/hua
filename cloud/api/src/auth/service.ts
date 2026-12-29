import { createHmac, timingSafeEqual } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { uuidv7 } from '@hua/ids'
import { AuthError } from './errors.ts'
import { createOpaqueToken, createUserCode, hashOpaqueToken, matchesPkceChallenge } from './crypto.ts'
import { deviceIdSchema, type ClientPlatform, type DeviceInfo } from './contracts.ts'
import type { AccountProfile, AuthRepository, AuthorizationAttempt, PasswordHasher } from './repository.ts'

const AUTHORIZATION_LIFETIME_MS = 600_000
const CALLBACK_CODE_LIFETIME_MS = 120_000
const ACCESS_TOKEN_LIFETIME_SECONDS = 3_600
const REFRESH_TOKEN_LIFETIME_MS = 7_776_000_000

export interface AuthServiceConfig {
  readonly publicBaseUrl: string
  readonly issuer: string
  readonly audience: string
  readonly jwtSecret: Uint8Array
}

export interface ClientMetadata {
  readonly deviceId: string
  readonly platform: ClientPlatform
  readonly clientVersion: string
}

export interface DeviceAuthorizationResponse {
  readonly interval?: number
  readonly device_code: string
  readonly user_code: string
  readonly verify_url: string
  readonly expires_in: number
}

export interface TokenSet {
  readonly token_type: 'Bearer'
  readonly access_token: string
  readonly expires_in: number
  readonly refresh_token: string
  readonly refresh_expires_in: number
}

export interface BrowserLoginSession {
  readonly userId: string
}

/** Implements browser authorization, PKCE exchange, token rotation, and account lookup. */
function webName(device: AuthorizationAttempt) {
  return 'hua Web · ' + device.platform + ' · ' + device.deviceId.slice(-6)
}

function sameProof(expected: string, actual: string | undefined) {
  return actual !== undefined && /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
}

export class AuthService {
  readonly #repository: AuthRepository
  readonly #passwordHasher: PasswordHasher
  readonly #config: AuthServiceConfig
  readonly #now: () => Date

  constructor(
    repository: AuthRepository,
    passwordHasher: PasswordHasher,
    config: AuthServiceConfig,
    now: () => Date = () => new Date(),
  ) {
    this.#repository = repository
    this.#passwordHasher = passwordHasher
    this.#config = config
    this.#now = now
  }

  /** Starts a device authorization attempt bound to the local device and PKCE challenge. */
  async createDeviceAuthorization(input: { pkceChallenge: string; client: ClientMetadata; flow?: 'poll' | undefined }): Promise<DeviceAuthorizationResponse> {
    const now = this.#now()
    const expiresAt = new Date(now.getTime() + AUTHORIZATION_LIFETIME_MS)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const deviceCode = createOpaqueToken()
      const userCode = createUserCode()
      const created = await this.#repository.createAuthorization({
        id: uuidv7(now.getTime()),
        flow: input.flow ?? 'callback',
        createdAt: now,
        deviceCodeHash: hashOpaqueToken(deviceCode),
        userCode,
        pkceChallenge: input.pkceChallenge,
        deviceId: input.client.deviceId,
        platform: input.client.platform,
        clientVersion: input.client.clientVersion,
        expiresAt,
      })
      if (created) {
        const verifyUrl = new URL(input.flow ? '/auth/device' : '/auth/authorize', this.#config.publicBaseUrl)
        return { device_code: deviceCode, user_code: userCode, verify_url: verifyUrl.toString(), expires_in: 600, ...(input.flow && { interval: 5 }) }
      }
    }
    throw new AuthError('HUA_AUTH_ACCOUNT_UNAVAILABLE', 503, 'Could not create a device authorization code', true)
  }

  /** Checks a browser login without revealing whether a username exists. */
  async authenticateUser(username: string, password: string): Promise<BrowserLoginSession> {
    const credential = await this.#repository.findCredential(username.trim().toLowerCase())
    if (!credential || !(await this.#passwordHasher.verify(password, credential.passwordHash))) {
      throw new AuthError('HUA_AUTH_CREDENTIALS_INVALID', 401, 'The username or password is invalid')
    }
    return { userId: credential.userId }
  }

  /** Issues a short-lived signed cookie token for the browser authorization page. */
  async createBrowserSession(session: BrowserLoginSession): Promise<string> {
    const nowSeconds = Math.floor(this.#now().getTime() / 1_000)
    return new SignJWT({ kind: 'hua-browser-login' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(this.#config.issuer)
      .setAudience('hua-browser-login')
      .setSubject(session.userId)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + 900)
      .sign(this.#config.jwtSecret)
  }

  /** Validates the signed browser login cookie and returns its user id. */
  async readBrowserSession(token: string): Promise<BrowserLoginSession | null> {
    try {
      const { payload } = await jwtVerify(token, this.#config.jwtSecret, {
        issuer: this.#config.issuer,
        audience: 'hua-browser-login',
        currentDate: this.#now(),
      })
      return typeof payload.sub === 'string' ? { userId: payload.sub } : null
    } catch (error) {
      if (error instanceof Error) return null
      return null
    }
  }

  /** A refusal ends the pending attempt even if another tab still shows the consent form. */
  denyDevice(userCode: string): Promise<boolean> {
    return this.#repository.expireAuthorization(userCode, this.#now(), 'callback')
  }

  /** Creates a one-time callback code after the browser user confirms the device. */
  async approveDevice(userCode: string, userId: string): Promise<string> {
    const attempt = await this.#repository.findAuthorizationByUserCode(userCode)
    const now = this.#now()
    if (attempt?.flow !== 'callback' || attempt.status !== 'pending' || attempt.expiresAt <= now) {
      throw new AuthError('HUA_AUTH_DEVICE_EXPIRED', 410, 'This device authorization has expired')
    }
    const callbackCode = createOpaqueToken()
    const approved = await this.#repository.approveAuthorization(
      userCode,
      userId,
      hashOpaqueToken(callbackCode),
      new Date(now.getTime() + CALLBACK_CODE_LIFETIME_MS),
      now,
    )
    if (!approved) throw new AuthError('HUA_AUTH_DEVICE_INVALID', 409, 'This device authorization is no longer pending')
    return callbackCode
  }

  /** Only the rate-limited code entry page can issue a binding for this browser. */
  async bindPoll(userCode: string) {
    const attempt = await this.#repository.findAuthorizationByUserCode(userCode)
    if (attempt?.flow !== 'poll' || attempt.status !== 'pending' || attempt.expiresAt <= this.#now()) return null
    return { attempt, proof: this.#proof(attempt.id) }
  }

  #proof(attemptId: string, userId = '') {
    return createHmac('sha256', this.#config.jwtSecret).update('hua-poll:' + attemptId + ':' + userId).digest('hex')
  }

  /** Require code entry before any login method, including SMS, can act on a web request. */
  async pendingDevice(userCode: string, proof?: string) {
    const attempt = await this.#repository.findAuthorizationByUserCode(userCode)
    if (!attempt || attempt.status !== 'pending' || attempt.expiresAt <= this.#now()
      || (attempt.flow !== 'callback' && !sameProof(this.#proof(attempt.id), proof))) {
      throw new AuthError('HUA_AUTH_DEVICE_EXPIRED', 410, 'This device authorization has expired')
    }
    return attempt
  }

  /** Bind the consent form to the displayed identity even if another tab changes the session. */
  async pollConfirmation(attempt: AuthorizationAttempt, userId: string) {
    const profile = await this.#repository.findProfile(userId)
    if (!profile) throw new AuthError('HUA_AUTH_ACCOUNT_UNAVAILABLE', 503, 'The account is unavailable', true)
    return {
      account: profile.displayName, platform: attempt.platform, deviceSuffix: attempt.deviceId.slice(-6),
      time: attempt.createdAt.toISOString(), ageMs: this.#now().getTime() - attempt.createdAt.getTime(),
      consent: this.#proof(attempt.id, userId),
    }
  }

  /** Poll approval has no callback secret. The original device secret remains necessary. */
  async decidePoll(attempt: AuthorizationAttempt, userId: string, consent: string | undefined, approve: boolean) {
    if (attempt.flow !== 'poll' || !sameProof(this.#proof(attempt.id, userId), consent)) {
      throw new AuthError('HUA_AUTH_DEVICE_INVALID', 403, 'Confirm the current account and device again')
    }
    const now = this.#now()
    const changed = approve
      ? await this.#repository.approveAuthorization(attempt.userCode, userId, null, attempt.expiresAt, now)
      : await this.#repository.expireAuthorization(attempt.userCode, now, 'poll')
    if (!changed) throw new AuthError('HUA_AUTH_DEVICE_EXPIRED', 410, 'This device authorization has expired')
  }

  /** Returns null while waiting. Invalid proofs cannot inspect approval status. */
  async pollDevice(input: { deviceCode: string; verifier: string; device: DeviceInfo; client: ClientMetadata }) {
    const hash = hashOpaqueToken(input.deviceCode)
    const row = await this.#repository.findPollAuthorization(hash)
    const { client, device } = input
    if (!row || row.deviceId !== client.deviceId || row.platform !== client.platform || row.clientVersion !== client.clientVersion
      || device.device_id !== client.deviceId || device.platform !== client.platform || device.client_version !== client.clientVersion
      || !matchesPkceChallenge(input.verifier, row.pkceChallenge)) {
      throw new AuthError('HUA_AUTH_DEVICE_INVALID', 401, 'Invalid device authorization')
    }
    const now = this.#now()
    if (row.expiresAt > now) {
      if (row.status === 'pending') return null
      if (row.status === 'denied') throw new AuthError('HUA_AUTH_DEVICE_DENIED', 403, 'Device authorization declined')
      if (row.status === 'approved' && row.userId) {
        return this.#exchange('poll', hash, row.userId, { ...device, name: webName(row) }, now)
      }
    }
    throw new AuthError('HUA_AUTH_DEVICE_EXPIRED', 410, 'Device authorization expired or used')
  }

  /** Exchanges a single-use browser code after checking the verifier and initiating device id. */
  async exchangeAuthorizationCode(input: {
    code: string
    verifier: string
    device: DeviceInfo
    client: ClientMetadata
  }): Promise<TokenSet> {
    if (input.device.device_id !== input.client.deviceId) {
      throw new AuthError('HUA_AUTH_DEVICE_INVALID', 400, 'The device id does not match the request header')
    }
    if (input.device.platform !== input.client.platform || input.device.client_version !== input.client.clientVersion) {
      throw new AuthError('HUA_AUTH_DEVICE_INVALID', 400, 'The device metadata does not match the request headers')
    }
    const codeHash = hashOpaqueToken(input.code)
    const record = await this.#repository.findAuthorizationByCodeHash(codeHash)
    const now = this.#now()
    if (!record || record.authorizationCodeUsedAt || record.authorizationCodeExpiresAt <= now) {
      throw new AuthError(record?.authorizationCodeUsedAt ? 'HUA_AUTH_CODE_USED' : 'HUA_AUTH_CODE_INVALID', 401, 'The authorization code is invalid or expired')
    }
    if (!matchesPkceChallenge(input.verifier, record.pkceChallenge)) {
      throw new AuthError('HUA_AUTH_PKCE_INVALID', 401, 'The PKCE verifier does not match this authorization')
    }
    if (record.deviceId !== input.device.device_id) throw new AuthError('HUA_AUTH_DEVICE_INVALID', 401, 'Device mismatch')
    return this.#exchange('callback', codeHash, record.userId, input.device, now)
  }

  async #exchange(flow: 'callback' | 'poll', codeHash: string, userId: string, device: DeviceInfo, now: Date) {
    const sessionId = uuidv7(now.getTime())
    const refreshToken = createOpaqueToken()
    const profile = await this.#repository.findProfile(userId)
    if (!profile) throw new AuthError('HUA_AUTH_ACCOUNT_UNAVAILABLE', 503, 'The account is unavailable', true)
    const tokens = await this.#tokenSet(profile, device.device_id, sessionId, refreshToken, now)
    const created = await this.#repository.consumeAuthorizationCodeAndCreateSession({
      codeHash,
      codeNow: now,
      id: sessionId,
      userId, device, flow,
      refreshTokenHash: hashOpaqueToken(refreshToken),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS),
      now,
    })
    if (!created && flow === 'poll') throw new AuthError('HUA_AUTH_DEVICE_EXPIRED', 410, 'Device authorization expired or used')
    if (!created) throw new AuthError('HUA_AUTH_CODE_USED', 401, 'The authorization code has already been exchanged')
    return tokens
  }

  /** Rotates the presented refresh token and immediately invalidates the old token. */
  async rotateRefreshToken(refreshToken: string, client: ClientMetadata): Promise<TokenSet> {
    const now = this.#now()
    const oldHash = hashOpaqueToken(refreshToken)
    const current = await this.#repository.findRefreshSession(oldHash, client.deviceId, now)
    if (!current) throw new AuthError('HUA_AUTH_REFRESH_INVALID', 401, 'The refresh token is invalid or expired')
    const profile = await this.#repository.findProfile(current.userId)
    if (!profile) throw new AuthError('HUA_AUTH_ACCOUNT_UNAVAILABLE', 503, 'The account is unavailable', true)
    const nextRefreshToken = createOpaqueToken()
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS)
    const tokens = await this.#tokenSet(profile, current.deviceId, current.id, nextRefreshToken, now)
    const session = await this.#repository.rotateRefreshToken(
      oldHash,
      client.deviceId,
      hashOpaqueToken(nextRefreshToken),
      refreshExpiresAt,
      now,
    )
    if (!session) throw new AuthError('HUA_AUTH_REFRESH_INVALID', 401, 'The refresh token is invalid or expired')
    return tokens
  }

  /** Revokes the current refresh session so its access tokens also fail account checks. */
  async revokeRefreshToken(refreshToken: string): Promise<void> {
    await this.#repository.revokeRefreshToken(hashOpaqueToken(refreshToken), this.#now())
  }

  /** Verifies the bearer token against the requesting device and the live account. */
  async currentAccount(accessToken: string, deviceId: string): Promise<AccountProfile> {
    let claims: { userId: string; accountId: string; sessionId: string; deviceId: string }
    try {
      const { payload } = await jwtVerify(accessToken, this.#config.jwtSecret, {
        issuer: this.#config.issuer,
        audience: this.#config.audience,
        currentDate: this.#now(),
      })
      if (typeof payload.sub !== 'string' || typeof payload.account_id !== 'string'
        || typeof payload.session_id !== 'string' || typeof payload.device_id !== 'string') {
        throw new Error('Required access token claims are missing')
      }
      claims = { userId: payload.sub, accountId: payload.account_id, sessionId: payload.session_id, deviceId: payload.device_id }
    } catch {
      throw new AuthError('HUA_AUTH_TOKEN_INVALID', 401, 'The access token is invalid or expired')
    }
    if (claims.deviceId !== deviceId) throw new AuthError('HUA_AUTH_DEVICE_INVALID', 401, 'The requesting device does not match the session')
    const active = await this.#repository.isSessionActive(claims.sessionId, claims.userId, claims.deviceId, this.#now())
    if (!active) throw new AuthError('HUA_AUTH_TOKEN_INVALID', 401, 'The access token is invalid or expired')
    const profile = await this.#repository.findProfile(claims.userId)
    if (profile?.accountId !== claims.accountId) throw new AuthError('HUA_AUTH_TOKEN_INVALID', 401, 'The account is no longer available')
    return profile
  }

  /** Lists active device bindings using a stable cursor even if the previous device is revoked. */
  async listDevices(profile: AccountProfile, query: { cursor?: string | undefined; limit?: string | undefined }) {
    const limit = Math.min(Number(query.limit ?? 20), 100)
    const after = query.cursor && Buffer.from(query.cursor, 'base64url').toString()
    if (query.cursor && (!after || !deviceIdSchema.safeParse(after).success || Buffer.from(after).toString('base64url') !== query.cursor)) {
      throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'The device cursor is invalid')
    }
    const rows = await this.#repository.listDevices(profile.userId, after, limit + 1)
    const items = rows.slice(0, limit).map(row => ({
      device_id: row.deviceId,
      platform: row.platform,
      arch: row.arch,
      name: row.name,
      client_version: row.clientVersion,
      last_active_at: row.lastSeenAt.toISOString(),
    }))
    const last = items.at(-1)
    return { items, next_cursor: rows.length > limit && last ? Buffer.from(last.device_id).toString('base64url') : null }
  }

  /** Unknown and foreign devices are indistinguishable to the caller. */
  async revokeDevice(profile: AccountProfile, deviceId: string): Promise<void> {
    if (!await this.#repository.revokeDevice(profile.userId, deviceId, this.#now())) {
      throw new AuthError('HUA_AUTH_DEVICE_INVALID', 404, 'The device was not found')
    }
  }

  async #tokenSet(profile: AccountProfile, deviceId: string, sessionId: string, refreshToken: string, now: Date): Promise<TokenSet> {
    const nowSeconds = Math.floor(now.getTime() / 1_000)
    const accessToken = await new SignJWT({ account_id: profile.accountId, device_id: deviceId, session_id: sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(this.#config.issuer)
      .setAudience(this.#config.audience)
      .setSubject(profile.userId)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + ACCESS_TOKEN_LIFETIME_SECONDS)
      .sign(this.#config.jwtSecret)
    return {
      token_type: 'Bearer',
      access_token: accessToken,
      expires_in: ACCESS_TOKEN_LIFETIME_SECONDS,
      refresh_token: refreshToken,
      refresh_expires_in: Math.floor(REFRESH_TOKEN_LIFETIME_MS / 1_000),
    }
  }
}

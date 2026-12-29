import type { ClientPlatform, DeviceInfo } from './contracts.ts'

export interface NewAuthorization {
  flow: 'poll' | 'callback'
  createdAt: Date
  id: string
  deviceCodeHash: string
  userCode: string
  pkceChallenge: string
  deviceId: string
  platform: ClientPlatform
  clientVersion: string
  expiresAt: Date
}

export interface AuthorizationAttempt extends Omit<NewAuthorization, 'platform' | 'flow'> {
  platform: string
  flow: string
  userId: string | null
  status: string
}

export interface AuthorizationCodeRecord {
  id: string
  userId: string
  deviceId: string
  pkceChallenge: string
  expiresAt: Date
  authorizationCodeExpiresAt: Date
  authorizationCodeUsedAt: Date | null
}

export interface UserCredential {
  userId: string
  passwordHash: string
}

export interface AccountProfile {
  userId: string
  displayName: string
  avatarUrl: string | null
  accountId: string
  membershipTier: string
}

export interface DeviceSummary {
  deviceId: string
  platform: string
  arch: string
  clientVersion: string
  name: string | null
  lastSeenAt: Date
}

export interface NewSession {
  id: string
  userId: string
  device: DeviceInfo
  refreshTokenHash: string
  expiresAt: Date
  now: Date
}

export interface RefreshSession {
  id: string
  userId: string
  deviceId: string
}

export interface NewAuthorizedSession extends NewSession {
  codeHash: string
  flow: NewAuthorization['flow']
  codeNow: Date
}

/** Owns identity persistence and atomic single-use code and refresh-token transitions. */
export interface AuthRepository {
  /** Inserts an authorization attempt, returning false when its short user code collides. */
  createAuthorization(input: NewAuthorization): Promise<boolean>
  /** Finds a browser-entered code while keeping expired attempts available for typed errors. */
  findAuthorizationByUserCode(userCode: string): Promise<AuthorizationAttempt | null>
  /** Only a polling attempt may be looked up by the secret held on the deployment host. */
  findPollAuthorization(deviceCodeHash: string): Promise<AuthorizationAttempt | null>
  /** Expires a pending attempt on refusal. Returns false if the code is no longer pending or valid. */
  expireAuthorization(userCode: string, now: Date, flow: NewAuthorization['flow']): Promise<boolean>
  /** Atomically assigns the user and one-time callback-code digest to a pending attempt. */
  approveAuthorization(userCode: string, userId: string, codeHash: string | null, codeExpiresAt: Date, now: Date): Promise<boolean>
  /** Looks up the code and its PKCE challenge before the atomic consume step. */
  findAuthorizationByCodeHash(codeHash: string): Promise<AuthorizationCodeRecord | null>
  /** Consumes an approved code and creates its session atomically. */
  consumeAuthorizationCodeAndCreateSession(input: NewAuthorizedSession): Promise<boolean>
  /** Reads unrevoked devices in ascending ID order, strictly after the supplied ID. */
  listDevices(userId: string, after: string | undefined, limit: number): Promise<DeviceSummary[]>
  /** Revokes all sessions for an owned device atomically. Only unknown or foreign IDs return false. */
  revokeDevice(userId: string, deviceId: string, now: Date): Promise<boolean>
  /** Finds a user password digest by normalized login name. */
  findCredential(username: string): Promise<UserCredential | null>
  /** Rotates an unexpired refresh token only when it belongs to the requested device. */
  rotateRefreshToken(oldHash: string, deviceId: string, nextHash: string, expiresAt: Date, now: Date): Promise<RefreshSession | null>
  /** Finds an active refresh session without changing its token. */
  findRefreshSession(refreshTokenHash: string, deviceId: string, now: Date): Promise<RefreshSession | null>
  /** Revokes the session matching the current refresh-token digest, and does nothing when absent. */
  revokeRefreshToken(refreshTokenHash: string, now: Date): Promise<void>
  /** Returns the current account profile for a verified user id. */
  findProfile(userId: string): Promise<AccountProfile | null>
  /** Confirms the session and device have not been revoked since token issuance. */
  isSessionActive(sessionId: string, userId: string, deviceId: string, now: Date): Promise<boolean>
}

/** Verifies password hashes created by the local development-account seeder. */
export interface PasswordHasher {
  verify(password: string, hash: string): Promise<boolean>
}

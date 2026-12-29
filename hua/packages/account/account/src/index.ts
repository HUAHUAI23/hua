/** Host account service definition and browser authorization flow for Hua. */

import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes, createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/db'

export type { AccountErrorCode, AccountPhase, AccountSnapshot } from './types.ts'
import { decodeRecord, sameIdentity, validId, type RefreshRecord, type SavedIdentity } from './record.ts'
import type { AccountSnapshot } from './types.ts'
import {
  AccountError,
  CloudSession,
  cloudPaths,
  failedBeforeDelivery,
  readCloudHttpError,
  resolveCloudOperation,
  resolvePublicCloudOperation,
  type AccountBinding,
  type CloudAccess,
  type CloudOperation,
  type PublicCloudOperation,
  type ResolvedCloudOperation,
} from './access.ts'
export {
  AccountError,
  CloudHttpError,
  createFakeCloudAccess,
  failedBeforeDelivery,
  readCloudHttpError,
  resolveCloudOperation,
  resolvePublicCloudOperation,
  type AccountBinding,
  type CloudAccess,
  type CloudCatalogKind,
  type CloudChatMessagePayload,
  type CloudChatRequestBody,
  type CloudErrorDetails,
  type CloudMediaInputRequestBody,
  type CloudMediaTaskRequestBody,
  type CloudOperation,
  type CloudOrderStatusFilter,
  type CloudPaymentMethod,
  type CloudSession,
  type PublicCloudOperation,
  type ResolvedCloudOperation,
} from './access.ts'

interface AccessToken { readonly value: string; readonly refreshAt: number; readonly expiresAt: number }
interface AccountTokens { readonly access: AccessToken; readonly refresh_token: string }
interface MeResponse { readonly user: { readonly id: string; readonly display_name: string }; readonly account: { readonly id: string }; readonly membership: { readonly tier: string } }

const rotationPending = JSON.stringify({ version: 1, state: 'rotation-pending' })
type StoredRecord = RefreshRecord & { readonly encoded: string }

/** A private encrypted record, never exposed through the Remote service. */
interface RefreshStore {
  readRefreshToken(): Promise<string | null>
  writeRefreshToken(token: string): Promise<void>
  deleteRefreshToken(): Promise<void>
}

/** Electron Main opens the external browser and receives the application callback. */
export interface AccountPlatform extends RefreshStore {
  openExternal(url: string): Promise<void>
  waitForAuthorization(attemptId: string, expiresAt: number, signal: AbortSignal): Promise<string>
}

interface WebRefreshStore extends RefreshStore {
  canWrite(): Promise<boolean>
}

type Platform = AccountPlatform | { forDevice(origin: string, deviceId: string): WebRefreshStore }

/** Cloud environment, Cloud API and AI Gateway location, and Host request timing. */
export interface Config {
  /** `none` disables every cloud request and ignores both addresses. Packaged applications fix this value at build time. */
  readonly cloudEnvironment: 'development' | 'staging' | 'production' | 'none'
  readonly apiBaseUrl: string
  readonly gatewayBaseUrl: string
  readonly requestTimeoutMs: number
  /** Wait for chat response headers. The gateway sends them only after the model's first output. */
  readonly streamHeaderTimeoutMs: number
  /** Refresh at most this many milliseconds early, capped at 10% of the token lifetime. */
  readonly refreshLeadMs: number
}
export const Config = Schema.object({
  cloudEnvironment: Schema.union(['development', 'staging', 'production', 'none'] as const).default('development'),
  apiBaseUrl: Schema.string().default('http://127.0.0.1:3110'),
  gatewayBaseUrl: Schema.string().default('http://127.0.0.1:3120'),
  requestTimeoutMs: Schema.natural().min(1).max(2_147_483_647).default(10_000),
  streamHeaderTimeoutMs: Schema.natural().min(1).max(2_147_483_647).default(120_000),
  refreshLeadMs: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(30_000),
})
export const name = 'hua-account'
/** Account plugin requires the profile's platform provider and persistent device identity. */
export const inject = ['huaAccountPlatform', 'huaDb']

/** Provides account state and login operations to the Client over Typert Remote. */
export function apply(ctx: Context, config: Config): void {
  new HuaAccountService(ctx, config, ctx.huaAccountPlatform, ctx.huaDb.deviceId)
}

declare module '@deepseek-ai/cordis' {
  interface Context { huaAccount: HuaAccountService; huaAccountPlatform: Platform }
}

/** Host account service with memory-only access tokens and encrypted refresh-token persistence. */
export class HuaAccountService extends TypertRemoteService implements CloudAccess {
  private readonly platform: AccountPlatform | WebRefreshStore
  private readonly desktop: AccountPlatform | null
  private readonly apiBaseUrl: string
  /** Host only. Validated AI Gateway address, the sole origin for Host-provided cloud connections. Empty without a cloud environment. */
  readonly gatewayBaseUrl: string
  private readonly environment: string
  private readonly connected: boolean
  private readonly requestTimeoutMs: number
  private readonly streamHeaderTimeoutMs: number
  private readonly refreshLeadMs: number
  private readonly deviceId: string
  private snapshot: AccountSnapshot
  private readonly cloud = new CloudSession((operation, signal) => this.authorizedOperation(resolveCloudOperation(operation), signal))
  private accessToken: AccessToken | null = null
  private attempt: { id: string; controller: AbortController; expiresAt: number; revokeUnconfirmed?: boolean; completion: Promise<string | undefined> } | null = null
  private readonly listeners = new Set<(snapshot: AccountSnapshot) => void>()
  private closed = false
  private signingOut: Promise<AccountSnapshot> | null = null
  private restoring: { controller: AbortController; completion: Promise<string | undefined> } | null = null
  private lifecycleAbort = new AbortController()
  private revision = 0

  constructor(ctx: Context, config: Config, platform: Platform, deviceId: string) {
    const connected = config.cloudEnvironment !== 'none'
    const apiBaseUrl = connected ? validateApiBaseUrl(config.apiBaseUrl) : ''
    const gatewayBaseUrl = connected ? validateBaseUrl(config.gatewayBaseUrl, 'gatewayBaseUrl') : ''
    super(ctx, 'huaAccount', { namespace: 'huaAccount' })
    this.deviceId = deviceId
    this.apiBaseUrl = apiBaseUrl
    this.gatewayBaseUrl = gatewayBaseUrl
    this.connected = connected
    this.environment = connected ? new URL(apiBaseUrl).origin : ''
    this.desktop = 'forDevice' in platform ? null : platform
    this.platform = 'forDevice' in platform ? platform.forDevice(this.environment, deviceId) : platform
    this.snapshot = { ...signedOut(), phase: connected ? 'loading' : 'not-connected', ...(!this.desktop && { web: true }) }
    this.requestTimeoutMs = config.requestTimeoutMs
    this.streamHeaderTimeoutMs = config.streamHeaderTimeoutMs
    this.refreshLeadMs = config.refreshLeadMs
    ctx.effect(() => {
      this.closed = false
      this.lifecycleAbort = new AbortController()
      diagnostic(`cloud environment ${config.cloudEnvironment}`)
      if (connected) void this.restore()
      return async () => {
        this.closed = true
        this.accessToken = null
        this.cloud.clear()
        this.lifecycleAbort.abort()
        this.attempt?.controller.abort()
        await this.attempt?.completion
        await this.restoring?.completion
        this.listeners.clear()
      }
    }, 'hua-account.lifecycle')
  }

  /** Host only. The binding remains available offline for local checks. */
  current(): AccountBinding | null { return this.cloud.current() }

  /** Host only. Returns the raw response for the operation owner to parse. */
  request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response> {
    return this.cloud.request(binding, operation, signal)
  }

  /** Host only. Executes a public plans or catalog read without requiring an authenticated binding. */
  async requestPublic(operation: PublicCloudOperation, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted()
    const resolved = resolvePublicCloudOperation(operation)
    const active = AbortSignal.any([this.lifecycleAbort.signal, signal])
    const response = await this.sendOperation(resolved, null, active)
    active.throwIfAborted()
    if (response.redirected || [301, 302, 303, 307, 308].includes(response.status)) {
      throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Unexpected cloud redirect')
    }
    return response
  }

  private async authorizedOperation(resolved: ResolvedCloudOperation, signal: AbortSignal): Promise<Response> {
    if (!this.accessToken) throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'Sign in to access the cloud')
    if (this.restoring || Date.now() >= this.accessToken.refreshAt) {
      await this.refreshForRead(signal)
      signal.throwIfAborted()
    }
    const sent = this.accessToken
    const response = await this.sendOperation(resolved, sent, signal)
    if (response.status !== 401) return response
    discardResponse(response)
    signal.throwIfAborted()

    // A 401 rejected authentication before admission, so safe replay reuses the original key after one rotation.
    if (this.restoring || this.accessToken === sent) {
      await this.refreshForRead(signal)
      signal.throwIfAborted()
    }
    const replacement = this.accessToken
    const replay = await this.sendOperation(resolved, replacement, signal)
    if (replay.status !== 401) return replay
    discardResponse(replay)
    signal.throwIfAborted()
    if (this.accessToken === replacement && !this.restoring && !this.attempt) await this.beginSignOut('rejected')
    throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'The refreshed account session was rejected')
  }

  private sendOperation(resolved: ResolvedCloudOperation, token: AccessToken | null, signal: AbortSignal): Promise<Response> {
    if (token !== null && Date.now() >= token.expiresAt) {
      throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'The access token has expired')
    }
    const headers: Record<string, string> = {
      ...resolved.headers,
      ...(token === null ? {} : { Authorization: `Bearer ${token.value}` }),
    }
    const baseUrl = resolved.service === 'gateway' ? this.gatewayBaseUrl : this.apiBaseUrl
    return this.send(
      resolved.path,
      {
        method: resolved.method,
        headers,
        ...(resolved.body === undefined ? {} : { body: resolved.body }),
      },
      signal,
      baseUrl,
      resolved.streaming,
    )
  }

  private sendRead(path: string, token: AccessToken, signal: AbortSignal): Promise<Response> {
    if (Date.now() >= token.expiresAt) throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'The access token has expired')
    return this.send(path, { method: 'GET', headers: { Authorization: `Bearer ${token.value}` } }, signal)
  }

  /** Only the login lifecycle can cancel a rotation shared by multiple readers. */
  private async refreshForRead(signal: AbortSignal): Promise<void> {
    if (this.attempt) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Browser authorization in progress')
    const completion = this.restore()
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try { await Promise.race([completion, cancelled.promise]) }
    finally { signal.removeEventListener('abort', abort) }
  }

  /** Current account state without performing I/O. */
  @Remote('state')
  state(): AccountSnapshot { return this.snapshot }

  /** Begin a browser login and return the short user code. */
  @Remote
  async startSignIn(): Promise<AccountSnapshot> {
    if (!this.connected) return this.snapshot
    if (this.attempt?.controller.signal.aborted) await this.attempt.completion
    // Claim the attempt without yielding once no restore owns the saved credentials.
    while (this.restoring) await this.restoring.completion
    if (this.signingOut) return this.signingOut
    if (this.attempt) return this.snapshot
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const id = randomBytes(16).toString('hex')
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.lifecycleAbort.signal])
    const attempt = { id, controller, expiresAt: Date.now() + 600_000, completion: Promise.resolve<string | undefined>(undefined) }
    this.attempt = attempt
    try {
      if ('canWrite' in this.platform) {
        const writable = await this.platform.canWrite().catch((error: unknown) => { throw keychainError(error) })
        if (signal.aborted || this.attempt !== attempt) return this.snapshot
        if (!writable) {
          this.attempt = null
          this.publish({ ...signedOut(), error: 'keychain' })
          return this.snapshot
        }
      }
      const response = await this.requestJson('/v1/auth/device', {
        method: 'POST', body: JSON.stringify({ pkce_challenge: challenge, ...(!this.desktop && { flow: 'poll' }) }),
      }, signal)
      if (signal.aborted || this.attempt !== attempt) return this.snapshot
      const authorization = parseDeviceAuthorization(response, this.apiBaseUrl)
      const verifyUrl = new URL(authorization.verify_url)
      if (this.desktop) verifyUrl.searchParams.set('user_code', authorization.user_code)
      else if (verifyUrl.href !== new URL('/auth/device', this.apiBaseUrl).href || authorization.interval !== 5
        || !/^[A-Za-z0-9_-]{43}$/u.test(authorization.device_code)) {
        throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid polling authorization')
      }
      attempt.expiresAt = Date.now() + authorization.expires_in * 1000
      this.publish({ phase: 'authorizing', user: null, accountId: null, tier: null,
        login: { id, userCode: authorization.user_code, verifyUrl: verifyUrl.toString(), expiresAt: attempt.expiresAt }, error: null })
      const tokens = this.desktop
        ? this.exchangeCallback(this.desktop.waitForAuthorization(id, attempt.expiresAt, signal), verifier, signal)
        : this.pollTokens(authorization.device_code, verifier, attempt.expiresAt, signal)
      attempt.completion = this.finishAuthorization(id, tokens)
      if (this.desktop) await this.desktop.openExternal(verifyUrl.toString())
      return this.snapshot
    } catch (error) {
      const cancelled = controller.signal.aborted
      controller.abort()
      if (this.attempt === attempt) {
        this.attempt = null
        if (!cancelled) this.publish({ ...signedOut(), phase: 'error', error: isProtocolError(error) ? 'protocol' : isKeychainError(error) ? 'keychain' : 'network' })
      }
      throw error
    }
  }

  /** Cancel the active browser login when its id matches. */
  @Remote
  cancelSignIn(id: string): AccountSnapshot {
    if (this.attempt?.id === id) { this.attempt.controller.abort(); this.publish(signedOut()) }
    return this.snapshot
  }

  /** Restore the saved session unless browser authorization already owns the credentials. */
  @Remote
  async retry(): Promise<AccountSnapshot> {
    if (!this.connected) return this.snapshot
    if (this.signingOut) return this.signingOut
    if (this.attempt) return this.snapshot
    await this.restore()
    return this.snapshot
  }

  /** Delete local credentials first, then best-effort revoke the server session. */
  @Remote
  signOut(): Promise<AccountSnapshot> {
    return this.beginSignOut('manual')
  }

  private async beginSignOut(reason: 'manual' | 'rejected'): Promise<AccountSnapshot> {
    if (!this.connected) return this.snapshot
    if (this.signingOut) return this.signingOut
    this.signingOut = this.endSession(reason)
    this.publish({ ...signedOut(), phase: 'loading' })
    this.restoring?.controller.abort()
    this.attempt?.controller.abort()
    try { return await this.signingOut } finally { this.signingOut = null }
  }

  private async endSession(reason: 'manual' | 'rejected'): Promise<AccountSnapshot> {
    const attempt = this.attempt
    const rotated = await this.restoring?.completion
    const exchanged = await attempt?.completion
    if (this.attempt === attempt) this.attempt = null
    let token = rotated
    try {
      let readError: AccountError | undefined
      if (!token) {
        try {
          const record = await this.readRecord()
          if (record?.environment === this.environment) token = record.refreshToken
        } catch (error) {
          if (reason === 'manual') throw error
          // A rejected session must be removed even when its token cannot be decrypted.
          readError = error instanceof AccountError ? error : keychainError(error)
        }
      }
      if (reason === 'rejected') {
        await this.writeRecord(rotationPending).catch((_markerWriteFailed: unknown) => {
          // Direct deletion can still remove the rejected identity if replacement fails.
        })
      }
      await this.deleteRefreshToken()
      if (readError !== undefined) throw readError
    } catch (error) {
      this.publish({ ...signedOut(), phase: 'error', error: 'keychain' })
      throw error
    }
    this.publish(signedOut())
    const revoked = !token || await this.revoke(token)
    const revokedLate = !exchanged || exchanged === token || await this.revoke(exchanged)
    if ((!revoked || !revokedLate || attempt?.revokeUnconfirmed) && !this.desktop) this.publish({ ...signedOut(), error: 'revoke' })
    return this.snapshot
  }

  private async revoke(refreshToken: string): Promise<boolean> {
    const signal = this.lifecycleAbort.signal
    const init = { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) }
    // A discarded Web grant cannot be recovered for a later retry.
    for (let retry = false; ; retry = true) {
      let wait = 1000
      try {
        const response = await this.send('/v1/auth/logout', init, signal)
        if (response.ok) {
          await this.readJson(response, false)
          return true
        }
        const failure = await readCloudHttpError(response)
        if (!failure.retryable) return false
        wait = Math.max(wait, failure.retryAfterMs ?? 0)
      } catch (error) {
        if (!isNetworkError(error)) return false
      }
      if (this.desktop || retry || wait > this.requestTimeoutMs) return false
      try { await delay(wait, undefined, { signal }) } catch { return false }
    }
  }

  /** Stream the current snapshot followed by account changes. */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AccountSnapshot> {
    let wake: (() => void) | undefined
    let version = -1
    const listener = (): void => { wake?.() }
    this.listeners.add(listener)
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted) {
        if (version !== this.revision) { version = this.revision; yield this.snapshot; continue }
        await new Promise<void>(resolve => { wake = resolve })
      }
    } finally { signal.removeEventListener('abort', abort); this.listeners.delete(listener) }
  }

  private publish(snapshot: AccountSnapshot, reason?: AccountError): void {
    if (snapshot.phase !== 'signed-in') this.accessToken = null
    if (snapshot.phase === 'offline') this.cloud.goOffline()
    else if (snapshot.phase !== 'signed-in') this.cloud.clear(reason)
    this.snapshot = this.desktop ? snapshot : { ...snapshot, web: true }
    this.revision += 1
    for (const listener of this.listeners) listener(this.snapshot)
  }

  private async exchangeCallback(callback: Promise<string>, verifier: string, signal: AbortSignal) {
    const code = await callback.catch((error: unknown) => {
      if (error instanceof Error && error.message === 'Account authorization expired') {
        throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'The account authorization expired', { cause: error })
      }
      throw error
    })
    signal.throwIfAborted()
    const startedAt = Date.now()
    return parseTokenSet(await this.requestJson('/v1/auth/token', {
      method: 'POST', body: JSON.stringify({ code, pkce_verifier: verifier, device_info: deviceInfo(this.deviceId) }),
    }, signal), startedAt, this.refreshLeadMs)
  }

  private async pollTokens(deviceCode: string, verifier: string, expiresAt: number, signal: AbortSignal) {
    const body = JSON.stringify({
      device_code: deviceCode, pkce_verifier: verifier, device_info: { ...deviceInfo(this.deviceId), name: 'hua Web' },
    })
    let interval = 5000
    while (Date.now() < expiresAt) {
      await delay(Math.min(expiresAt - Date.now(), interval), undefined, { signal })
      const startedAt = Date.now()
      if (startedAt >= expiresAt) break
      let response: Response
      try {
        signal.throwIfAborted()
        // Cancelling a dispatched exchange must still let finishAuthorization revoke a late grant.
        response = await this.send('/v1/auth/device/token', { method: 'POST', body }, this.lifecycleAbort.signal)
      } catch (error) {
        signal.throwIfAborted()
        if (!isNetworkError(error)) throw error
        interval *= 2
        continue
      }
      if (response.status === 200) return parseTokenSet(await this.readJson(response), startedAt, this.refreshLeadMs)
      if (response.status >= 500 && response.status < 600) {
        const failure = await readCloudHttpError(response)
        if (!failure.retryable) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Device authorization unavailable')
        interval = Math.max(interval * 2, failure.retryAfterMs ?? 0)
        continue
      }
      discardResponse(response)
      if (response.status === 202) continue
      if (response.status === 429) {
        const retry = Number(response.headers.get('Retry-After'))
        interval = Math.max(interval + 5000, Number.isSafeInteger(retry) ? retry * 1000 : 0)
        continue
      }
      if (response.status === 403) return null
      if (response.status === 410) break
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Device authorization unavailable')
    }
    throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'The account authorization expired')
  }

  private async finishAuthorization(id: string, exchange: Promise<AccountTokens | null>): Promise<string | undefined> {
    const attempt = this.attempt
    if (attempt?.id !== id) return
    const cancelled = (): boolean => attempt.controller.signal.aborted || this.attempt !== attempt
    const revokeGrant = async (tokens: AccountTokens): Promise<void> => {
      const revoked = await this.revoke(tokens.refresh_token)
      if (revoked || this.desktop || !attempt.controller.signal.aborted) return
      // A concurrent sign-out waits for this attempt and publishes its own final snapshot.
      attempt.revokeUnconfirmed = true
      if (!this.signingOut && this.attempt === attempt) this.publish({ ...signedOut(), error: 'revoke' })
    }
    const discard = async (tokens: AccountTokens): Promise<void> => {
      let cleanupFailed = false
      let cleanupError: unknown
      if (this.accessToken === tokens.access) this.accessToken = null
      try {
        if ((await this.readRecord())?.refreshToken === tokens.refresh_token) await this.platform.deleteRefreshToken()
      } catch (error) {
        cleanupFailed = true
        cleanupError = error
      }
      await revokeGrant(tokens)
      if (cleanupFailed) throw keychainError(cleanupError)
    }
    try {
      const tokens = await exchange
      if (!tokens) {
        if (!cancelled()) this.publish({ ...signedOut(), error: 'denied' })
        return
      }
      if (cancelled()) {
        if (this.signingOut) return tokens.refresh_token
        await revokeGrant(tokens)
        return
      }
      try {
        await this.saveRecord(tokens.refresh_token, null)
        if (!cancelled()) await this.loadMe(tokens, null, attempt.controller.signal)
      } catch (error) {
        if (this.signingOut) return tokens.refresh_token
        if (cancelled() || isKeychainError(error) || isExpiredToken(error)) await discard(tokens)
        throw error
      }
      if (cancelled() && !this.signingOut) await discard(tokens)
    } catch (error) {
      if (this.attempt === attempt && !this.signingOut) {
        if (attempt.controller.signal.aborted) {
          if (isKeychainError(error)) this.publish({ ...signedOut(), phase: 'error', error: 'keychain' })
        } else this.publish({ ...signedOut(),
          phase: isNetworkError(error) ? 'offline' : 'error',
          error: isProtocolError(error) ? 'protocol' : isKeychainError(error) ? 'keychain' : isExpiredToken(error) ? 'expired' : 'network' })
      }
    } finally { if (this.attempt === attempt) this.attempt = null }
  }

  private restore(): Promise<string | undefined> {
    if (this.restoring) return this.restoring.completion
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.lifecycleAbort.signal])
    const completion = this.restoreSession(signal).finally(() => { this.restoring = null })
    this.restoring = { controller, completion }
    return completion
  }

  private cancelled(signal: AbortSignal): boolean {
    return signal.aborted || this.closed || this.signingOut !== null
  }

  /** A rotation received after sign-out is for revocation only. Never save it. */
  private async restoreSession(signal: AbortSignal): Promise<string | undefined> {
    diagnostic('account restore started')
    let identity: SavedIdentity | null = null
    let unsavedToken: string | undefined
    try {
      const record = await this.readRecord()
      if (this.cancelled(signal)) return
      if (record === null || record.environment !== this.environment) {
        diagnostic('account restore found no saved token')
        this.publish(signedOut())
        return
      }
      identity = record.identity
      const binding = this.current()
      if (binding && (!identity || !sameIdentity(binding, identity))) {
        throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Saved credentials do not match the current account')
      }
      const tokens = await this.rotate(record, signal)
      if (!tokens) return record.refreshToken
      if (this.cancelled(signal)) return tokens.refresh_token
      unsavedToken = tokens.refresh_token
      // Keep the token-free marker until /me confirms the saved identity or goes offline.
      if (!identity) {
        await this.saveRotation(unsavedToken, null, signal)
        unsavedToken = undefined
        if (this.cancelled(signal)) return
      }
      await this.loadMe(tokens, identity, signal)
      if (this.cancelled(signal)) return unsavedToken
      diagnostic('account restore completed')
    } catch (error) {
      diagnostic(`account restore failed (${isKeychainError(error) ? 'keychain' : 'request'})`)
      if (this.cancelled(signal)) return unsavedToken
      if (isExpiredToken(error)) {
        this.cloud.clear(new AccountError(error.code, error.message))
        try { await this.deleteRefreshToken() } catch (_deleteFailed) {
          if (!this.cancelled(signal)) this.publish({ ...signedOut(), phase: 'error', error: 'keychain' })
          return
        }
        if (!this.cancelled(signal)) {
          const restart = error.code === 'HUA_ACCOUNT_LOGIN_EXPIRED'
          this.publish(restart ? { ...signedOut(), error: 'expired' } : signedOut())
        }
        return
      }
      if (isNetworkError(error)) {
        const previous = this.current()
        const matches = previous && identity && sameIdentity(previous, identity)
        if (!identity) this.cloud.clear()
        else if (!matches) this.cloud.bind({ ...identity, environment: this.environment })
        this.publish({ ...(matches ? this.snapshot : signedOut()), phase: 'offline', error: 'network' })
        return
      }
      const protocol = isProtocolError(error)
      const reason = protocol
        ? new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid account refresh response')
        : new AccountError('HUA_ACCOUNT_KEYCHAIN_ERROR', 'The account credential store is unavailable')
      this.publish({ ...signedOut(), phase: 'error', error: protocol ? 'protocol' : 'keychain' }, reason)
    }
  }

  private async rotate(record: StoredRecord, signal: AbortSignal): Promise<AccountTokens | undefined> {
    // A crash or a second storage failure after dispatch must leave no reusable old token.
    await this.writeRecord(rotationPending)
    if (this.cancelled(signal)) return
    try {
      const startedAt = Date.now()
      return parseTokenSet(await this.requestJson('/v1/auth/refresh', {
        method: 'POST', body: JSON.stringify({ refresh_token: record.refreshToken }),
      }, signal), startedAt, this.refreshLeadMs)
    } catch (error) {
      if (this.cancelled(signal)) return
      if (error instanceof AccountError && error.code === 'HUA_ACCOUNT_UNAVAILABLE') {
        if (!failedBeforeDelivery(error.cause)) {
          throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'Refresh outcome unknown. Sign in again.', { cause: error })
        }
        await this.writeRecord(record.encoded)
      } else if (isProtocolError(error)) await this.deleteRefreshToken()
      throw error
    }
  }

  private async loadMe(tokens: AccountTokens, saved: SavedIdentity | null, signal: AbortSignal): Promise<void> {
    let me: MeResponse
    try {
      const response = await this.sendRead(cloudPaths.getCurrentAccount, tokens.access, signal)
      me = parseMe(await this.readJson(response))
    } catch (error) {
      if (saved && isNetworkError(error) && !this.cancelled(signal)) {
        await this.saveRotation(tokens.refresh_token, saved, signal)
      }
      throw error
    }
    if (this.cancelled(signal)) return
    const identity = { userId: me.user.id, accountId: me.account.id }
    if (saved && !sameIdentity(saved, identity)) {
      const mismatch = new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Account identity changed during refresh')
      this.cloud.clear(mismatch)
      await this.deleteRefreshToken()
      throw mismatch
    }
    if (saved) await this.saveRotation(tokens.refresh_token, saved, signal)
    else await this.saveRecord(tokens.refresh_token, identity)
    if (this.cancelled(signal)) return
    if (Date.now() >= tokens.access.expiresAt) throw new AccountError('HUA_ACCOUNT_LOGIN_EXPIRED', 'The access token has expired')
    if (!this.accessToken) this.cloud.bind({ ...identity, environment: this.environment })
    this.accessToken = tokens.access
    this.publish({ phase: 'signed-in', user: { id: me.user.id, displayName: me.user.display_name }, accountId: me.account.id,
      tier: me.membership.tier, login: null, error: null })
  }

  private async saveRotation(refreshToken: string, identity: SavedIdentity | null, signal: AbortSignal): Promise<void> {
    try { await this.saveRecord(refreshToken, identity) } catch (error) {
      if (!this.cancelled(signal)) await this.deleteRefreshToken()
      if (!this.cancelled(signal)) await this.revoke(refreshToken)
      throw error
    }
  }

  private async readRecord(): Promise<StoredRecord | null> {
    let value: string | null
    try { value = await this.platform.readRefreshToken() } catch (error) { throw keychainError(error) }
    if (value === null) return null
    if (value === rotationPending) {
      await this.deleteRefreshToken()
      return null
    }
    // JSON syntax errors may include part of the decrypted record.
    try { return { ...decodeRecord(value, this.environment), encoded: value } } catch (_invalidRecord) {
      throw new AccountError('HUA_ACCOUNT_KEYCHAIN_ERROR', 'Invalid account secure record')
    }
  }

  private async saveRecord(refreshToken: string, identity: SavedIdentity | null): Promise<void> {
    const record: RefreshRecord = { version: 1, environment: this.environment, refreshToken, identity }
    await this.writeRecord(JSON.stringify(record))
  }

  private async writeRecord(encoded: string): Promise<void> {
    try { await this.platform.writeRefreshToken(encoded) } catch (error) { throw keychainError(error) }
  }

  private async deleteRefreshToken(): Promise<void> {
    try { await this.platform.deleteRefreshToken() } catch (error) { throw keychainError(error) }
  }

  private async requestJson(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    return this.readJson(await this.send(path, init, signal))
  }

  private async readJson(response: Response, jsonResponse = true): Promise<unknown> {
    if (!response.ok) {
      if (response.status === 401) throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'The account session has expired')
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', `Account service returned ${response.status}`)
    }
    if (!jsonResponse && response.status === 204) return null
    let body: string
    try { body = await response.text() } catch (error) {
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Account response interrupted', { cause: error })
    }
    try { return JSON.parse(body) } catch (error) {
      throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid account response', { cause: error })
    }
  }

  private async send(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
    baseUrl = this.apiBaseUrl,
    streaming = false,
  ): Promise<Response> {
    if (!this.connected) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'This build has no cloud environment')
    const headers = new Headers(init.headers)
    headers.set('Content-Type', 'application/json')
    headers.set('X-Hua-Device-Id', this.deviceId)
    headers.set('X-Client-Platform', platformName())
    headers.set('X-Client-Version', '0.2.3-alpha.4')
    if (streaming) {
      const headerDeadline = new AbortController()
      const timer = setTimeout(() => { headerDeadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')) }, this.streamHeaderTimeoutMs)
      const requestSignal = signal === undefined
        ? headerDeadline.signal
        : AbortSignal.any([signal, headerDeadline.signal])
      try {
        return await fetch(new URL(path, baseUrl), { ...init, headers, signal: requestSignal, redirect: 'error' })
      } catch (error) {
        signal?.throwIfAborted()
        throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Account service unavailable', {
          cause: headerDeadline.signal.aborted ? headerDeadline.signal.reason : error,
        })
      } finally {
        clearTimeout(timer)
      }
    }
    const timeout = AbortSignal.timeout(this.requestTimeoutMs)
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try { return await fetch(new URL(path, baseUrl), { ...init, headers, signal: requestSignal, redirect: 'error' }) }
    catch (error) {
      signal?.throwIfAborted()
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Account service unavailable', { cause: timeout.aborted ? timeout.reason : error })
    }
  }
}

function discardResponse(response: Response): void {
  void response.body?.cancel().catch((_interrupted: unknown) => {
    // The response status is sufficient for this decision.
  })
}

function diagnostic(message: string): void {
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') process.stderr.write(`hua account: ${message}\n`)
}

function validateBaseUrl(value: string, label: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) throw new TypeError(`${label} must not contain credentials, a query, or a fragment`)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new TypeError(`${label} must use HTTPS outside loopback development`)
  return url.toString().replace(/\/$/u, '')
}
function validateApiBaseUrl(value: string): string {
  return validateBaseUrl(value, 'apiBaseUrl')
}
function parseDeviceAuthorization(value: unknown, apiBaseUrl: string): { device_code: string; user_code: string; verify_url: string; expires_in: number; interval?: number } {
  if (!isRecord(value) || typeof value.device_code !== 'string' || value.device_code.length < 32
    || typeof value.user_code !== 'string' || !/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/u.test(value.user_code)
    || typeof value.verify_url !== 'string' || typeof value.expires_in !== 'number'
    || !Number.isSafeInteger(value.expires_in) || value.expires_in < 1 || value.expires_in > 600) {
    throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid device authorization response')
  }
  const url = new URL(value.verify_url)
  const api = new URL(apiBaseUrl)
  if (url.origin !== api.origin || !['https:', 'http:'].includes(url.protocol)
    || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Untrusted account verification URL')
  }
  return value as { device_code: string; user_code: string; verify_url: string; expires_in: number; interval?: number }
}
function parseTokenSet(value: unknown, startedAt: number, refreshLeadMs: number): AccountTokens {
  if (!isRecord(value) || value.token_type !== 'Bearer' || typeof value.access_token !== 'string' || value.access_token.length < 32
    || typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in < 1
    || typeof value.refresh_token !== 'string' || value.refresh_token.length < 32 || value.refresh_token.length > 256
    || typeof value.refresh_expires_in !== 'number' || !Number.isSafeInteger(value.refresh_expires_in) || value.refresh_expires_in < 1) {
    throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid account token response')
  }
  const lifetime = value.expires_in * 1000
  const expiresAt = startedAt + lifetime
  if (!Number.isSafeInteger(expiresAt)) throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid access token lifetime')
  const refreshAt = expiresAt - Math.min(refreshLeadMs, lifetime / 10)
  return { access: { value: value.access_token, refreshAt, expiresAt }, refresh_token: value.refresh_token }
}
function parseMe(value: unknown): MeResponse {
  if (!isRecord(value) || !isRecord(value.user) || !validId(value.user.id) || typeof value.user.display_name !== 'string'
    || !isRecord(value.account) || !validId(value.account.id) || !isRecord(value.membership) || typeof value.membership.tier !== 'string') throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid account profile response')
  const user = value.user
  const account = value.account
  const membership = value.membership
  if (typeof user === 'string' || typeof account === 'string' || typeof membership === 'string') throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid account profile response')
  return {
    user: { id: user.id as string, display_name: user.display_name as string },
    account: { id: account.id as string },
    membership: { tier: membership.tier as string },
  }
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function signedOut(): AccountSnapshot { return { phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null } }
function keychainError(error: unknown): AccountError { return new AccountError('HUA_ACCOUNT_KEYCHAIN_ERROR', 'The account credential store is unavailable', { cause: error }) }
function isNetworkError(error: unknown): boolean { return error instanceof AccountError && error.code === 'HUA_ACCOUNT_UNAVAILABLE' }
function isProtocolError(error: unknown): boolean { return error instanceof AccountError && error.code === 'HUA_ACCOUNT_PROTOCOL_ERROR' }
function isKeychainError(error: unknown): boolean { return error instanceof AccountError && error.code === 'HUA_ACCOUNT_KEYCHAIN_ERROR' }
function isExpiredToken(error: unknown): error is AccountError & { code: 'HUA_ACCOUNT_NOT_SIGNED_IN' | 'HUA_ACCOUNT_LOGIN_EXPIRED' } { return error instanceof AccountError && (error.code === 'HUA_ACCOUNT_NOT_SIGNED_IN' || error.code === 'HUA_ACCOUNT_LOGIN_EXPIRED') }
function platformName(): 'macos' | 'windows' | 'linux' { return process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux' }
function deviceInfo(deviceId: string) { return { device_id: deviceId, platform: platformName(), arch: process.arch === 'arm64' ? 'arm64' : 'x64', client_version: '0.2.3-alpha.4', name: 'hua desktop' } }

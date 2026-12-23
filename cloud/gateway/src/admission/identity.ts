import type { ClientPlatform } from '../../../api/src/auth/contracts.ts'
import { AuthError } from '../../../api/src/auth/errors.ts'
import type { AuthService } from '../../../api/src/auth/service.ts'
import { clientHeaders } from '../../../api/src/contracts/account.ts'
import type { Authorization, GatewayCloudApi, GatewayKind, Identity } from '../contracts/cloud-api.ts'
import { uuid } from '../contracts/http.ts'
import { GatewayHttpError } from './errors.ts'

const DEFAULT_UNAVAILABLE_RETRY_AFTER_SECONDS = 5

/** Verified online desktop caller metadata resolved from CLD-API. */
export type AuthenticatedClient = Identity & {
  readonly platform: ClientPlatform
  readonly clientVersion: string
}

/**
 * Adapt CLD-API `AuthService.currentAccount` to the gateway online authentication contract.
 * @param auth - Live CLD-API authentication service checking session and device revocation.
 * @returns Online authenticator returning the trusted account and device IDs.
 */
export function createOnlineAuthenticator(
  auth: Pick<AuthService, 'currentAccount'>,
): GatewayCloudApi<never>['authenticate'] {
  return async (token, deviceId) => {
    const profile = await auth.currentAccount(token, deviceId)
    return { accountId: profile.accountId, deviceId }
  }
}

function isUnauthenticatedError(error: unknown): boolean {
  if (error instanceof AuthError) return error.status === 401
  return error instanceof Error && error.message === 'Invalid session'
}

function isNotEntitledError(error: unknown): boolean {
  if (error instanceof AuthError) return error.status === 401 || error.status === 403
  return error instanceof Error && error.message === 'Not entitled'
}

/**
 * Verify desktop bearer credentials, device binding, and client headers against CLD-API.
 * @param headers - Incoming HTTP request headers.
 * @param authenticate - Online identity verifier bound to CLD-API.
 * @param options - Controls whether upstream verification outages surface as 503.
 * @returns Trusted account, device, platform, and client version.
 */
export async function authenticateRequest(
  headers: Headers,
  authenticate: GatewayCloudApi<never>['authenticate'],
  options: { readonly unavailableRetryAfterSeconds?: number; readonly mapUnavailable?: boolean } = {},
): Promise<AuthenticatedClient> {
  const token = /^Bearer (\S+)$/.exec(headers.get('Authorization') ?? '')?.[1]
  const rawDeviceId = headers.get('X-Hua-Device-Id')
  const parsedDevice = uuid.safeParse(rawDeviceId)
  if (!token || !parsedDevice.success) {
    throw new GatewayHttpError('HUA_GW_AUTH_REQUIRED', 'A valid bearer token and device ID are required')
  }
  let identity: Identity
  try {
    identity = await authenticate(token, parsedDevice.data)
  } catch (error) {
    if (error instanceof GatewayHttpError) throw error
    if (isUnauthenticatedError(error)) {
      throw new GatewayHttpError('HUA_GW_AUTH_REQUIRED', 'The access token or device binding is invalid')
    }
    if (options.mapUnavailable ?? true) {
      throw new GatewayHttpError('HUA_GW_ADMISSION_UNAVAILABLE', 'Authentication is temporarily unavailable', {
        retryable: true,
        retryAfterSeconds: options.unavailableRetryAfterSeconds ?? DEFAULT_UNAVAILABLE_RETRY_AFTER_SECONDS,
      })
    }
    throw error
  }
  if (!identity.accountId.trim() || identity.deviceId !== parsedDevice.data) {
    throw new GatewayHttpError('HUA_GW_AUTH_REQUIRED', 'The requesting device does not match the authenticated session')
  }
  const metadata = clientHeaders.safeParse({
    'X-Hua-Device-Id': parsedDevice.data,
    'X-Client-Platform': headers.get('X-Client-Platform'),
    'X-Client-Version': headers.get('X-Client-Version'),
  })
  if (!metadata.success) {
    throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid desktop client headers')
  }
  return {
    accountId: identity.accountId,
    deviceId: identity.deviceId,
    platform: metadata.data['X-Client-Platform'],
    clientVersion: metadata.data['X-Client-Version'],
  }
}

/**
 * Authorize online capability and model eligibility for an authenticated account.
 * @param authorize - Online entitlement resolver from CLD-API.
 * @param accountId - Trusted authenticated account ID.
 * @param kind - Requested capability kind.
 * @param model - Logical model identifier.
 * @param unavailableRetryAfterSeconds - Retry-After header seconds when CLD-API is unavailable.
 * @returns Validated online authorization decision.
 */
export async function authorizeCapability(
  authorize: GatewayCloudApi<never>['authorize'],
  accountId: string,
  kind: GatewayKind,
  model: string,
  unavailableRetryAfterSeconds = DEFAULT_UNAVAILABLE_RETRY_AFTER_SECONDS,
): Promise<Authorization> {
  let decision: Authorization
  try {
    decision = await authorize(accountId, kind, model)
  } catch (error) {
    if (error instanceof GatewayHttpError) throw error
    if (isNotEntitledError(error)) {
      throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account is not entitled to this model')
    }
    throw new GatewayHttpError('HUA_GW_ADMISSION_UNAVAILABLE', 'Entitlement check is temporarily unavailable', {
      retryable: true,
      retryAfterSeconds: unavailableRetryAfterSeconds,
    })
  }
  if (
    !decision.models.includes(model)
    || !Number.isSafeInteger(decision.concurrency)
    || decision.concurrency < 1
    || !Number.isSafeInteger(decision.priority)
  ) {
    throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account is not entitled to this model')
  }
  return decision
}

/**
 * Enforce strict account ownership, returning an indistinguishable 404 for missing or foreign records.
 * @param record - Candidate record loaded from storage, if any.
 * @param accountId - Authenticated caller account ID.
 * @returns Record verified to belong to `accountId`.
 */
export function requireOwnedRecord<T extends { readonly accountId: string }>(
  record: T | null | undefined,
  accountId: string,
): T {
  if (!record || record.accountId !== accountId) {
    throw new GatewayHttpError('HUA_GW_NOT_FOUND', 'Resource not found')
  }
  return record
}

/**
 * Check whether a UUIDv7 idempotency key falls within the first-admission freshness window.
 * @param key - Validated UUIDv7 string.
 * @param nowMs - Current epoch timestamp in milliseconds.
 * @param retryWindowMs - Maximum accepted age in milliseconds.
 * @returns True when the key timestamp is not in the future and younger than `retryWindowMs`.
 */
export function isFreshIdempotencyKey(key: string, nowMs: number, retryWindowMs: number): boolean {
  if (!uuid.safeParse(key).success) return false
  const issuedMs = Number.parseInt(key.slice(0, 13).replace('-', ''), 16)
  return Number.isSafeInteger(issuedMs) && issuedMs <= nowMs && nowMs - issuedMs < retryWindowMs
}

/**
 * Reject stale or future UUIDv7 idempotency keys on first admission.
 * @param key - Candidate idempotency key.
 * @param nowMs - Current epoch timestamp in milliseconds.
 * @param retryWindowMs - Maximum accepted age in milliseconds.
 */
export function assertFreshIdempotencyKey(key: string, nowMs: number, retryWindowMs: number): void {
  if (!isFreshIdempotencyKey(key, nowMs, retryWindowMs)) {
    throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Idempotency-Key is outside the admission window')
  }
}

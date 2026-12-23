/** Host-only account identity and authenticated reads. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AccountErrorCode } from './types.ts'

/** Stable account failure with a localizable code. */
export class AccountError extends HarnessError {
  override readonly code: AccountErrorCode
  constructor(code: AccountErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AccountError'
    this.code = code
  }
}

/** Identity confirmed by /me, scoped to one login in one cloud environment. */
export interface AccountBinding {
  readonly userId: Branded<'HuaCloudUserId'>
  readonly accountId: Branded<'HuaCloudAccountId'>
  readonly environment: string
  readonly generation: number
}

/** The Host owns request targets, headers and credentials. */
export type CloudOperation =
  | { readonly name: 'getCurrentAccount' }
  | { readonly name: 'getEntitlements' }
  | { readonly name: 'getBillingOverview' }

export const cloudPaths = Object.freeze({
  getCurrentAccount: '/v1/me',
  getEntitlements: '/v1/entitlements',
  getBillingOverview: '/v1/billing/overview',
} satisfies Record<CloudOperation['name'], string>)

/** Host-only methods on ctx.huaAccount. Never expose these through Remote. */
export interface CloudAccess {
  /** The last confirmed identity, including during a network outage. */
  current(): AccountBinding | null
  /** Use the exact binding returned by current(). Only an online session can send. */
  request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response>
}

type Responder = (operation: CloudOperation, signal: AbortSignal) => Promise<Response>

/** A new binding invalidates requests even when the same user logs in again. */
export class CloudSession implements CloudAccess {
  private binding: AccountBinding | null = null
  private generation = 0
  private online: AbortController | null = null

  constructor(private readonly respond: Responder) {}

  current(): AccountBinding | null { return this.binding }

  bind(identity: { userId: string; accountId: string; environment: string }): AccountBinding {
    this.clear()
    this.online = new AbortController()
    this.binding = Object.freeze({
      userId: brandString<AccountBinding['userId']>(identity.userId),
      accountId: brandString<AccountBinding['accountId']>(identity.accountId),
      environment: identity.environment,
      generation: ++this.generation,
    })
    return this.binding
  }

  goOffline(reason?: AccountError): void {
    const previous = this.online
    this.online = null
    previous?.abort(reason)
  }

  clear(reason?: AccountError): void {
    this.binding = null
    this.goOffline(reason)
  }

  async request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted()
    if (!this.binding || binding !== this.binding) throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'The account binding is no longer current')
    if (!this.online) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'The account is offline')
    const { name } = operation
    if (typeof name !== 'string' || !Object.hasOwn(cloudPaths, name)) throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Unknown cloud operation')
    const active = AbortSignal.any([this.online.signal, signal])
    const response = await this.respond({ name }, active)
    active.throwIfAborted()
    if (response.redirected || [301, 302, 303, 307, 308].includes(response.status)) {
      throw new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Unexpected cloud redirect')
    }
    return response
  }
}

/**
 * Create a signed-out fake. Use bind, goOffline and clear to control its identity.
 * @param respond In-memory responses for named operations.
 * @returns A controllable Host session without credentials or network access.
 */
export function createFakeCloudAccess(respond: Responder): CloudSession {
  return new CloudSession(respond)
}

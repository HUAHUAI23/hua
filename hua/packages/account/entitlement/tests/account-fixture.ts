/** Host 权益与交易测试共用的账号夹具，不读凭据、不访问网络。 */
import { AccountError, createFakeCloudAccess, type AccountSnapshot, type CloudOperation } from '@hua/account'
import type * as entitlement from '../src/index.ts'
import { identity } from './tokens.ts'

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: 200, ...init, headers })
}

export const sampleOverview = {
  balance: '9223372036854775807',
  held: '0',
  available: '9007199254740993',
  monthly_usage: '0',
}

/** 可控的账号绑定与状态流，请求交给 `respond`。 */
export function createFakeAccount(respond: (op: CloudOperation, signal: AbortSignal) => Promise<Response>) {
  const session = createFakeCloudAccess(respond)
  const listeners = new Set<() => void>()
  let snapshot: AccountSnapshot = { phase: 'loading', user: null, accountId: null, tier: null, login: null, error: null }
  let revision = 0

  const publish = (next: AccountSnapshot): void => {
    snapshot = next
    revision += 1
    for (const wake of listeners) wake()
  }

  const account: entitlement.EntitlementAccount = {
    current: () => session.current(),
    request: (binding, operation, signal) => session.request(binding, operation, signal),
    requestPublic: (operation, signal) => session.requestPublic(operation, signal),
    async *watch(signal: AbortSignal): AsyncIterable<AccountSnapshot> {
      let wake: (() => void) | undefined
      let seen = -1
      const listener = (): void => { wake?.() }
      listeners.add(listener)
      const abort = (): void => { wake?.() }
      signal.addEventListener('abort', abort, { once: true })
      try {
        while (!signal.aborted) {
          if (seen !== revision) {
            seen = revision
            yield snapshot
            continue
          }
          await new Promise<void>(resolve => { wake = resolve })
        }
      } finally {
        signal.removeEventListener('abort', abort)
        listeners.delete(listener)
      }
    },
  }

  return {
    account,
    session,
    signIn(target = identity) {
      const binding = session.bind(target)
      publish({
        phase: 'signed-in',
        user: { id: target.userId, displayName: 'Tester' },
        accountId: target.accountId,
        tier: 'studio',
        login: null,
        error: null,
      })
      return binding
    },
    goOffline(target?: typeof identity) {
      if (target && !session.current()) session.bind(target)
      session.goOffline(new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'offline'))
      publish({
        phase: 'offline',
        user: target ? { id: target.userId, displayName: 'Tester' } : snapshot.user,
        accountId: target?.accountId ?? snapshot.accountId,
        tier: snapshot.tier,
        login: null,
        error: 'network',
      })
    },
    signOut() {
      session.clear()
      publish({ phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null })
    },
  }
}

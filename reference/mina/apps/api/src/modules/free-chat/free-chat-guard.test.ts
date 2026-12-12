import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { FakeBillingRepository, FakeSecurityRepository } from '../../test/doubles'
import type { AuthActor } from '../accounts/auth-context'
import { BillingService } from '../billing/billing.service'
import { OperationGuard } from '../security/operation-guard'
import { createFreeChatRoutes, type FreeChatRouteDeps } from './free-chat.routes'

const parts = [{ type: 'text', text: 'Hello' }]
const requests = [
  { name: 'create and send', path: '/conversations', body: { model: 'deepseek-flash', message: { parts } } },
  { name: 'send', path: '/conversations/thread/messages', body: { laneId: 'lane', parts } },
  { name: 'regenerate', path: '/conversations/thread/messages/message/regenerate', body: { model: 'deepseek-flash' } },
  { name: 'edit', path: '/conversations/thread/messages/message/edit', body: { parts } },
  { name: 'fork and send', path: '/conversations/thread/lanes', body: { presetId: null, carry: { mode: 'none' }, message: { parts } } },
  { name: 'compress a new lane', path: '/conversations/thread/lanes', body: { presetId: null, carry: { mode: 'inherit', sourceLaneId: 'lane' }, compress: { keepRecentTurns: 0, detail: 'brief' } } },
  { name: 'regenerate summary', path: '/conversations/thread/lanes/lane/summary/regenerate', body: {} },
  { name: 'compact', path: '/conversations/thread/lanes/lane/compact', body: undefined },
]

const subject = (state: 'active' | 'blocked' | 'restricted' = 'active') => {
  const security = new FakeSecurityRepository()
  security.setAccountSecurityState({ accountId: 'account_1', ownerUserId: 'user_1', accountStatus: state,
    accountRiskStatus: 'normal', userStatus: 'active', userRiskStatus: 'normal' })
  const billing = new BillingService(new FakeBillingRepository({ account_1: 0 }), {
    getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 100, usedBytes: 0 }),
  })
  const guard = new OperationGuard(security, billing, {
    getStorageOverviewForAccount: async () => ({ planName: 'Test', quotaBytes: 100, usedBytes: 0 }),
  })
  // Stop at the service boundary: its credential-aware billing must decide whether credits apply.
  const service = mock(async () => { throw new HttpError(409, 'SERVICE_REACHED', 'Service reached.') })
  const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
  app.use('*', async (c, next) => { c.set('mina.auth.actor', { accountId: 'account_1', userId: 'user_1', role: 'user' }); await next() })
  app.onError((error, c) => {
    if (!(error instanceof HttpError)) throw error
    return c.json({ code: error.code }, error.status)
  })
  app.route('/', createFreeChatRoutes({ operationGuard: guard, conversations: { create: service },
    messages: { send: service, regenerate: service, edit: service },
    lanes: { create: service, regenerateSummary: service, compactNow: service } } as unknown as FreeChatRouteDeps))
  return { app, service }
}

describe('free chat admission', () => {
  test.each(requests)('$name delegates billing at zero balance', async ({ path, body }) => {
    const { app, service } = subject()
    const response = await app.request(path, { method: 'POST', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'SERVICE_REACHED' })
    expect(service).toHaveBeenCalledTimes(1)
  })

  for (const state of ['blocked', 'restricted'] as const) {
    test.each(requests)(`$name still rejects a ${state} account`, async ({ path, body }) => {
      const { app, service } = subject(state)
      const response = await app.request(path, { method: 'POST', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ code: state === 'blocked' ? 'ACCOUNT_BLOCKED' : 'ACCOUNT_RESTRICTED' })
      expect(service).not.toHaveBeenCalled()
    })
  }
})

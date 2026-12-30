import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { AgentSession } from '@mina/contracts/modules/agent-kernel'
import type { EditVersion } from '@mina/contracts/modules/production/edit-protocol'
import type { AccountsService } from '../../modules/accounts/accounts.service'
import type { ProductionEditingPort } from '../../modules/agent-capabilities/video-studio/ports'
import { HttpError } from '../../lib/http/http-error'
import { createEditingRoutes } from './production-editing-routes'

const workspace = { projectId: 'project_1', episodeId: 'episode_1', workflowId: 'workflow_1' }
const session = (production: unknown) => ({
  id: 'session_1', sessionId: 'session_1', accountId: 'account_1', userId: 'user_1',
  autonomy: 'confirm' as const, settings: {}, workspaces: { production },
} as unknown as AgentSession)

const createApp = (production: unknown, overrides: Partial<ProductionEditingPort> = {}) => {
  const accounts = { getActorForSessionToken: async (token: string) => token === 'token'
    ? { accountId: 'account_1', userId: 'user_1', role: 'user' as const }
    : (() => { throw new HttpError(401, 'UNAUTHENTICATED', { fallbackMessage: 'Authentication is required.' }) })() } as unknown as AccountsService
  const editing = {
    get: async () => ({ current: null }),
    takes: async () => ({ items: [] }),
    ...overrides,
  } as unknown as ProductionEditingPort
  const app = new Hono()
  app.onError((error, c) => error instanceof HttpError
    ? c.json({ error: { code: error.code, message: error.fallbackMessage } }, error.status)
    : c.json({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Unexpected error.' } }, 500))
  app.route('/', createEditingRoutes({ accounts, session: async () => session(production), editing }))
  return app
}

describe('production editing routes', () => {
  test('accepts the public session workspace ref returned by the sessions service', async () => {
    const app = createApp(workspace)
    const headers = { Authorization: 'Bearer token' }
    expect((await app.request('/sessions/session_1/production/edit', { headers })).status).toBe(200)
    expect((await app.request('/sessions/session_1/production/takes?limit=40', { headers })).status).toBe(200)
  })

  test('keeps accepting the persisted workspace envelope for compatibility', async () => {
    const app = createApp({ ref: workspace, fingerprint: 'fp_1' })
    const response = await app.request('/sessions/session_1/production/edit', { headers: { Authorization: 'Bearer token' } })
    expect(response.status).toBe(200)
  })

  test('returns a specific not-found error when no production workspace exists', async () => {
    const response = await createApp(undefined).request('/sessions/session_1/production/edit', { headers: { Authorization: 'Bearer token' } })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: 'PRODUCTION_WORKSPACE_NOT_FOUND' } })
  })

  test('forwards the current content hash when finalizing', async () => {
    const calls: unknown[][] = []
    const current: EditVersion = {
      documentId: 'edit_1', version: 2, baseVersion: 1, state: 'finalized', by: 'person',
      at: '2026-01-01T00:00:00.000Z', hash: 'hash', edit: { mode: 'storyboard', clips: [] }, finalizedBy: 'person',
    }
    const app = createApp(workspace, {
      finalize: async (...args) => { calls.push(args); return { current } },
    })
    const response = await app.request('/sessions/session_1/production/edit/finalize', {
      method: 'POST',
      headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 2, expectedHash: 'hash' }),
    })
    expect(response.status).toBe(200)
    expect(calls[0]?.[2]).toBe(2)
    expect(calls[0]?.[4]).toBe('hash')
  })
})

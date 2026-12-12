import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { createAdminGrowthRoutes, type GrowthRouteServices } from './growth.routes'

const actors: Record<string, AuthActor> = {
  admin: { accountId: 'a_admin', role: 'admin', userId: 'u_admin' },
  operator: { accountId: 'a_operator', role: 'operator', userId: 'u_operator' },
  user: { accountId: 'a_user', role: 'user', userId: 'u_user' },
}
const view = { enabled: true, revision: 1 }

/** The growth console's own routes, with services that answer without a database. */
const app = () => {
  const services = {
    settings: { switchView: async () => view },
    readUser: async () => ({}),
  } as unknown as GrowthRouteServices
  const accounts = { getActorForSessionToken: async (token: string) => actors[token]! } as unknown as AccountsService
  return new Hono()
    .onError((error, c) => error instanceof HttpError ? c.json({ code: error.code }, error.status) : c.json({ code: 'INTERNAL' }, 500))
    .route('/admin/growth', createAdminGrowthRoutes(services, accounts))
}
const get = (role: string, path: string) => app().request(path, { headers: { Authorization: `Bearer ${role}` } })

describe('growth console access', () => {
  test('operators and administrators reach the growth console; users do not', async () => {
    expect((await get('admin', '/admin/growth/switch')).status).toBe(200)
    expect((await get('operator', '/admin/growth/switch')).status).toBe(200)
    const denied = await get('user', '/admin/growth/switch')
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ code: 'OPERATOR_REQUIRED' })
  })
})

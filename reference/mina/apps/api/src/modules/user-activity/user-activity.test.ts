import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import type { UserActivityOverview } from '@mina/contracts/modules/admin'
import { HttpError } from '../../lib/http/http-error'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import type { UserActivityRepository } from './user-activity.repository'
import { createUserActivityRoutes } from './user-activity.routes'
import { UserActivityService } from './user-activity.service'

const stamp = '2026-10-16T12:00:00.000Z'
const admin: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const overview: UserActivityOverview = {
  asOf: stamp, from: '2026-09-17', to: '2026-10-16', timeZone: 'UTC',
  summary: { websiteVisitors: 4, activeUsers: 3, newUsers: 1, visitorToUseRate: 0.5,
    imageTasks: 5, videoTasks: 2, succeededTasks: 4, totalTasks: 7, taskSuccessRate: 4 / 7,
    aiCalls: 9, rechargeAmount: 60, rechargeCurrency: 'CNY', rechargeUsers: 2 },
  trend: [{ date: '2026-10-16', websiteVisitors: 4, activeUsers: 3, newUsers: 1 }],
}

function setup(actor?: AuthActor) {
  const readOverview = mock<UserActivityRepository['overview']>(async () => overview)
  const readUsers = mock<UserActivityRepository['users']>(async (query, asOf) => ({ asOf, items: query.q ? [] : [{
    id: 'user_1', name: 'User One', email: 'one@example.com', phone: null, lastActiveAt: stamp,
    activeDays: 2, imageTasks: 3, videoTasks: 1, aiCalls: 4, recharge30dAmount: 30,
  }] }))
  const recordVisit = mock<UserActivityRepository['recordVisit']>(async () => {})
  const readVisitors = mock<UserActivityRepository['visitUsers']>(async query => ({ date: query.date, items: [] }))
  const service = new UserActivityService({ overview: readOverview, users: readUsers, recordVisit, visitUsers: readVisitors }, () => new Date(stamp))
  const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
    .use('*', async (c, next) => { if (actor) c.set('mina.auth.actor', actor); await next() })
    .route('/api/admin/user-activity', createUserActivityRoutes(service, {} as AccountsService))
    .route('/api/user-activity', createUserActivityRoutes(service, {} as AccountsService, true))
    .onError((error, c) => {
      if (error instanceof HttpError) return c.json({ error: { code: error.code, issues: error.issues } }, error.status)
      throw error
    })
  return { app, readOverview, readUsers, recordVisit, readVisitors }
}

describe('user activity analytics HTTP contract', () => {
  test('admin reads resolve bounded UTC windows and expose validated metrics', async () => {
    const { app, readOverview, readUsers } = setup(admin)
    const response = await app.request('/api/admin/user-activity/overview?range=7d')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect((await response.json() as { item: UserActivityOverview }).item.summary).toMatchObject({ websiteVisitors: 4, activeUsers: 3, visitorToUseRate: 0.5 })
    expect(readOverview).toHaveBeenCalledWith({ from: '2026-10-10', to: '2026-10-16', asOf: stamp })

    const users = await app.request('/api/admin/user-activity/users?from=2026-10-10&to=2026-10-16&limit=20')
    expect(users.status).toBe(200)
    expect(await users.json()).toMatchObject({ items: [{ id: 'user_1', recharge30dAmount: 30 }] })
    expect(readUsers).toHaveBeenCalledWith({ from: '2026-10-10', to: '2026-10-16', sort: 'recharge30dAmount', direction: 'desc', limit: 20 }, stamp)
  })

  test('allows verified users to report visits while keeping visitor lists admin-only', async () => {
    const user: AuthActor = { ...admin, userId: 'user', role: 'user' }
    const { app, recordVisit, readVisitors } = setup(user)
    expect((await app.request('/api/user-activity/visit', { method: 'POST' })).status).toBe(200)
    expect(recordVisit).toHaveBeenCalledWith('user')
    expect((await app.request('/api/admin/user-activity/visitors?date=2026-10-16')).status).toBe(403)
    expect(readVisitors).not.toHaveBeenCalled()
  })

  test('rejects unauthorized, malformed, reversed, and oversized reads before repository access', async () => {
    for (const [actor, expectedStatus, expectedCode] of [[undefined, 401, 'UNAUTHENTICATED'], [{ ...admin, role: 'user' as const }, 403, 'OPERATOR_REQUIRED']] as const) {
      const { app, readOverview } = setup(actor)
      const response = await app.request('/api/admin/user-activity/overview?range=custom')
      expect(response.status).toBe(expectedStatus)
      expect(await response.json()).toMatchObject({ error: { code: expectedCode } })
      expect(readOverview).not.toHaveBeenCalled()
    }
    const { app, readOverview, readUsers } = setup(admin)
    for (const path of [
      '/overview?range=custom&from=2026-10-16&to=2026-10-15',
      '/overview?range=custom&from=2026-01-01&to=2026-04-01',
      '/users?from=2026-10-01&to=2026-10-16&limit=51',
    ]) expect((await app.request(`/api/admin/user-activity${path}`)).status).toBe(400)
    expect(readOverview).not.toHaveBeenCalled()
    expect(readUsers).not.toHaveBeenCalled()
  })

  test('caches identical reads briefly without mixing searches', async () => {
    const { app, readOverview, readUsers } = setup(admin)
    await app.request('/api/admin/user-activity/overview?range=30d')
    await app.request('/api/admin/user-activity/overview?range=30d')
    expect(readOverview).toHaveBeenCalledTimes(1)
    await app.request('/api/admin/user-activity/users?from=2026-10-01&to=2026-10-16&limit=20')
    await app.request('/api/admin/user-activity/users?from=2026-10-01&to=2026-10-16&limit=20&q=none')
    expect(readUsers).toHaveBeenCalledTimes(2)
  })

  test('applies a per-admin request ceiling', async () => {
    const { app, readOverview } = setup(admin)
    for (let index = 0; index < 120; index += 1) await app.request('/api/admin/user-activity/overview?range=30d')
    const limited = await app.request('/api/admin/user-activity/overview?range=30d')
    expect(limited.status).toBe(429)
    expect(await limited.json()).toMatchObject({ error: { code: 'USER_ACTIVITY_RATE_LIMITED' } })
    expect(readOverview).toHaveBeenCalledTimes(1)
  })
})

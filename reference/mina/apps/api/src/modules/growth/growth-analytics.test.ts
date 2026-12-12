import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import type { GrowthOverview } from '@mina/contracts/modules/growth'
import { HttpError } from '../../lib/http/http-error'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import type { GrowthAnalyticsRepository } from './growth-analytics.repository'
import { createGrowthAnalyticsRoutes } from './growth-analytics.routes'
import { GrowthAnalyticsService } from './growth-analytics.service'

const stamp = '2026-10-16T12:00:00.000Z'
const admin: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const fixture: GrowthOverview = {
  asOf: stamp, from: '2026-09-17', to: '2026-10-16', timeZone: 'UTC', currency: 'CNY', environment: 'production',
  summary: { amountMinor: 0, paidOrderCount: 0, newPaidMemberCount: 0, activeMemberCount: 0, trialMemberCount: 0, expiringMemberCount: 0, pendingOrderCount: 0, paymentSuccessRate: null },
  trend: [], tiers: [], methods: [],
}
function setup(actor?: AuthActor) {
  const overview = mock<GrowthAnalyticsRepository['overview']>(async () => fixture)
  const members = mock<GrowthAnalyticsRepository['members']>(async (_, asOf) => ({ asOf, items: [] }))
  const service = new GrowthAnalyticsService({ overview, members }, () => new Date(stamp))
  const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
    .use('*', async (c, next) => { if (actor) c.set('mina.auth.actor', actor); await next() })
    .route('/api/admin/growth', createGrowthAnalyticsRoutes(service, {} as AccountsService))
    .onError((error, c) => {
      if (error instanceof HttpError) return c.json({ error: { code: error.code, issues: error.issues } }, error.status)
      throw error
    })
  return { service, app, overview, members }
}

describe('growth analytics policy and HTTP contract', () => {
  test('presets resolve inclusive UTC calendar windows and custom ranges preserve the selected environment', async () => {
    const { service, overview } = setup(admin)
    for (const [range, from] of [['7d', '2026-10-10'], ['30d', '2026-09-17'], ['90d', '2026-07-19']] as const) {
      await service.overview(admin, { range })
      expect(overview).toHaveBeenLastCalledWith({ from, to: '2026-10-16', asOf: stamp, environment: 'production' })
    }
    await service.overview(admin, { range: 'custom', from: '2026-02-01', to: '2026-02-03', environment: 'sandbox' })
    expect(overview).toHaveBeenLastCalledWith({ from: '2026-02-01', to: '2026-02-03', asOf: stamp, environment: 'sandbox' })
  })

  test('unauthenticated and non-admin requests never touch analytics, even with malformed input', async () => {
    for (const [actor, status, code] of [[undefined, 401, 'UNAUTHENTICATED'], [{ ...admin, role: 'user' as const }, 403, 'OPERATOR_REQUIRED']] as const) {
      const { app, overview, members } = setup(actor)
      for (const path of ['overview?range=invalid', 'members?limit=1000']) {
        const response = await app.request(`/api/admin/growth/${path}`)
        expect(response.status).toBe(status)
        expect(await response.json()).toMatchObject({ error: { code } })
        expect(response.headers.get('Cache-Control')).toBe('no-store')
      }
      expect(overview).not.toHaveBeenCalled()
      expect(members).not.toHaveBeenCalled()
    }
  })

  test('rejects missing, reversed, invalid and oversized custom dates and unbounded member reads', async () => {
    const { app, overview, members } = setup(admin)
    for (const path of [
      'overview?range=custom',
      'overview?range=custom&from=2026-10-16&to=2026-10-15',
      'overview?range=custom&from=2026-02-30&to=2026-03-01',
      'overview?range=custom&from=2025-01-01&to=2026-01-02',
      'overview?environment=unknown', 'members?limit=101', 'members?limit=0', 'members?status=unknown',
    ]) {
      const response = await app.request(`/api/admin/growth/${path}`)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED', issues: expect.any(Array) } })
    }
    expect(overview).not.toHaveBeenCalled()
    expect(members).not.toHaveBeenCalled()
  })

  test('exposes validated response envelopes with private no-store reads and normalized member filters', async () => {
    const { app, members } = setup(admin)
    const response = await app.request('/api/admin/growth/overview')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ item: fixture })
    const memberResponse = await app.request('/api/admin/growth/members?limit=2&status=expiring&q=%20Studio%20&tierId=pro&source=trial&cursor=account_2')
    expect(memberResponse.status).toBe(200)
    expect(await memberResponse.json()).toEqual({ asOf: stamp, items: [] })
    expect(members).toHaveBeenCalledWith({ limit: 2, status: 'expiring', q: 'Studio', tierId: 'pro', source: 'trial', cursor: 'account_2' }, stamp)
  })
})

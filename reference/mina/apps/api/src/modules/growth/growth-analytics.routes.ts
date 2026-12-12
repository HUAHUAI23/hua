import { Hono } from 'hono'
import { GrowthAnalyticsQuerySchema, GrowthOverviewResponseSchema, GrowthMemberQuerySchema, GrowthMemberListResponseSchema } from '@mina/contracts/modules/growth'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertOperator } from '../accounts/authorization'
import type { GrowthAnalyticsService } from './growth-analytics.service'

export const createGrowthAnalyticsRoutes = (service: GrowthAnalyticsService, accounts: AccountsService) => new Hono()
  .use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    assertOperator(await requireAuthActor(c, accounts))
    await next()
  })
  .get('/overview', apiValidator('query', GrowthAnalyticsQuerySchema), async c =>
    c.json(GrowthOverviewResponseSchema.parse({ item: await service.overview(await requireAuthActor(c, accounts), c.req.valid('query')) })))
  .get('/members', apiValidator('query', GrowthMemberQuerySchema), async c =>
    c.json(GrowthMemberListResponseSchema.parse(await service.members(await requireAuthActor(c, accounts), c.req.valid('query')))))

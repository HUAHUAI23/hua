import { Hono } from 'hono'
import {
  UserActivityOverviewResponseSchema,
  UserActivityQuerySchema,
  UserActivityUserQuerySchema,
  UserActivityUsersResponseSchema,
  UserActivityVisitUsersQuerySchema,
  UserActivityVisitUsersResponseSchema,
  UserActivityVisitReportResponseSchema,
} from '@mina/contracts/modules/admin'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertOperator } from '../accounts/authorization'
import type { UserActivityService } from './user-activity.service'

export const createUserActivityRoutes = (service: UserActivityService, accounts: AccountsService, publicVisitRoute = false) => new Hono()
  .use('*', async (c, next) => { c.header('Cache-Control', 'private, no-store'); await next() })
  .use('/visit', async (c, next) => { if (!publicVisitRoute) assertOperator(await requireAuthActor(c, accounts)); await next() })
  .use('/overview', async (c, next) => { assertOperator(await requireAuthActor(c, accounts)); await next() })
  .use('/users', async (c, next) => { assertOperator(await requireAuthActor(c, accounts)); await next() })
  .use('/visitors', async (c, next) => { assertOperator(await requireAuthActor(c, accounts)); await next() })
  .post('/visit', async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.recordVisit(actor)
    return c.json(UserActivityVisitReportResponseSchema.parse({ recorded: true }))
  })
  .get('/overview', apiValidator('query', UserActivityQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts); assertOperator(actor)
    return c.json(UserActivityOverviewResponseSchema.parse({ item: await service.overview(actor, c.req.valid('query')) }))
  })
  .get('/users', apiValidator('query', UserActivityUserQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts); assertOperator(actor)
    return c.json(UserActivityUsersResponseSchema.parse(await service.users(actor, c.req.valid('query'))))
  })
  .get('/visitors', apiValidator('query', UserActivityVisitUsersQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts); assertOperator(actor)
    return c.json(UserActivityVisitUsersResponseSchema.parse(await service.visitUsers(actor, c.req.valid('query'))))
  })

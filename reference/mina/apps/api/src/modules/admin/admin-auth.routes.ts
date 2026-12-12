import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AdminAuthOverviewSchema, AdminIpAuthSchema, AdminUserAuthSchema, AuthIpQuerySchema, ResetIpAuthSchema, ResetUserAuthSchema, UpdateAuthPolicySchema } from '@mina/contracts/modules/admin'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AuthPolicyService } from '../security/auth-policy.service'
import { apiValidator } from '../../lib/http/validation'

export const createAdminAuthRoutes = (service: AuthPolicyService, accounts: AccountsService) => new Hono()
  .use('*', bodyLimit({ maxSize: 16384 }))
  .use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })
  .get('/settings', async c => c.json(AdminAuthOverviewSchema.parse(await service.overview(await requireAuthActor(c, accounts)))))
  .put('/settings', apiValidator('json', UpdateAuthPolicySchema), async c =>
    c.json(AdminAuthOverviewSchema.parse(await service.update(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/users/:userId', async c => c.json(AdminUserAuthSchema.parse(await service.user(await requireAuthActor(c, accounts), c.req.param('userId')))))
  .post('/users/:userId/reset', apiValidator('json', ResetUserAuthSchema), async c =>
    c.json(AdminUserAuthSchema.parse(await service.resetUser(await requireAuthActor(c, accounts), c.req.param('userId'), c.req.valid('json')))))
  .get('/ip', apiValidator('query', AuthIpQuerySchema), async c =>
    c.json(AdminIpAuthSchema.parse(await service.ip(await requireAuthActor(c, accounts), c.req.valid('query').ip))))
  .post('/ip/reset', apiValidator('json', ResetIpAuthSchema), async c => {
    const { ip, reason } = c.req.valid('json')
    return c.json(AdminIpAuthSchema.parse(await service.resetIp(await requireAuthActor(c, accounts), ip, reason)))
  })

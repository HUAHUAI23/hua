import { Hono } from 'hono'
import { z } from 'zod'
import { MoguPortalLinkSchema, MoguReferralSettingsSchema, MoguUserInviteSchema, SaveMoguReferralSettingsSchema } from '@mina/contracts/schemas/mogu-referral'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { MoguReferralService } from './mogu-referral.service'

export const createMoguPortalRoutes = (service: MoguReferralService, accounts: AccountsService) => new Hono()
  .get('/', async c => c.json(MoguPortalLinkSchema.parse(await service.portalLink(await requireAuthActor(c, accounts)))))

export const createAdminMoguReferralRoutes = (service: MoguReferralService, accounts: AccountsService) => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/', async c => c.json(MoguReferralSettingsSchema.parse(await service.settings(await requireAuthActor(c, accounts)))))
  .put('/', apiValidator('json', SaveMoguReferralSettingsSchema), async c =>
    c.json(MoguReferralSettingsSchema.parse(await service.saveSettings(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/users/:userId', apiValidator('param', z.object({ userId: z.string().min(1).max(120) })), async c =>
    c.json(MoguUserInviteSchema.parse(await service.userCode(await requireAuthActor(c, accounts), c.req.valid('param').userId))))
  .put('/users/:userId', apiValidator('param', z.object({ userId: z.string().min(1).max(120) })), apiValidator('json', MoguUserInviteSchema), async c =>
    c.json(MoguUserInviteSchema.parse(await service.saveUserCode(await requireAuthActor(c, accounts), c.req.valid('param').userId, c.req.valid('json')))))

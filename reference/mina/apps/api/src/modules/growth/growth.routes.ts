import { AdminUserResponseSchema, type AdminUserSummary } from '@mina/contracts/modules/admin'
import {
  AccountMembershipCatalogResponseSchema,
  AdminMembershipOrderListQuerySchema,
  AdminMembershipOrderListResponseSchema,
  AdminMembershipOrderResponseSchema,
  CreateMembershipOrderSchema,
  MembershipAccessViewSchema,
  MembershipOrderListQuerySchema,
  MembershipOrderListResponseSchema,
  MembershipOrderParamsSchema,
  MembershipOrderQuerySchema,
  MembershipOrderResponseSchema,
  SaveMembershipAccessSchema,
  AccountInvitationListQuerySchema,
  AccountInvitationListResponseSchema,
  AccountInviteOverviewResponseSchema,
  AccountMembershipResponseSchema,
  InviteCodeParamsSchema,
  InvitePolicyViewSchema,
  MembershipTierListResponseSchema,
  MembershipTierParamsSchema,
  MembershipTierResponseSchema,
  PublicInviteSchema,
  QuotaEnforcementViewSchema,
  GrowthSwitchViewSchema,
  ReorderMembershipTiersSchema,
  SaveGrowthSwitchSchema,
  SaveInvitePolicySchema,
  SaveMembershipTierSchema,
  SaveQuotaEnforcementSchema,
  UpdateAdminUserMembershipSchema,
} from '@mina/contracts/modules/growth'
import { Hono, type Context } from 'hono'
import { z } from 'zod'

import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import { getRequestClientContext } from '../../lib/http/request-client'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertOperator } from '../accounts/authorization'
import type { GrowthSettingsService } from './growth-settings.service'
import type { InvitesService } from './invites.service'
import type { MembershipCommerceService } from './membership-commerce.service'
import type { MembershipService } from './membership.service'
import type { QuotaService } from './quota.service'

export interface GrowthRouteServices {
  quota: QuotaService
  invites: InvitesService
  membership: MembershipService
  settings: GrowthSettingsService
  commerce: MembershipCommerceService
  /** The admin user row after a change, so the console can update in place. */
  readUser(actor: AuthActor, userId: string): Promise<AdminUserSummary>
}

const UserParamsSchema = z.object({ userId: z.string().min(1) })

/** The account's own membership and invitations. Mounted under `/api/account`. */
export const createAccountGrowthRoutes = (services: GrowthRouteServices, accounts: AccountsService) => {
  // While growth is off these endpoints do not exist for members. A per-route check, not
  // `use('*')`: this router is mounted on `/account` and a wildcard would gate all of it.
  const member = async (c: Context) => {
    if (!services.settings.enabled()) throw new HttpError(404, 'GROWTH_DISABLED', { fallbackMessage: 'Membership and invitations are not available.', messageKey: 'api_error_not_found' })
    return requireAuthActor(c, accounts)
  }
  return new Hono()
  .get('/membership', async c => {
    const actor = await member(c)
    return c.json(AccountMembershipResponseSchema.parse({ item: await services.quota.membership(actor.accountId) }))
  })
  .get('/membership/plans', async c => {
    const actor = await member(c)
    return c.json(AccountMembershipCatalogResponseSchema.parse({ item: await services.commerce.catalog(actor.accountId) }))
  })
  .post('/membership/orders', apiValidator('json', CreateMembershipOrderSchema), async c => {
    const actor = await member(c)
    return c.json(MembershipOrderResponseSchema.parse({ item: await services.commerce.createOrder(actor, c.req.valid('json')) }), 201)
  })
  .get('/membership/orders', apiValidator('query', MembershipOrderListQuerySchema), async c => {
    const actor = await member(c)
    return c.json(MembershipOrderListResponseSchema.parse(await services.commerce.orders(actor.accountId, c.req.valid('query'))))
  })
  .get('/membership/orders/:orderId', apiValidator('param', MembershipOrderParamsSchema), apiValidator('query', MembershipOrderQuerySchema), async c => {
    const actor = await member(c)
    const item = await services.commerce.order(actor.accountId, c.req.valid('param').orderId, c.req.valid('query').sync)
    return c.json(MembershipOrderResponseSchema.parse({ item }))
  })
  .post('/membership/orders/:orderId/cancel', apiValidator('param', MembershipOrderParamsSchema), async c => {
    const actor = await member(c)
    return c.json(MembershipOrderResponseSchema.parse({ item: await services.commerce.cancelOrder(actor.accountId, c.req.valid('param').orderId) }))
  })
  .get('/invites', async c => {
    const actor = await member(c)
    return c.json(AccountInviteOverviewResponseSchema.parse({ item: await services.invites.overview(actor.accountId) }))
  })
  .get('/invites/invitations', apiValidator('query', AccountInvitationListQuerySchema), async c => {
    const actor = await member(c)
    return c.json(AccountInvitationListResponseSchema.parse(await services.invites.list(actor.accountId, c.req.valid('query'))))
  })
  .post('/invites/rotate', async c => {
    const actor = await member(c)
    return c.json(AccountInviteOverviewResponseSchema.parse({ item: await services.invites.rotate(actor.accountId) }))
  })
}

/** Read by the sign-up screen before an account exists. Mounted under `/api/invites`. */
export const createPublicInviteRoutes = (services: Pick<GrowthRouteServices, 'invites'>) => new Hono()
  .get('/:code', apiValidator('param', InviteCodeParamsSchema), async c =>
    c.json(PublicInviteSchema.parse(await services.invites.publicInvite(c.req.valid('param').code, getRequestClientContext(c)))))

/** Tiers, the enforcement switch, the invitation policy. Mounted under `/api/admin/growth`. */
export const createAdminGrowthRoutes = (services: GrowthRouteServices, accounts: AccountsService) => new Hono()
  .use('*', async (c, next) => { assertOperator(await requireAuthActor(c, accounts)); await next() })
  .get('/switch', async c => c.json(GrowthSwitchViewSchema.parse(await services.settings.switchView(await requireAuthActor(c, accounts)))))
  .put('/switch', apiValidator('json', SaveGrowthSwitchSchema), async c =>
    c.json(GrowthSwitchViewSchema.parse(await services.settings.saveSwitch(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/tiers', async c => c.json(MembershipTierListResponseSchema.parse(await services.membership.list(await requireAuthActor(c, accounts)))))
  .post('/tiers', apiValidator('json', SaveMembershipTierSchema), async c =>
    c.json(MembershipTierResponseSchema.parse({ item: await services.membership.create(await requireAuthActor(c, accounts), c.req.valid('json')) }), 201))
  .put('/tiers/order', apiValidator('json', ReorderMembershipTiersSchema), async c => {
    await services.membership.reorder(await requireAuthActor(c, accounts), c.req.valid('json'))
    return c.json({ success: true as const })
  })
  .put('/tiers/:tierId', apiValidator('param', MembershipTierParamsSchema), apiValidator('json', SaveMembershipTierSchema), async c =>
    c.json(MembershipTierResponseSchema.parse({ item: await services.membership.update(await requireAuthActor(c, accounts), c.req.valid('param').tierId, c.req.valid('json')) })))
  .delete('/tiers/:tierId', apiValidator('param', MembershipTierParamsSchema), async c => {
    await services.membership.remove(await requireAuthActor(c, accounts), c.req.valid('param').tierId)
    return c.json({ success: true as const })
  })
  .post('/tiers/:tierId/default', apiValidator('param', MembershipTierParamsSchema), async c => {
    await services.membership.makeDefault(await requireAuthActor(c, accounts), c.req.valid('param').tierId)
    return c.json({ success: true as const })
  })
  .put('/enforcement', apiValidator('json', SaveQuotaEnforcementSchema), async c =>
    c.json(QuotaEnforcementViewSchema.parse(await services.settings.saveEnforcement(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/invite-policy', async c => c.json(InvitePolicyViewSchema.parse(await services.settings.invitePolicyView(await requireAuthActor(c, accounts)))))
  .put('/invite-policy', apiValidator('json', SaveInvitePolicySchema), async c =>
    c.json(InvitePolicyViewSchema.parse(await services.settings.saveInvitePolicy(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/access', async c => c.json(MembershipAccessViewSchema.parse(await services.settings.membershipAccessView(await requireAuthActor(c, accounts)))))
  .put('/access', apiValidator('json', SaveMembershipAccessSchema), async c =>
    c.json(MembershipAccessViewSchema.parse(await services.settings.saveMembershipAccess(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .get('/orders', apiValidator('query', AdminMembershipOrderListQuerySchema), async c =>
    c.json(AdminMembershipOrderListResponseSchema.parse(await services.commerce.adminOrders(await requireAuthActor(c, accounts), c.req.valid('query')))))
  .get('/orders/:orderId', apiValidator('param', MembershipOrderParamsSchema), async c =>
    c.json(AdminMembershipOrderResponseSchema.parse({ item: await services.commerce.adminOrder(await requireAuthActor(c, accounts), c.req.valid('param').orderId) })))
  .post('/orders/:orderId/cancel', apiValidator('param', MembershipOrderParamsSchema), async c =>
    c.json(AdminMembershipOrderResponseSchema.parse({ item: await services.commerce.adminCancel(await requireAuthActor(c, accounts), c.req.valid('param').orderId) })))
  .put('/users/:userId/membership', apiValidator('param', UserParamsSchema), apiValidator('json', UpdateAdminUserMembershipSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { userId } = c.req.valid('param')
    const accountId = await services.membership.assign(actor, userId, c.req.valid('json'))
    services.quota.forget(accountId)
    return c.json(AdminUserResponseSchema.parse({ item: await services.readUser(actor, userId) }))
  })

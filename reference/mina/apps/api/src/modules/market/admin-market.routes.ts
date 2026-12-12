import {
  AdminMarketListingActionSchema,
  AdminMarketListingListResponseSchema,
  AdminMarketListingQuerySchema,
  AdminMarketListingResponseSchema,
  AdminMarketOrderListResponseSchema,
  AdminMarketOrderQuerySchema,
  AdminMarketOrderResponseSchema,
  AdminMarketRefundSchema,
  AdminMarketReportListResponseSchema,
  AdminMarketReportQuerySchema,
  AdminMarketReportResponseSchema,
  AdminMarketReviewDecisionSchema,
  AdminMarketReviewQueueResponseSchema,
  AdminMarketTagResponseSchema,
  AdminMarketTagsResponseSchema,
  AdminMarketVersionDetailResponseSchema,
  MarketAnalyticsQuerySchema,
  MarketAnalyticsSchema,
  MarketCursorQuerySchema,
  MarketPolicyViewSchema,
  ResolveMarketReportSchema,
  SaveMarketPolicySchema,
  SaveMarketTagSchema,
} from '@mina/contracts/modules/market'
import { getRequestLocale } from '@mina/i18n/server'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { MarketAdminService } from './market-admin.service'

const idParam = z.object({ id: z.string().min(1).max(200) })

/** Mounted at `/admin/market`; every handler asserts an administrator in the service. */
export const createAdminMarketRoutes = (service: MarketAdminService, accounts: AccountsService): Hono => new Hono()
  .get('/queue', apiValidator('query', MarketCursorQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = c.req.valid('query')
    return c.json(AdminMarketReviewQueueResponseSchema.parse(await service.queue(actor, query.cursor, query.limit)))
  })
  .get('/versions/:id', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketVersionDetailResponseSchema.parse({ item: await service.versionDetail(actor, c.req.valid('param').id, getRequestLocale(c)) }))
  })
  .post('/versions/:id/decision', apiValidator('param', idParam), apiValidator('json', AdminMarketReviewDecisionSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.decide(actor, c.req.valid('param').id, c.req.valid('json'))
    return c.json({ ok: true })
  })
  .get('/listings', apiValidator('query', AdminMarketListingQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketListingListResponseSchema.parse(await service.listings(actor, c.req.valid('query'))))
  })
  .post('/listings/:id/action', apiValidator('param', idParam), apiValidator('json', AdminMarketListingActionSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketListingResponseSchema.parse({ item: await service.listingAction(actor, c.req.valid('param').id, c.req.valid('json')) }))
  })
  .get('/orders', apiValidator('query', AdminMarketOrderQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketOrderListResponseSchema.parse(await service.orders(actor, c.req.valid('query'))))
  })
  .post('/orders/:id/refund', apiValidator('param', idParam), apiValidator('json', AdminMarketRefundSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketOrderResponseSchema.parse({ item: await service.refund(actor, c.req.valid('param').id, c.req.valid('json')) }))
  })
  .get('/reports', apiValidator('query', AdminMarketReportQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketReportListResponseSchema.parse(await service.reports(actor, c.req.valid('query'), getRequestLocale(c))))
  })
  .post('/reports/:id/resolve', apiValidator('param', idParam), apiValidator('json', ResolveMarketReportSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketReportResponseSchema.parse({ item: await service.resolveReport(actor, c.req.valid('param').id, c.req.valid('json'), getRequestLocale(c)) }))
  })
  .get('/tags', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketTagsResponseSchema.parse({ items: await service.tags(actor) }))
  })
  .post('/tags', apiValidator('json', SaveMarketTagSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketTagResponseSchema.parse({ item: await service.createTag(actor, c.req.valid('json')) }), 201)
  })
  .put('/tags/:id', apiValidator('param', idParam), apiValidator('json', SaveMarketTagSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminMarketTagResponseSchema.parse({ item: await service.updateTag(actor, c.req.valid('param').id, c.req.valid('json')) }))
  })
  .delete('/tags/:id', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.deleteTag(actor, c.req.valid('param').id)
    return c.json({ deleted: true })
  })
  .get('/policy', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: MarketPolicyViewSchema.parse(await service.policy(actor)) })
  })
  .put('/policy', apiValidator('json', SaveMarketPolicySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: MarketPolicyViewSchema.parse(await service.savePolicy(actor, c.req.valid('json'))) })
  })
  .get('/analytics', apiValidator('query', MarketAnalyticsQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: MarketAnalyticsSchema.parse(await service.analyticsView(actor, c.req.valid('query'))) })
  })

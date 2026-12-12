import {
  CreateMarketListingSchema,
  CreateMarketReportSchema,
  ForkMarketPurchaseResponseSchema,
  ForkMarketPurchaseSchema,
  MarketAccessSchema,
  MarketContentResponseSchema,
  MarketCursorQuerySchema,
  MarketFeaturedResponseSchema,
  MarketKindSchema,
  MarketListingDetailResponseSchema,
  MarketListQuerySchema,
  MarketListResponseSchema,
  MarketPurchaseListQuerySchema,
  MarketPurchaseListResponseSchema,
  MarketPurchaseResponseSchema,
  MarketReportListResponseSchema,
  MarketReportResponseSchema,
  MarketReviewListResponseSchema,
  MarketReviewResponseSchema,
  MarketSellerListingResponseSchema,
  MarketSellerListQuerySchema,
  MarketSellerListingsResponseSchema,
  MarketSellerOrdersResponseSchema,
  MarketSourcesQuerySchema,
  MarketSourcesResponseSchema,
  MarketTagsResponseSchema,
  MarketTrialResponseSchema,
  PurchaseMarketListingSchema,
  ReplyMarketReviewSchema,
  SaveMarketDraftSchema,
  SubmitMarketListingSchema,
  UpdateMarketPriceSchema,
  UpdateMarketVisibilitySchema,
  UpsertMarketReviewSchema,
} from '@mina/contracts/modules/market'
import { getRequestLocale } from '@mina/i18n/server'
import { Hono } from 'hono'
import { z } from 'zod'

import { setPrivateContentRedirectHeaders } from '../../lib/http/private-content-redirect'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import type { MarketCatalogService } from './market-catalog.service'
import type { MarketCommunityService } from './market-community.service'
import type { MarketPurchasesService } from './market-purchases.service'
import type { MarketSellerService } from './market-seller.service'
import type { MarketTrialsService } from './market-trials.service'

export interface MarketRouteServices {
  catalog: MarketCatalogService
  seller: MarketSellerService
  purchases: MarketPurchasesService
  community: MarketCommunityService
  trials: MarketTrialsService
}

const idParam = z.object({ id: z.string().min(1).max(200) })
const coverParam = idParam.extend({ variant: z.enum(['card', 'hero']) })
const kindQuery = z.object({ kind: MarketKindSchema.optional() })

/** Mounted at `/market`: browsing, buying, trying, reviewing, reporting and selling. */
export const createMarketRoutes = (services: MarketRouteServices, accounts: AccountsService): Hono => new Hono()
  .get('/access', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: MarketAccessSchema.parse(await services.catalog.access(actor)) })
  })
  .get('/tags', apiValidator('query', kindQuery), async c => {
    await requireAuthActor(c, accounts)
    return c.json(MarketTagsResponseSchema.parse({ items: await services.catalog.tags(getRequestLocale(c), c.req.valid('query').kind) }))
  })
  .get('/listings', apiValidator('query', MarketListQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketListResponseSchema.parse(await services.catalog.list(actor, c.req.valid('query'), getRequestLocale(c))))
  })
  .get('/featured', apiValidator('query', z.object({ kind: MarketKindSchema.default('script') })), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketFeaturedResponseSchema.parse({ items: await services.catalog.featured(actor, c.req.valid('query').kind, getRequestLocale(c)) }))
  })
  .get('/listings/:id', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketListingDetailResponseSchema.parse({ item: await services.catalog.detail(actor, c.req.valid('param').id, getRequestLocale(c)) }))
  })
  .get('/listings/:id/reviews', apiValidator('param', idParam), apiValidator('query', MarketCursorQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = c.req.valid('query')
    return c.json(MarketReviewListResponseSchema.parse(await services.catalog.reviews(actor, c.req.valid('param').id, query.cursor, query.limit)))
  })
  .put('/listings/:id/review', apiValidator('param', idParam), apiValidator('json', UpsertMarketReviewSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketReviewResponseSchema.parse({ item: await services.community.upsertReview(actor, c.req.valid('param').id, c.req.valid('json')) }))
  })
  .get('/listings/:id/content', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketContentResponseSchema.parse({ item: await services.catalog.content(actor, c.req.valid('param').id) }))
  })
  .get('/listings/:id/cover/:variant', apiValidator('param', coverParam), async c => {
    const actor = await requireBrowserContentAuthActor(c, accounts)
    const params = c.req.valid('param')
    const url = await services.catalog.listingCoverUrl(actor, params.id, params.variant)
    setPrivateContentRedirectHeaders(c)
    return c.redirect(url, 302)
  })
  .get('/versions/:id/cover/:variant', apiValidator('param', coverParam), async c => {
    const actor = await requireBrowserContentAuthActor(c, accounts)
    const params = c.req.valid('param')
    const url = await services.catalog.versionCoverUrl(actor, params.id, params.variant)
    setPrivateContentRedirectHeaders(c)
    return c.redirect(url, 302)
  })
  .post('/listings/:id/purchase', apiValidator('param', idParam), apiValidator('json', PurchaseMarketListingSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketPurchaseResponseSchema.parse({ item: await services.purchases.purchase(actor, c.req.valid('param').id, c.req.valid('json').expectedPrice) }), 201)
  })
  .post('/listings/:id/trial', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketTrialResponseSchema.parse({ item: await services.trials.start(actor, c.req.valid('param').id) }), 201)
  })
  .post('/reviews/:id/reply', apiValidator('param', idParam), apiValidator('json', ReplyMarketReviewSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketReviewResponseSchema.parse({ item: await services.community.replyReview(actor, c.req.valid('param').id, c.req.valid('json').body) }))
  })
  .post('/reports', apiValidator('json', CreateMarketReportSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketReportResponseSchema.parse({ item: await services.community.report(actor, c.req.valid('json')) }), 201)
  })
  .get('/reports', apiValidator('query', MarketCursorQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = c.req.valid('query')
    return c.json(MarketReportListResponseSchema.parse(await services.community.myReports(actor, query.cursor, query.limit)))
  })
  .get('/purchases', apiValidator('query', MarketPurchaseListQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketPurchaseListResponseSchema.parse(await services.purchases.purchases(actor, c.req.valid('query'))))
  })
  .post('/purchases/:id/restore', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketPurchaseResponseSchema.parse({ item: await services.purchases.restoreShell(actor, c.req.valid('param').id) }))
  })
  .post('/purchases/:id/fork', apiValidator('param', idParam), apiValidator('json', ForkMarketPurchaseSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ForkMarketPurchaseResponseSchema.parse(await services.purchases.fork(actor, c.req.valid('param').id, c.req.valid('json').name)), 201)
  })
  // Selling
  .get('/sources', apiValidator('query', MarketSourcesQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSourcesResponseSchema.parse({ items: await services.seller.sourcePackages(actor, c.req.valid('query').kind) }))
  })
  .get('/seller/listings', apiValidator('query', MarketSellerListQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = c.req.valid('query')
    return c.json(MarketSellerListingsResponseSchema.parse(await services.seller.listings(actor, query.cursor, query.limit, query.archived)))
  })
  .post('/seller/listings', apiValidator('json', CreateMarketListingSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.create(actor, c.req.valid('json')) }), 201)
  })
  .get('/seller/listings/:id', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.detail(actor, c.req.valid('param').id) }))
  })
  .delete('/seller/listings/:id', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    await services.seller.deleteListing(actor, c.req.valid('param').id)
    return c.json({ deleted: true })
  })
  .post('/seller/listings/:id/archive', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.setArchived(actor, c.req.valid('param').id, true) }))
  })
  .post('/seller/listings/:id/unarchive', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.setArchived(actor, c.req.valid('param').id, false) }))
  })
  .put('/seller/listings/:id/draft', apiValidator('param', idParam), apiValidator('json', SaveMarketDraftSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.saveDraft(actor, c.req.valid('param').id, c.req.valid('json').draft) }))
  })
  .delete('/seller/listings/:id/draft', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    const deleted = await services.seller.discardDraft(actor, c.req.valid('param').id)
    return c.json({ deleted })
  })
  .post('/seller/listings/:id/submit', apiValidator('param', idParam), apiValidator('json', SubmitMarketListingSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.submit(actor, c.req.valid('param').id) }))
  })
  .post('/seller/listings/:id/withdraw', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.withdraw(actor, c.req.valid('param').id) }))
  })
  .put('/seller/listings/:id/price', apiValidator('param', idParam), apiValidator('json', UpdateMarketPriceSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.updatePrice(actor, c.req.valid('param').id, c.req.valid('json').price) }))
  })
  .put('/seller/listings/:id/visibility', apiValidator('param', idParam), apiValidator('json', UpdateMarketVisibilitySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.updateVisibility(actor, c.req.valid('param').id, c.req.valid('json').visibility) }))
  })
  .post('/seller/listings/:id/delist', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.delist(actor, c.req.valid('param').id) }))
  })
  .post('/seller/listings/:id/relist', apiValidator('param', idParam), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MarketSellerListingResponseSchema.parse({ item: await services.seller.relist(actor, c.req.valid('param').id) }))
  })
  .get('/seller/orders', apiValidator('query', MarketCursorQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = c.req.valid('query')
    return c.json(MarketSellerOrdersResponseSchema.parse(await services.seller.orders(actor, query.cursor, query.limit)))
  })

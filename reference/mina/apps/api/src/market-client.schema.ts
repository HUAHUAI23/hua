/** Typed routes of the creative market and credit top-ups, merged into the web client's `AppType`. */
import type { z } from 'zod'
import type * as M from '@mina/contracts/modules/market'
import type * as B from '@mina/contracts/modules/billing'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Id = { param: { id: string } }
type Cursor = { query?: { cursor?: string; limit?: string } }
type Body<S extends z.ZodType> = { json: z.input<S> }
type Item<T> = { item: T }

export type MarketClientSchema = {
  '/api/market/access': { $get: Json<{}, Item<M.MarketAccess>> }
  '/api/market/tags': { $get: Json<{ query?: { kind?: M.MarketKind } }, z.infer<typeof M.MarketTagsResponseSchema>> }
  '/api/market/listings': { $get: Json<{ query?: { kind?: M.MarketKind; sort?: M.MarketSort; tagIds?: string; price?: 'free' | 'paid'; cursor?: string; limit?: string } }, M.MarketListResponse> }
  '/api/market/featured': { $get: Json<{ query?: { kind?: M.MarketKind } }, z.infer<typeof M.MarketFeaturedResponseSchema>> }
  '/api/market/listings/:id': { $get: Json<Id, Item<M.MarketListingDetail>> }
  '/api/market/listings/:id/reviews': { $get: Json<Id & Cursor, z.infer<typeof M.MarketReviewListResponseSchema>> }
  '/api/market/listings/:id/review': { $put: Json<Id & Body<typeof M.UpsertMarketReviewSchema>, Item<M.MarketReview>> }
  '/api/market/listings/:id/content': { $get: Json<Id, Item<M.MarketContent>> }
  '/api/market/listings/:id/purchase': { $post: Json<Id & Body<typeof M.PurchaseMarketListingSchema>, Item<M.MarketPurchase>, 201> }
  '/api/market/listings/:id/trial': { $post: Json<Id, Item<M.MarketTrial>, 201> }
  '/api/market/reviews/:id/reply': { $post: Json<Id & Body<typeof M.ReplyMarketReviewSchema>, Item<M.MarketReview>> }
  '/api/market/reports': {
    $get: Json<Cursor, z.infer<typeof M.MarketReportListResponseSchema>>
    $post: Json<Body<typeof M.CreateMarketReportSchema>, Item<M.MarketReport>, 201>
  }
  '/api/market/purchases': { $get: Json<{ query?: { kind?: M.MarketKind; cursor?: string; limit?: string } }, z.infer<typeof M.MarketPurchaseListResponseSchema>> }
  '/api/market/purchases/:id/restore': { $post: Json<Id, Item<M.MarketPurchase>> }
  '/api/market/purchases/:id/fork': { $post: Json<Id & Body<typeof M.ForkMarketPurchaseSchema>, z.infer<typeof M.ForkMarketPurchaseResponseSchema>, 201> }
  '/api/market/sources': { $get: Json<{ query: { kind: M.MarketKind } }, z.infer<typeof M.MarketSourcesResponseSchema>> }
  '/api/market/seller/listings': {
    $get: Json<{ query?: { cursor?: string; limit?: string; archived?: 'true' | 'false' } }, z.infer<typeof M.MarketSellerListingsResponseSchema>>
    $post: Json<Body<typeof M.CreateMarketListingSchema>, Item<M.MarketSellerListingDetail>, 201>
  }
  '/api/market/seller/listings/:id': {
    $get: Json<Id, Item<M.MarketSellerListingDetail>>
    $delete: Json<Id, { deleted: boolean }>
  }
  '/api/market/seller/listings/:id/archive': { $post: Json<Id, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/unarchive': { $post: Json<Id, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/draft': {
    $put: Json<Id & Body<typeof M.SaveMarketDraftSchema>, Item<M.MarketSellerListingDetail>>
    $delete: Json<Id, { deleted: boolean }>
  }
  '/api/market/seller/listings/:id/submit': { $post: Json<Id & Body<typeof M.SubmitMarketListingSchema>, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/withdraw': { $post: Json<Id, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/price': { $put: Json<Id & Body<typeof M.UpdateMarketPriceSchema>, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/visibility': { $put: Json<Id & Body<typeof M.UpdateMarketVisibilitySchema>, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/delist': { $post: Json<Id, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/listings/:id/relist': { $post: Json<Id, Item<M.MarketSellerListingDetail>> }
  '/api/market/seller/orders': { $get: Json<Cursor, z.infer<typeof M.MarketSellerOrdersResponseSchema>> }

  '/api/admin/market/queue': { $get: Json<Cursor, z.infer<typeof M.AdminMarketReviewQueueResponseSchema>> }
  '/api/admin/market/versions/:id': { $get: Json<Id, Item<M.AdminMarketVersionDetail>> }
  '/api/admin/market/versions/:id/decision': { $post: Json<Id & Body<typeof M.AdminMarketReviewDecisionSchema>, { ok: boolean }> }
  '/api/admin/market/listings': { $get: Json<{ query?: Record<string, string> }, z.infer<typeof M.AdminMarketListingListResponseSchema>> }
  '/api/admin/market/listings/:id/action': { $post: Json<Id & Body<typeof M.AdminMarketListingActionSchema>, Item<M.AdminMarketListing>> }
  '/api/admin/market/orders': { $get: Json<{ query?: Record<string, string> }, z.infer<typeof M.AdminMarketOrderListResponseSchema>> }
  '/api/admin/market/orders/:id/refund': { $post: Json<Id & Body<typeof M.AdminMarketRefundSchema>, Item<M.AdminMarketOrder>> }
  '/api/admin/market/reports': { $get: Json<{ query?: Record<string, string> }, z.infer<typeof M.AdminMarketReportListResponseSchema>> }
  '/api/admin/market/reports/:id/resolve': { $post: Json<Id & Body<typeof M.ResolveMarketReportSchema>, Item<M.AdminMarketReport>> }
  '/api/admin/market/tags': {
    $get: Json<{}, z.infer<typeof M.AdminMarketTagsResponseSchema>>
    $post: Json<Body<typeof M.SaveMarketTagSchema>, Item<M.MarketTag>, 201>
  }
  '/api/admin/market/tags/:id': {
    $put: Json<Id & Body<typeof M.SaveMarketTagSchema>, Item<M.MarketTag>>
    $delete: Json<Id, { deleted: boolean }>
  }
  '/api/admin/market/policy': {
    $get: Json<{}, Item<M.MarketPolicyView>>
    $put: Json<Body<typeof M.SaveMarketPolicySchema>, Item<M.MarketPolicyView>>
  }
  '/api/admin/market/analytics': { $get: Json<{ query: { from: string; to: string } }, Item<M.MarketAnalytics>> }

  '/api/billing/credits/catalog': { $get: Json<{}, Item<B.CreditTopUpCatalog>> }
  '/api/billing/credits/orders': { $post: Json<Body<typeof B.CreateCreditTopUpSchema>, Item<B.CreditTopUpOrder>, 201> }
  '/api/billing/credits/orders/:orderId': { $get: Json<{ param: { orderId: string }; query?: { sync?: 'true' | 'false' } }, Item<B.CreditTopUpOrder>> }
  '/api/billing/credits/orders/:orderId/cancel': { $post: Json<{ param: { orderId: string } }, Item<B.CreditTopUpOrder>> }
  '/api/admin/billing/credit-top-up': {
    $get: Json<{}, Item<B.CreditTopUpConfigView>>
    $put: Json<Body<typeof B.SaveCreditTopUpConfigSchema>, Item<B.CreditTopUpConfigView>>
  }
}

import {
  AdminMarketListingListResponseSchema,
  AdminMarketListingResponseSchema,
  AdminMarketOrderListResponseSchema,
  AdminMarketOrderResponseSchema,
  AdminMarketReportListResponseSchema,
  AdminMarketReportResponseSchema,
  AdminMarketReviewQueueResponseSchema,
  AdminMarketTagResponseSchema,
  AdminMarketTagsResponseSchema,
  AdminMarketVersionDetailResponseSchema,
  ForkMarketPurchaseResponseSchema,
  MarketAccessSchema,
  MarketAnalyticsSchema,
  MarketContentResponseSchema,
  MarketFeaturedResponseSchema,
  MarketListingDetailResponseSchema,
  MarketListResponseSchema,
  MarketPolicyViewSchema,
  MarketPurchaseListResponseSchema,
  MarketPurchaseResponseSchema,
  MarketReportListResponseSchema,
  MarketReportResponseSchema,
  MarketReviewListResponseSchema,
  MarketReviewResponseSchema,
  MarketSellerListingResponseSchema,
  MarketSellerListingsResponseSchema,
  MarketSellerOrdersResponseSchema,
  MarketSourcesResponseSchema,
  MarketTagsResponseSchema,
  MarketTrialResponseSchema,
  type AdminMarketListingAction,
  type AdminMarketReviewDecision,
  type CreateMarketListing,
  type CreateMarketReport,
  type MarketDraft,
  type MarketKind,
  type MarketPolicy,
  type MarketSort,
  type MarketVisibility,
  type ResolveMarketReport,
  type SaveMarketTag,
  type UpsertMarketReview,
} from '@mina/contracts/modules/market'
import { z } from 'zod'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const market = apiClient.api.market
const admin = apiClient.api.admin.market
const Item = <T extends z.ZodType>(schema: T) => z.object({ item: schema })
const compact = <T extends Record<string, string | number | boolean | undefined>>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== '').map(([key, entry]) => [key, String(entry)])) as Record<string, string>

export interface MarketListFilter {
  kind: MarketKind
  sort: MarketSort
  tagIds?: string[]
  price?: 'free' | 'paid'
}

// Browsing and buying

export const getMarketAccess = async () => (await readJson(await market.access.$get(), Item(MarketAccessSchema))).item
export const listMarketTags = async (kind?: MarketKind) => (await readJson(await market.tags.$get({ query: kind ? { kind } : {} }), MarketTagsResponseSchema)).items
export const listMarketListings = async (filter: MarketListFilter, cursor?: string) =>
  readJson(await market.listings.$get({ query: compact({ kind: filter.kind, sort: filter.sort, tagIds: filter.tagIds?.join(','), price: filter.price, cursor, limit: 24 }) }), MarketListResponseSchema)
export const listFeaturedListings = async (kind: MarketKind) => (await readJson(await market.featured.$get({ query: { kind } }), MarketFeaturedResponseSchema)).items
export const getMarketListing = async (id: string) => (await readJson(await market.listings[':id'].$get({ param: { id } }), MarketListingDetailResponseSchema)).item
export const listMarketReviews = async (id: string, cursor?: string) =>
  readJson(await market.listings[':id'].reviews.$get({ param: { id }, query: compact({ cursor, limit: 20 }) }), MarketReviewListResponseSchema)
export const upsertMarketReview = async (id: string, input: UpsertMarketReview) =>
  (await readJson(await market.listings[':id'].review.$put({ param: { id }, json: input }), MarketReviewResponseSchema)).item
export const replyMarketReview = async (reviewId: string, body: string) =>
  (await readJson(await market.reviews[':id'].reply.$post({ param: { id: reviewId }, json: { body } }), MarketReviewResponseSchema)).item
export const getMarketContent = async (id: string) => (await readJson(await market.listings[':id'].content.$get({ param: { id } }), MarketContentResponseSchema)).item
export const purchaseMarketListing = async (id: string, expectedPrice: number) =>
  (await readJson(await market.listings[':id'].purchase.$post({ param: { id }, json: { expectedPrice } }), MarketPurchaseResponseSchema)).item
export const startMarketTrial = async (id: string) => (await readJson(await market.listings[':id'].trial.$post({ param: { id } }), MarketTrialResponseSchema)).item
export const reportMarket = async (input: CreateMarketReport) => (await readJson(await market.reports.$post({ json: input }), MarketReportResponseSchema)).item
export const listMyMarketReports = async (cursor?: string) => readJson(await market.reports.$get({ query: compact({ cursor, limit: 20 }) }), MarketReportListResponseSchema)
export const listMarketPurchases = async (kind?: MarketKind, cursor?: string) =>
  readJson(await market.purchases.$get({ query: compact({ kind, cursor, limit: 20 }) }), MarketPurchaseListResponseSchema)
export const restoreMarketShell = async (purchaseId: string) => (await readJson(await market.purchases[':id'].restore.$post({ param: { id: purchaseId } }), MarketPurchaseResponseSchema)).item
export const forkMarketPurchase = async (purchaseId: string, name: string) =>
  readJson(await market.purchases[':id'].fork.$post({ param: { id: purchaseId }, json: { name } }), ForkMarketPurchaseResponseSchema)

// Selling

export const listMarketSources = async (kind: MarketKind) => (await readJson(await market.sources.$get({ query: { kind } }), MarketSourcesResponseSchema)).items
export const listSellerListings = async (cursor?: string, archived = false) => readJson(await market.seller.listings.$get({ query: { ...compact({ cursor, limit: 20 }), archived: archived ? 'true' : 'false' } }), MarketSellerListingsResponseSchema)
export const deleteSellerListing = async (id: string) => readJson(await market.seller.listings[':id'].$delete({ param: { id } }), z.object({ deleted: z.boolean() }))
export const archiveSellerListing = async (id: string) => (await readJson(await market.seller.listings[':id'].archive.$post({ param: { id } }), MarketSellerListingResponseSchema)).item
export const unarchiveSellerListing = async (id: string) => (await readJson(await market.seller.listings[':id'].unarchive.$post({ param: { id } }), MarketSellerListingResponseSchema)).item
export const createSellerListing = async (input: CreateMarketListing) => (await readJson(await market.seller.listings.$post({ json: input }), MarketSellerListingResponseSchema)).item
export const getSellerListing = async (id: string) => (await readJson(await market.seller.listings[':id'].$get({ param: { id } }), MarketSellerListingResponseSchema)).item
export const saveSellerDraft = async (id: string, draft: MarketDraft) =>
  (await readJson(await market.seller.listings[':id'].draft.$put({ param: { id }, json: { draft } }), MarketSellerListingResponseSchema)).item
export const discardSellerDraft = async (id: string) => readJson(await market.seller.listings[':id'].draft.$delete({ param: { id } }), z.object({ deleted: z.boolean() }))
export const submitSellerListing = async (id: string) =>
  (await readJson(await market.seller.listings[':id'].submit.$post({ param: { id }, json: { originalDeclared: true } }), MarketSellerListingResponseSchema)).item
export const withdrawSellerVersion = async (id: string) => (await readJson(await market.seller.listings[':id'].withdraw.$post({ param: { id } }), MarketSellerListingResponseSchema)).item
export const updateSellerPrice = async (id: string, price: number) =>
  (await readJson(await market.seller.listings[':id'].price.$put({ param: { id }, json: { price } }), MarketSellerListingResponseSchema)).item
export const updateSellerVisibility = async (id: string, visibility: MarketVisibility) =>
  (await readJson(await market.seller.listings[':id'].visibility.$put({ param: { id }, json: { visibility } }), MarketSellerListingResponseSchema)).item
export const delistSellerListing = async (id: string) => (await readJson(await market.seller.listings[':id'].delist.$post({ param: { id } }), MarketSellerListingResponseSchema)).item
export const relistSellerListing = async (id: string) => (await readJson(await market.seller.listings[':id'].relist.$post({ param: { id } }), MarketSellerListingResponseSchema)).item
export const listSellerOrders = async (cursor?: string) => readJson(await market.seller.orders.$get({ query: compact({ cursor, limit: 20 }) }), MarketSellerOrdersResponseSchema)

// Administration

export const listReviewQueue = async (cursor?: string) => readJson(await admin.queue.$get({ query: compact({ cursor, limit: 30 }) }), AdminMarketReviewQueueResponseSchema)
export const getAdminVersion = async (id: string) => (await readJson(await admin.versions[':id'].$get({ param: { id } }), AdminMarketVersionDetailResponseSchema)).item
export const decideAdminVersion = async (id: string, decision: AdminMarketReviewDecision) =>
  readJson(await admin.versions[':id'].decision.$post({ param: { id }, json: decision }), z.object({ ok: z.boolean() }))
export const listAdminListings = async (query: Record<string, string | undefined>, cursor?: string) =>
  readJson(await admin.listings.$get({ query: compact({ ...query, cursor, limit: 30 }) }), AdminMarketListingListResponseSchema)
export const actOnAdminListing = async (id: string, action: AdminMarketListingAction) =>
  (await readJson(await admin.listings[':id'].action.$post({ param: { id }, json: action }), AdminMarketListingResponseSchema)).item
export const listAdminOrders = async (query: Record<string, string | undefined>, cursor?: string) =>
  readJson(await admin.orders.$get({ query: compact({ ...query, cursor, limit: 30 }) }), AdminMarketOrderListResponseSchema)
export const refundAdminOrder = async (id: string, input: { reason: string; revoke: boolean }) =>
  (await readJson(await admin.orders[':id'].refund.$post({ param: { id }, json: input }), AdminMarketOrderResponseSchema)).item
export const listAdminReports = async (query: Record<string, string | undefined>, cursor?: string) =>
  readJson(await admin.reports.$get({ query: compact({ ...query, cursor, limit: 30 }) }), AdminMarketReportListResponseSchema)
export const resolveAdminReport = async (id: string, input: ResolveMarketReport) =>
  (await readJson(await admin.reports[':id'].resolve.$post({ param: { id }, json: input }), AdminMarketReportResponseSchema)).item
export const listAdminTags = async () => (await readJson(await admin.tags.$get(), AdminMarketTagsResponseSchema)).items
export const createAdminTag = async (input: SaveMarketTag) => (await readJson(await admin.tags.$post({ json: input }), AdminMarketTagResponseSchema)).item
export const updateAdminTag = async (id: string, input: SaveMarketTag) => (await readJson(await admin.tags[':id'].$put({ param: { id }, json: input }), AdminMarketTagResponseSchema)).item
export const deleteAdminTag = async (id: string) => readJson(await admin.tags[':id'].$delete({ param: { id } }), z.object({ deleted: z.boolean() }))
export const getMarketPolicy = async () => (await readJson(await admin.policy.$get(), Item(MarketPolicyViewSchema))).item
export const saveMarketPolicy = async (config: MarketPolicy, expectedRevision: number) =>
  (await readJson(await admin.policy.$put({ json: { config, expectedRevision } }), Item(MarketPolicyViewSchema))).item
export const getMarketAnalytics = async (from: string, to: string) => (await readJson(await admin.analytics.$get({ query: { from, to } }), Item(MarketAnalyticsSchema))).item

/** Reviews by licence holders, the seller's replies, and reports from anyone signed in. */
import {
  CreateMarketReportSchema,
  ReplyMarketReviewSchema,
  UpsertMarketReviewSchema,
  type CreateMarketReport,
  type MarketReport,
  type MarketReview,
  type UpsertMarketReview,
} from '@mina/contracts/modules/market'

import type { AuthActor } from '../accounts/auth-context'
import type { MarketCatalogService } from './market-catalog.service'
import { marketErrors } from './market-errors'
import { decodeCursor, encodeCursor, marketId } from './market-policy'
import type { MarketRepository, ReportRow } from './market.repository'
import { reviewView } from './market-views'

const REPORTS_PER_DAY = 20

export class MarketCommunityService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly catalog: MarketCatalogService,
  ) {}

  /** One review per licence; editing it moves the listing's rating by the difference only. */
  async upsertReview(actor: AuthActor, listingId: string, raw: UpsertMarketReview): Promise<MarketReview> {
    this.catalog.assertOpen(actor)
    const input = UpsertMarketReviewSchema.parse(raw)
    const listing = await this.repository.listing(listingId)
    if (!listing) throw marketErrors.listingNotFound()
    if (listing.sellerAccountId === actor.accountId) throw marketErrors.reviewNotAllowed()
    const purchase = await this.repository.purchaseOf(actor.accountId, listing.id)
    if (purchase?.status !== 'active') throw marketErrors.reviewNotAllowed()
    const review = await this.repository.transaction(async repository => {
      const existing = await repository.reviewOfPurchase(purchase.id, { forUpdate: true })
      if (existing) {
        const updated = await repository.updateReview(existing.id, { rating: input.rating, body: input.body, editedAt: new Date() })
        if (existing.counted && existing.status === 'visible') await repository.adjustRating(listing.id, input.rating - existing.rating, 0)
        return updated!
      }
      const created = await repository.insertReview({
        id: marketId('mrev'), listingId: listing.id, purchaseId: purchase.id, authorAccountId: actor.accountId, authorUserId: actor.userId,
        rating: input.rating, body: input.body,
      })
      await repository.adjustRating(listing.id, input.rating, 1)
      return created
    })
    const names = await this.repository.accountNames([actor.accountId])
    return reviewView(review, names.get(actor.accountId) ?? '', actor.accountId)
  }

  async replyReview(actor: AuthActor, reviewId: string, body: string): Promise<MarketReview> {
    const input = ReplyMarketReviewSchema.parse({ body })
    const review = await this.repository.review(reviewId)
    const listing = review ? await this.repository.listing(review.listingId) : undefined
    if (!review || !listing || listing.sellerAccountId !== actor.accountId) throw marketErrors.notFound('review')
    const updated = await this.repository.updateReview(review.id, { sellerReply: input.body, sellerRepliedAt: new Date() })
    const names = await this.repository.accountNames([review.authorAccountId])
    return reviewView(updated!, names.get(review.authorAccountId) ?? '', actor.accountId)
  }

  async report(actor: AuthActor, raw: CreateMarketReport): Promise<MarketReport> {
    this.catalog.assertOpen(actor)
    const input = CreateMarketReportSchema.parse(raw)
    let listingId: string
    if (input.targetType === 'listing') {
      const listing = await this.repository.listing(input.targetId)
      if (!listing || listing.status === 'draft') throw marketErrors.listingNotFound()
      listingId = listing.id
    } else {
      const review = await this.repository.review(input.targetId)
      if (!review) throw marketErrors.notFound('review')
      listingId = review.listingId
    }
    if (await this.repository.reportsToday(actor.accountId) >= REPORTS_PER_DAY) throw marketErrors.reportLimited()
    const report = await this.repository.insertReport({
      id: marketId('mrep'),
      targetType: input.targetType,
      targetId: input.targetId,
      listingId,
      reporterAccountId: actor.accountId,
      reporterUserId: actor.userId,
      reason: input.reason,
      details: input.details,
      evidenceListingId: input.evidenceListingId ?? null,
    })
    if (!report) throw marketErrors.reportDuplicate()
    const listing = await this.repository.listing(listingId)
    return reportView(report, listing?.title ?? '')
  }

  async myReports(actor: AuthActor, cursorRaw: string | undefined, limit: number): Promise<{ items: MarketReport[]; nextCursor?: string }> {
    const rows = await this.repository.reporterReports(actor.accountId, decodeCursor(cursorRaw), limit)
    const page = rows.slice(0, limit)
    const last = page.at(-1)?.report
    return {
      items: page.map(row => reportView(row.report, row.title)),
      ...(rows.length > limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}),
    }
  }
}

export const reportView = (row: ReportRow, title: string): MarketReport => ({
  id: row.id,
  targetType: row.targetType,
  targetId: row.targetId,
  listing: { id: row.listingId, title },
  reason: row.reason,
  details: row.details,
  status: row.status,
  ...(row.action ? { action: row.action } : {}),
  ...(row.resolution ? { resolution: row.resolution } : {}),
  createdAt: row.createdAt.toISOString(),
  ...(row.handledAt ? { handledAt: row.handledAt.toISOString() } : {}),
})

/** Market administration: review, moderation, refunds, reports, tags, policy and analytics. */
import {
  AdminMarketListingActionSchema,
  AdminMarketReviewDecisionSchema,
  MarketAnalyticsQuerySchema,
  ResolveMarketReportSchema,
  SaveMarketPolicySchema,
  SaveMarketTagSchema,
  type AdminMarketListing,
  type AdminMarketListingAction,
  type AdminMarketListingQuery,
  type AdminMarketOrder,
  type AdminMarketOrderQuery,
  type AdminMarketReport,
  type AdminMarketReportQuery,
  type AdminMarketReviewDecision,
  type AdminMarketReviewQueueItem,
  type AdminMarketVersionDetail,
  type MarketAnalytics,
  type MarketAnalyticsQuery,
  type MarketPolicyView,
  type MarketTag,
  type ResolveMarketReport,
  type SaveMarketPolicy,
  type SaveMarketTag,
} from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'
import { sql } from 'drizzle-orm'

import { marketListings } from '../../db/schema'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import type { MarketAnalyticsRepository } from './market-analytics.repository'
import type { MarketCatalogService } from './market-catalog.service'
import { reportView } from './market-community.service'
import { releaseCovers } from './market-covers'
import { marketErrors } from './market-errors'
import { decodeCursor, encodeCursor, marketId, ratingAverage } from './market-policy'
import type { MarketPurchasesService } from './market-purchases.service'
import type { ListingCardRow, ListingRow, MarketRepository, PurchaseRow } from './market.repository'
import type { MarketSettings } from './market-settings'
import type { MarketCoverMedia } from './ports'
import { listingCover, publicTag, reviewView, tagView, versionCover, versionSummary } from './market-views'

const slugOf = (value: string) => `${value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'tag'}-${crypto.randomUUID().slice(0, 6)}`

export class MarketAdminService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly settings: MarketSettings,
    private readonly catalog: MarketCatalogService,
    private readonly purchases: MarketPurchasesService,
    private readonly analytics: MarketAnalyticsRepository,
    private readonly media: MarketCoverMedia,
  ) {}

  // Review

  async queue(actor: AuthActor, cursorRaw: string | undefined, limit: number): Promise<{ items: AdminMarketReviewQueueItem[]; nextCursor?: string }> {
    assertOperator(actor)
    const rows = await this.repository.reviewQueue(decodeCursor(cursorRaw), limit)
    const page = rows.slice(0, limit)
    const names = await this.repository.accountNames(page.map(row => row.listing.sellerAccountId))
    const meta = await this.repository.contentMeta(page.map(row => row.version.contentId))
    const last = page.at(-1)?.version
    return {
      items: page.map(({ version, listing }) => ({
        versionId: version.id,
        listingId: listing.id,
        kind: listing.kind,
        locale: meta.get(version.contentId)?.locale ?? 'zh-Hans',
        title: version.title,
        cover: versionCover(version),
        seller: { accountId: listing.sellerAccountId, name: names.get(listing.sellerAccountId) ?? '' },
        versionNo: version.versionNo,
        submittedAt: version.submittedAt.toISOString(),
        ...(version.originListingId ? { originListingId: version.originListingId } : {}),
      })),
      ...(rows.length > limit && last ? { nextCursor: encodeCursor({ value: last.submittedAt.toISOString(), id: last.id }) } : {}),
    }
  }

  async versionDetail(actor: AuthActor, versionId: string, locale: MinaLocale): Promise<AdminMarketVersionDetail> {
    assertOperator(actor)
    const version = await this.repository.version(versionId)
    const listing = version ? await this.repository.listing(version.listingId) : undefined
    if (!version || !listing) throw marketErrors.notFound('version')
    const [tags, names, content, previous, sellerListings, meta] = await Promise.all([
      this.repository.listTags(true),
      this.repository.accountNames([listing.sellerAccountId]),
      this.catalog.contentById(version.contentId),
      listing.currentVersionId && listing.currentVersionId !== version.id ? this.repository.version(listing.currentVersionId) : Promise.resolve(undefined),
      this.repository.sellerListingsBrief(listing.sellerAccountId, listing.id),
      this.repository.contentMeta([version.contentId]),
    ])
    const origin = version.originListingId ? await this.repository.listing(version.originListingId) : undefined
    return {
      version: {
        ...versionSummary(version),
        title: version.title,
        summary: version.summary,
        description: version.description,
        tags: version.tagIds.flatMap(id => { const tag = tags.find(item => item.id === id); return tag ? [publicTag(tag, locale)] : [] }),
        cover: versionCover(version),
        trialScope: version.trialScope,
        examples: version.examples,
      },
      listing: {
        id: listing.id, kind: listing.kind, locale: meta.get(version.contentId)?.locale ?? listing.locale ?? 'zh-Hans', status: listing.status,
        visibility: listing.visibility, price: listing.priceCredits,
        seller: { accountId: listing.sellerAccountId, name: names.get(listing.sellerAccountId) ?? '' },
        firstPublishedAt: listing.firstPublishedAt?.toISOString() ?? null,
      },
      content,
      ...(previous ? { previousContent: await this.catalog.contentById(previous.contentId) } : {}),
      coverage: meta.get(version.contentId)?.coverage ?? {},
      ...(origin ? { origin: { listingId: origin.id, title: origin.title, firstPublishedAt: origin.firstPublishedAt?.toISOString() ?? null } } : {}),
      sellerListings,
    }
  }

  async decide(actor: AuthActor, versionId: string, raw: AdminMarketReviewDecision): Promise<void> {
    assertOperator(actor)
    const decision = AdminMarketReviewDecisionSchema.parse(raw)
    const replaced = await this.repository.transaction(async repository => {
      const version = await repository.version(versionId, { forUpdate: true })
      if (!version || version.status !== 'pending') throw marketErrors.stateConflict()
      const listing = await repository.listing(version.listingId, { forUpdate: true })
      if (!listing) throw marketErrors.stateConflict()
      const now = new Date()
      if (decision.decision === 'reject') {
        await repository.updateVersion(version.id, { status: 'rejected', reviewedByUserId: actor.userId, reviewedAt: now, rejectReason: decision.reason })
        await repository.updateListing(listing.id, { pendingVersionId: null, ...(listing.currentVersionId ? {} : { status: 'draft' as const }) })
      } else {
        // A tag may have been deleted after this version was submitted.
        const existingTagIds = new Set((await repository.listTags(true)).map(tag => tag.id))
        await repository.updateVersion(version.id, { status: 'approved', reviewedByUserId: actor.userId, reviewedAt: now })
        if (listing.currentVersionId) await repository.updateVersion(listing.currentVersionId, { status: 'superseded' })
        const [meta] = [...(await repository.contentMeta([version.contentId])).values()]
        await repository.updateListing(listing.id, {
          currentVersionId: version.id,
          pendingVersionId: null,
          // The first approval publishes; later ones keep whatever state the listing is in.
          ...(listing.status === 'pending' || listing.status === 'draft' ? { status: 'published' as const } : {}),
          firstPublishedAt: listing.firstPublishedAt ?? now,
          lastVersionAt: now,
          ...(meta ? { locale: meta.locale } : {}),
          title: version.title,
          summary: version.summary,
          coverCardMediaId: version.coverCardMediaId,
          coverHeroMediaId: version.coverHeroMediaId,
          tagIds: version.tagIds.filter(id => existingTagIds.has(id)),
        })
      }
      await repository.moderationEvent({
        actorUserId: actor.userId, action: `version.${decision.decision}`, targetType: 'version', targetId: version.id, listingId: listing.id,
        reason: decision.decision === 'reject' ? decision.reason : null, before: { status: 'pending' }, after: { status: decision.decision === 'reject' ? 'rejected' : 'approved' },
      })
      // Approval replaces the live cover; the one it replaces goes unless something still shows it.
      return decision.decision === 'approve'
        ? { owner: listing.sellerAccountId, covers: [listing.coverCardMediaId, listing.coverHeroMediaId].filter((id): id is string => Boolean(id)) }
        : undefined
    })
    if (replaced) await releaseCovers(this.repository, this.media, replaced.owner, replaced.covers)
  }

  // Listings

  async listings(actor: AuthActor, raw: AdminMarketListingQuery): Promise<{ items: AdminMarketListing[]; nextCursor?: string }> {
    assertOperator(actor)
    const query = raw
    const rows = await this.repository.adminListings({ ...query, cursor: decodeCursor(query.cursor) })
    const page = rows.slice(0, query.limit)
    const items = await this.#listingViews(page)
    const last = page.at(-1)
    return { items, ...(rows.length > query.limit && last ? { nextCursor: encodeCursor({ value: last.updatedAt.toISOString(), id: last.id }) } : {}) }
  }

  async listingAction(actor: AuthActor, listingId: string, raw: AdminMarketListingAction): Promise<AdminMarketListing> {
    assertOperator(actor)
    const action = AdminMarketListingActionSchema.parse(raw)
    const listing = await this.repository.listing(listingId)
    if (!listing) throw marketErrors.listingNotFound()
    const now = new Date()
    if (action.action === 'feature') {
      await this.repository.updateListing(listing.id, { featuredRank: action.featuredRank, featuredNote: action.featuredNote || null })
    } else if (action.action === 'unfeature') {
      await this.repository.updateListing(listing.id, { featuredRank: null, featuredNote: null })
    } else if (action.action === 'suspend') {
      await this.#suspend(listing)
    } else if (action.action === 'restore') {
      const updated = await this.repository.updateListing(listing.id, { status: 'published', suspendedAt: null },
        sql`${marketListings.status} = 'suspended' and ${marketListings.currentVersionId} is not null`)
      if (!updated) throw marketErrors.stateConflict()
    } else {
      await this.#remove(listing, action, actor)
    }
    await this.repository.moderationEvent({
      actorUserId: actor.userId, action: `listing.${action.action}`, targetType: 'listing', targetId: listing.id, listingId: listing.id,
      reason: 'reason' in action ? action.reason : null, before: { status: listing.status, featuredRank: listing.featuredRank }, after: { at: now.toISOString() },
    })
    const fresh = await this.repository.listingCard(listing.id)
    return (await this.#listingViews([fresh!]))[0]!
  }

  async #suspend(listing: ListingRow): Promise<void> {
    const updated = await this.repository.updateListing(listing.id, { status: 'suspended', suspendedAt: new Date() },
      sql`${marketListings.status} in ('published', 'delisted')`)
    if (!updated && listing.status !== 'suspended') throw marketErrors.stateConflict()
  }

  async #remove(listing: ListingRow, options: { reason: string; revokeLicenses: boolean; refund: boolean }, actor: AuthActor): Promise<void> {
    await this.repository.updateListing(listing.id, { status: 'removed', removedAt: new Date(), featuredRank: null, pendingVersionId: null })
    if (listing.pendingVersionId) await this.repository.updateVersion(listing.pendingVersionId, { status: 'rejected', rejectReason: options.reason, reviewedAt: new Date(), reviewedByUserId: actor.userId }, 'pending')
    if (options.revokeLicenses || options.refund) await this.purchases.revokeListing(listing.id, { refund: options.refund, reason: options.reason })
  }

  // Orders

  async orders(actor: AuthActor, raw: AdminMarketOrderQuery): Promise<{ items: AdminMarketOrder[]; nextCursor?: string }> {
    assertOperator(actor)
    const query = raw
    const rows = await this.repository.adminOrders({ ...query, cursor: decodeCursor(query.cursor) })
    const page = rows.slice(0, query.limit)
    const names = await this.repository.accountNames(page.flatMap(row => [row.purchase.buyerAccountId, row.purchase.sellerAccountId]))
    const last = page.at(-1)?.purchase
    return {
      items: page.map(row => orderView(row.purchase, row.title, names)),
      ...(rows.length > query.limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}),
    }
  }

  async refund(actor: AuthActor, purchaseId: string, input: { reason: string; revoke: boolean }): Promise<AdminMarketOrder> {
    assertOperator(actor)
    const purchase = await this.purchases.refund(purchaseId, input)
    await this.repository.moderationEvent({ actorUserId: actor.userId, action: 'purchase.refund', targetType: 'purchase', targetId: purchase.id,
      listingId: purchase.listingId, reason: input.reason, after: { refundAmount: Number(purchase.refundAmount), revoked: input.revoke } })
    const listing = await this.repository.listing(purchase.listingId)
    const names = await this.repository.accountNames([purchase.buyerAccountId, purchase.sellerAccountId])
    return orderView(purchase, listing?.title ?? '', names)
  }

  // Reports

  async reports(actor: AuthActor, raw: AdminMarketReportQuery, locale: MinaLocale): Promise<{ items: AdminMarketReport[]; nextCursor?: string }> {
    assertOperator(actor)
    const query = raw
    const rows = await this.repository.adminReports({ ...query, cursor: decodeCursor(query.cursor) })
    const page = rows.slice(0, query.limit)
    const items = await Promise.all(page.map(row => this.#reportDetail(row.report.id, locale)))
    const last = page.at(-1)?.report
    return { items, ...(rows.length > query.limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}) }
  }

  async resolveReport(actor: AuthActor, reportId: string, raw: ResolveMarketReport, locale: MinaLocale): Promise<AdminMarketReport> {
    assertOperator(actor)
    const input = ResolveMarketReportSchema.parse(raw)
    const report = await this.repository.report(reportId)
    if (!report || report.status !== 'open') throw marketErrors.stateConflict()
    const listing = await this.repository.listing(report.listingId)
    if (!listing) throw marketErrors.listingNotFound()
    if (input.action === 'suspend') await this.#suspend(listing)
    if (input.action === 'remove') await this.#remove(listing, { reason: input.resolution, revokeLicenses: input.revokeLicenses, refund: input.refund }, actor)
    if (input.action === 'hide_review') {
      if (report.targetType !== 'review') throw marketErrors.stateConflict()
      await this.repository.transaction(async repository => {
        const review = await repository.review(report.targetId)
        if (!review || review.status === 'hidden') return
        await repository.updateReview(review.id, { status: 'hidden', hiddenReason: input.resolution, counted: false })
        if (review.counted) await repository.adjustRating(review.listingId, -review.rating, -1)
      })
    }
    const status = input.action === 'dismiss' ? 'dismissed' as const : 'actioned' as const
    const action = input.action === 'dismiss' ? null : input.action
    await this.repository.updateReport(report.id, { status, action, resolution: input.resolution, handledByUserId: actor.userId, handledAt: new Date() })
    // One decision settles every open report on the same target.
    if (status === 'actioned') await this.repository.closeOpenReportsOn(report.targetType, report.targetId, { status, action, resolution: input.resolution, handledByUserId: actor.userId })
    await this.repository.moderationEvent({ actorUserId: actor.userId, action: `report.${input.action}`, targetType: 'report', targetId: report.id, listingId: listing.id, reason: input.resolution })
    return this.#reportDetail(report.id, locale)
  }

  async #reportDetail(reportId: string, locale: MinaLocale): Promise<AdminMarketReport> {
    void locale
    const report = (await this.repository.report(reportId))!
    const listing = await this.repository.listing(report.listingId)
    const review = report.targetType === 'review' ? await this.repository.review(report.targetId) : undefined
    const sides = [listing, report.evidenceListingId ? await this.repository.listing(report.evidenceListingId) : undefined].filter((item): item is ListingRow => Boolean(item))
    const names = await this.repository.accountNames([report.reporterAccountId, ...sides.map(side => side.sellerAccountId), ...(review ? [review.authorAccountId] : [])])
    const timeline = await Promise.all(sides.map(async side => ({
      listingId: side.id,
      title: side.title,
      seller: { accountId: side.sellerAccountId, name: names.get(side.sellerAccountId) ?? '' },
      firstPublishedAt: side.firstPublishedAt?.toISOString() ?? null,
      versions: (await this.repository.versions(side.id)).map(version => ({
        versionNo: version.versionNo, status: version.status, submittedAt: version.submittedAt.toISOString(),
        ...(version.reviewedAt ? { reviewedAt: version.reviewedAt.toISOString() } : {}),
      })),
    })))
    return {
      ...reportView(report, listing?.title ?? ''),
      reporter: { accountId: report.reporterAccountId, name: names.get(report.reporterAccountId) ?? '' },
      ...(review ? { review: reviewView(review, names.get(review.authorAccountId) ?? '', undefined) } : {}),
      timeline,
    }
  }

  // Tags

  async tags(actor: AuthActor): Promise<MarketTag[]> {
    assertOperator(actor)
    return (await this.repository.listTags(true)).map(tagView)
  }

  async createTag(actor: AuthActor, raw: SaveMarketTag): Promise<MarketTag> {
    assertOperator(actor)
    const input = SaveMarketTagSchema.parse(raw)
    return tagView(await this.repository.insertTag({ id: marketId('mtag'), slug: slugOf(input.nameEn), ...input }))
  }

  async updateTag(actor: AuthActor, tagId: string, raw: SaveMarketTag): Promise<MarketTag> {
    assertOperator(actor)
    const input = SaveMarketTagSchema.parse(raw)
    const tag = await this.repository.updateTag(tagId, input)
    if (!tag) throw marketErrors.notFound('tag')
    return tagView(tag)
  }

  async deleteTag(actor: AuthActor, tagId: string): Promise<void> {
    assertOperator(actor)
    await this.repository.transaction(async repository => {
      const tag = await repository.deleteTag(tagId)
      if (!tag) throw marketErrors.notFound('tag')
      await repository.removeTagFromListings(tagId)
      await repository.moderationEvent({
        actorUserId: actor.userId, action: 'tag.delete', targetType: 'tag', targetId: tag.id,
        before: { nameZhHans: tag.nameZhHans, nameEn: tag.nameEn, scope: tag.scope }, after: null,
      })
    })
  }

  // Policy and analytics

  async policy(actor: AuthActor): Promise<MarketPolicyView> {
    assertOperator(actor)
    return this.settings.view()
  }

  async savePolicy(actor: AuthActor, raw: SaveMarketPolicy): Promise<MarketPolicyView> {
    assertOperator(actor)
    const input = SaveMarketPolicySchema.parse(raw)
    return this.settings.save(actor.userId, input.config, input.expectedRevision, 'market_policy.update')
  }

  async analyticsView(actor: AuthActor, raw: MarketAnalyticsQuery): Promise<MarketAnalytics> {
    assertOperator(actor)
    const query = MarketAnalyticsQuerySchema.parse(raw)
    const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000
    if (days > 90) throw marketErrors.rangeTooLong()
    const [rows, pendingReviews, openReports] = await Promise.all([
      this.analytics.read(query.from, query.to),
      this.repository.countPendingVersions(),
      this.repository.countOpenReports(),
    ])
    return {
      summary: { ...rows.summary, buyers: rows.buyers, conversion: rows.summary.trialAccounts ? Math.round((rows.converted / rows.summary.trialAccounts) * 1000) / 1000 : null },
      trend: rows.trend,
      topListings: rows.topListings,
      topSellers: rows.topSellers,
      backlog: { pendingReviews, openReports, pendingSettlement: rows.pendingSettlement },
    }
  }

  async #listingViews(rows: readonly ListingCardRow[]): Promise<AdminMarketListing[]> {
    const [names, latest] = await Promise.all([
      this.repository.accountNames(rows.map(row => row.sellerAccountId)),
      this.repository.latestVersions(rows.filter(row => !row.coverCardMediaId || !row.coverHeroMediaId).map(row => row.id)),
    ])
    return rows.map(row => ({
      id: row.id,
      kind: row.kind,
      locale: row.locale,
      title: row.title,
      seller: { accountId: row.sellerAccountId, name: names.get(row.sellerAccountId) ?? '' },
      status: row.status,
      visibility: row.visibility,
      price: row.priceCredits,
      featuredRank: row.featuredRank,
      ...(row.featuredNote ? { featuredNote: row.featuredNote } : {}),
      salesCount: row.salesCount,
      ratingAvg: ratingAverage(row.ratingSum, row.ratingCount),
      ratingCount: row.ratingCount,
      cover: listingCover(row) ?? (latest.has(row.id) ? versionCover(latest.get(row.id)!) : null),
      firstPublishedAt: row.firstPublishedAt?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
    }))
  }
}

const orderView = (purchase: PurchaseRow, title: string, names: Map<string, string>): AdminMarketOrder => ({
  id: purchase.id,
  orderNo: purchase.orderNo,
  listing: { id: purchase.listingId, title },
  buyer: { accountId: purchase.buyerAccountId, name: names.get(purchase.buyerAccountId) ?? '' },
  seller: { accountId: purchase.sellerAccountId, name: names.get(purchase.sellerAccountId) ?? '' },
  price: Number(purchase.price),
  commissionAmount: Number(purchase.commissionAmount),
  sellerAmount: Number(purchase.sellerAmount),
  status: purchase.status,
  settlementStatus: purchase.settlementStatus,
  ...(purchase.settleAt ? { settleAt: purchase.settleAt.toISOString() } : {}),
  refundAmount: Number(purchase.refundAmount),
  clawbackAmount: Number(purchase.clawbackAmount),
  platformAbsorbed: Number(purchase.platformAbsorbed),
  riskFlags: purchase.riskFlags,
  createdAt: purchase.createdAt.toISOString(),
})

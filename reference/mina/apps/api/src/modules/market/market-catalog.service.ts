/** Browsing the market: lists, the detail page, reviews, readable prompts and covers. */
import {
  type MarketAccess,
  type MarketContent,
  type MarketKind,
  type MarketListingDetail,
  type MarketListQuery,
  type MarketListResponse,
  type MarketListingCard,
  type MarketPublicTag,
  type MarketReview,
} from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'

import type { AuthActor } from '../accounts/auth-context'
import { canOperate } from '../accounts/authorization'
import { marketErrors } from './market-errors'
import type { MarketContentCache } from './market-content-cache'
import { decodeCursor, encodeCursor, runnableTrialScope } from './market-policy'
import type { MarketRepository } from './market.repository'
import type { MarketSettings } from './market-settings'
import { cardViews, publicTag, reviewView, versionCover, versionSummary } from './market-views'
import type { MarketCoverMedia, MarketMembershipReader, MarketPackSource } from './ports'

/** Operators run the market's review and moderation, so they read what administrators read. */
const isAdmin = (actor: AuthActor | undefined) => canOperate(actor)

export class MarketCatalogService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly settings: MarketSettings,
    private readonly sources: ReadonlyMap<MarketKind, MarketPackSource>,
    private readonly membership: MarketMembershipReader,
    private readonly media: MarketCoverMedia,
    private readonly contents: MarketContentCache,
  ) {}

  enabled(): boolean { return this.settings.current().enabled }

  assertOpen(actor?: AuthActor): void {
    if (!this.enabled() && !isAdmin(actor)) throw marketErrors.disabled()
  }

  async access(actor: AuthActor): Promise<MarketAccess> {
    const policy = this.settings.current()
    return {
      enabled: policy.enabled,
      canSell: policy.enabled && await this.canSell(actor.accountId),
      listingEligibility: policy.listingEligibility,
      priceMin: policy.priceMin,
      priceMax: policy.priceMax,
      priceSteps: policy.priceSteps,
      commissionBps: policy.commissionBps,
      settlementDays: policy.settlementDays,
      trialTurnLimit: policy.trialTurnLimit,
    }
  }

  async canSell(accountId: string): Promise<boolean> {
    return this.settings.current().listingEligibility === 'all' || await this.membership.isMember(accountId)
  }

  async tags(locale: MinaLocale, kind?: MarketKind): Promise<MarketPublicTag[]> {
    const tags = await this.repository.listTags()
    return tags.filter(tag => !kind || tag.scope === 'both' || tag.scope === kind).map(tag => publicTag(tag, locale))
  }

  async list(actor: AuthActor, raw: MarketListQuery, locale: MinaLocale): Promise<MarketListResponse> {
    this.assertOpen(actor)
    const query = raw
    const rows = await this.repository.publicList({ ...query, cursor: decodeCursor(query.cursor) })
    const page = rows.slice(0, query.limit)
    const last = page.at(-1)
    const sortValue = (row: typeof page[number]) => query.sort === 'latest' ? row.lastVersionAt?.toISOString() ?? null
      : query.sort === 'rating' ? row.ratingScore : row.popularity30d
    return {
      items: await cardViews(this.repository, page, { locale, viewerAccountId: actor.accountId }),
      ...(rows.length > query.limit && last ? { nextCursor: encodeCursor({ value: sortValue(last), id: last.id }) } : {}),
    }
  }

  async featured(actor: AuthActor, kind: MarketKind, locale: MinaLocale): Promise<MarketListingCard[]> {
    this.assertOpen(actor)
    return cardViews(this.repository, await this.repository.featured(kind), { locale, viewerAccountId: actor.accountId })
  }

  async detail(actor: AuthActor, listingId: string, locale: MinaLocale): Promise<MarketListingDetail> {
    this.assertOpen(actor)
    const listing = await this.repository.listing(listingId)
    if (!listing) throw marketErrors.listingNotFound()
    const isSeller = listing.sellerAccountId === actor.accountId
    const purchase = await this.repository.purchaseOf(actor.accountId, listing.id)
    if (listing.status !== 'published' && !isSeller && !isAdmin(actor) && !purchase) throw marketErrors.listingNotFound()

    const versions = await this.repository.versions(listing.id)
    const current = versions.find(version => version.id === listing.currentVersionId)
    // The seller and administrators preview a first version still under review.
    const shown = current ?? ((isSeller || isAdmin(actor)) ? versions.find(version => version.id === listing.pendingVersionId) : undefined)
    const [card] = await cardViews(this.repository, [listing], { locale, viewerAccountId: actor.accountId })
    const [meta, distribution, myReview, usage] = await Promise.all([
      shown ? this.repository.contentMeta([shown.contentId]) : Promise.resolve(new Map()),
      this.repository.ratingDistribution(listing.id),
      purchase ? this.repository.reviewOfPurchase(purchase.id) : Promise.resolve(undefined),
      this.repository.trialUsage(actor.accountId, listing.id),
    ])
    const shells = purchase ? await this.#source(listing.kind).liveShells(actor.accountId, [purchase.id]) : new Map<string, string>()
    const policy = this.settings.current()
    const trialScope = runnableTrialScope(shown?.trialScope ?? {})
    const scopeSize = (trialScope.stages?.length ?? 0) + (trialScope.chains?.length ?? 0)
    const names = myReview ? await this.repository.accountNames([myReview.authorAccountId]) : new Map<string, string>()
    const active = purchase?.status === 'active'
    return {
      ...card!,
      // A draft has no projection yet: the seller sees what was submitted.
      ...(shown && !current ? { title: shown.title, summary: shown.summary, cover: versionCover(shown) } : {}),
      status: listing.status,
      description: shown?.description ?? '',
      examples: shown?.examples ?? [],
      coverage: (shown && meta.get(shown.contentId)?.coverage) ?? {},
      trialScope,
      version: shown ? versionSummary(shown) : null,
      versions: versions.filter(version => isSeller || isAdmin(actor) || version.status === 'approved' || version.status === 'superseded').map(versionSummary),
      firstPublishedAt: listing.firstPublishedAt?.toISOString() ?? null,
      ratingDistribution: distribution,
      isSeller,
      ...(purchase ? { purchase: { id: purchase.id, status: purchase.status, ...(shells.get(purchase.id) ? { shellPackageId: shells.get(purchase.id)! } : {}) } } : {}),
      canReview: Boolean(active && !isSeller),
      ...(myReview ? { myReview: reviewView(myReview, names.get(myReview.authorAccountId) ?? '', actor.accountId) } : {}),
      canViewContent: isSeller || isAdmin(actor) || (listing.visibility === 'public' && active),
      trial: {
        available: listing.status === 'published' && policy.trialTurnLimit > 0 && scopeSize > 0,
        turnsUsed: usage?.turnsUsed ?? 0,
        turnLimit: policy.trialTurnLimit,
      },
      membershipRequired: this.membership.membershipRequired() && !(await this.membership.isMember(actor.accountId)),
    }
  }

  async reviews(actor: AuthActor, listingId: string, cursorRaw: string | undefined, limit: number): Promise<{ items: MarketReview[]; nextCursor?: string }> {
    this.assertOpen(actor)
    const rows = await this.repository.listingReviews(listingId, decodeCursor(cursorRaw), limit)
    const page = rows.slice(0, limit)
    const last = page.at(-1)?.review
    return {
      items: page.map(row => reviewView(row.review, row.author, actor.accountId)),
      ...(rows.length > limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}),
    }
  }

  /** The listing's current prompts, for the seller, administrators, and buyers of a public package. */
  async content(actor: AuthActor, listingId: string): Promise<MarketContent> {
    const listing = await this.repository.listing(listingId)
    if (!listing?.currentVersionId) throw marketErrors.listingNotFound()
    const isSeller = listing.sellerAccountId === actor.accountId
    if (!isSeller && !isAdmin(actor)) {
      const purchase = await this.repository.purchaseOf(actor.accountId, listing.id)
      if (purchase?.status !== 'active') throw marketErrors.listingNotFound()
      if (listing.visibility !== 'public') throw marketErrors.contentHidden()
    }
    const version = await this.repository.version(listing.currentVersionId)
    if (!version) throw marketErrors.listingNotFound()
    return this.contentById(version.contentId)
  }

  async contentById(contentId: string): Promise<MarketContent> {
    const cached = this.contents.get(contentId)
    if (cached) return cached
    const row = await this.repository.content(contentId)
    if (!row) throw marketErrors.listingNotFound()
    this.contents.set(contentId, row.content, row.byteSize)
    return row.content
  }

  async listingCoverUrl(actor: AuthActor, listingId: string, variant: 'card' | 'hero'): Promise<string> {
    const listing = await this.repository.listing(listingId)
    if (!listing) throw marketErrors.listingNotFound()
    if (listing.status !== 'published' && listing.sellerAccountId !== actor.accountId && !isAdmin(actor)
      && !(await this.repository.purchaseOf(actor.accountId, listing.id))) throw marketErrors.listingNotFound()
    const mediaId = variant === 'card' ? listing.coverCardMediaId : listing.coverHeroMediaId
    if (!mediaId) throw marketErrors.listingNotFound()
    return this.media.readUrl(listing.sellerAccountId, mediaId)
  }

  async versionCoverUrl(actor: AuthActor, versionId: string, variant: 'card' | 'hero'): Promise<string> {
    const version = await this.repository.version(versionId)
    const listing = version ? await this.repository.listing(version.listingId) : undefined
    if (!version || !listing || (listing.sellerAccountId !== actor.accountId && !isAdmin(actor))) throw marketErrors.listingNotFound()
    return this.media.readUrl(listing.sellerAccountId, variant === 'card' ? version.coverCardMediaId : version.coverHeroMediaId)
  }

  #source(kind: MarketKind): MarketPackSource {
    const source = this.sources.get(kind)
    if (!source) throw new Error(`No market pack source for ${kind}.`)
    return source
  }
}

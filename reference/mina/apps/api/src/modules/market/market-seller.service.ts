/** Selling: drafts, submission (which freezes the package), price, visibility, listing and delisting. */
import {
  CreateMarketListingSchema,
  MarketDraftSchema,
  type CreateMarketListing,
  type MarketDraft,
  type MarketKind,
  type MarketSellerListing,
  type MarketSellerListingDetail,
  type MarketSellerOrder,
  type MarketSellerOverview,
  type MarketSourcePackage,
  type MarketVisibility,
} from '@mina/contracts/modules/market'
import { sql } from 'drizzle-orm'

import { marketListings } from '../../db/schema'
import type { AuthActor } from '../accounts/auth-context'
import { coverIds, releaseCovers, versionCoverIds } from './market-covers'
import { marketErrors } from './market-errors'
import { contentByteSize, contentId, decodeCursor, encodeCursor, isAllowedPrice, marketId, missingDraftField, ratingAverage, recommendedTrialScope, runnableTrialScope } from './market-policy'
import type { ListingCardRow, ListingRow, MarketRepository, VersionRow } from './market.repository'
import type { MarketSettings } from './market-settings'
import { listingCover, versionCover, versionSummary } from './market-views'
import type { MarketCoverMedia, MarketMembershipReader, MarketPackSource } from './ports'

export class MarketSellerService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly settings: MarketSettings,
    private readonly sources: ReadonlyMap<MarketKind, MarketPackSource>,
    private readonly membership: MarketMembershipReader,
    private readonly media: MarketCoverMedia,
  ) {}

  async sourcePackages(actor: AuthActor, kind: MarketKind): Promise<MarketSourcePackage[]> {
    this.#assertOpen()
    return this.#source(kind).listSources(actor.accountId)
  }

  async create(actor: AuthActor, raw: CreateMarketListing): Promise<MarketSellerListingDetail> {
    this.#assertOpen()
    const input = CreateMarketListingSchema.parse(raw)
    const listing = await this.repository.insertListing({
      id: marketId('mlst'),
      sellerAccountId: actor.accountId,
      kind: input.kind,
      draft: input.draft,
      priceCredits: input.draft.price ?? this.settings.current().priceMin,
      visibility: input.draft.visibility ?? 'hidden',
    })
    return this.detail(actor, listing.id)
  }

  async detail(actor: AuthActor, listingId: string): Promise<MarketSellerListingDetail> {
    const listing = await this.#own(actor, listingId)
    const versions = await this.repository.versions(listing.id)
    const [view] = await this.#views([listing], versions)
    const latest = versions[0]
    return {
      ...view!,
      // An empty saved draft starts from the latest submission, so editing begins where it left off.
      draft: Object.keys(listing.draft).length || !latest ? listing.draft : draftOf(latest, listing),
      versions: versions.map(versionSummary),
      firstPublishedAt: listing.firstPublishedAt?.toISOString() ?? null,
    }
  }

  async saveDraft(actor: AuthActor, listingId: string, raw: MarketDraft): Promise<MarketSellerListingDetail> {
    const draft = MarketDraftSchema.parse(raw)
    const kept = coverIds(draft.cover)
    const released = await this.repository.transaction(async repository => {
      const listing = await this.#own(actor, listingId, repository, true)
      if (listing.status === 'removed' || listing.sellerArchivedAt) throw marketErrors.stateConflict()
      if (draft.tagIds) {
        const existingTagIds = new Set((await repository.listTags(true)).map(tag => tag.id))
        draft.tagIds = draft.tagIds.filter(id => existingTagIds.has(id))
      }
      for (const id of kept) await this.media.assertCover(actor.accountId, id)
      await repository.updateListing(listing.id, { draft })
      return coverIds(listing.draft.cover).filter(id => !kept.includes(id))
    })
    await releaseCovers(this.repository, this.media, actor.accountId, released)
    return this.detail(actor, listingId)
  }

  /** Abandoned drafts remain recoverable in the archive; live listings only lose unsent edits. */
  async discardDraft(actor: AuthActor, listingId: string): Promise<boolean> {
    const covers = await this.repository.transaction(async repository => {
      const listing = await this.#own(actor, listingId, repository, true)
      if (listing.sellerArchivedAt) throw marketErrors.stateConflict()
      if (listing.status === 'draft' && !listing.pendingVersionId) {
        await repository.updateListing(listing.id, { sellerArchivedAt: new Date() })
        return []
      }
      await repository.updateListing(listing.id, { draft: {} })
      return coverIds(listing.draft.cover)
    })
    await releaseCovers(this.repository, this.media, actor.accountId, covers)
    return false
  }

  /** Only a never-submitted draft can be permanently deleted. */
  async deleteListing(actor: AuthActor, listingId: string): Promise<void> {
    const covers = await this.repository.transaction(async repository => {
      const listing = await this.#own(actor, listingId, repository, true)
      if (!await repository.deleteUnsubmittedListing(listing.id)) throw marketErrors.stateConflict()
      return coverIds(listing.draft.cover)
    })
    await releaseCovers(this.repository, this.media, actor.accountId, covers)
  }

  async setArchived(actor: AuthActor, listingId: string, archived: boolean): Promise<MarketSellerListingDetail> {
    await this.repository.transaction(async repository => {
      const listing = await this.#own(actor, listingId, repository, true)
      if (archived && (listing.pendingVersionId || !['draft', 'delisted', 'removed'].includes(listing.status))) throw marketErrors.stateConflict()
      if (Boolean(listing.sellerArchivedAt) !== archived) {
        await repository.updateListing(listing.id, { sellerArchivedAt: archived ? new Date() : null })
      }
    })
    return this.detail(actor, listingId)
  }

  /** Freezes the source package into immutable content and a pending version for review. */
  async submit(actor: AuthActor, listingId: string): Promise<MarketSellerListingDetail> {
    this.#assertOpen()
    if (!(await this.#canSell(actor.accountId))) throw marketErrors.notEligible()
    const listing = await this.#own(actor, listingId)
    if (listing.status === 'removed' || listing.sellerArchivedAt) throw marketErrors.stateConflict()
    const latest = (await this.repository.versions(listing.id))[0]
    const draft = Object.keys(listing.draft).length ? listing.draft : draftOf(latest, listing)
    const missing = missingDraftField(draft)
    if (missing) throw marketErrors.draftIncomplete(missing)
    const policy = this.settings.current()
    if (!isAllowedPrice(policy, draft.price!)) throw marketErrors.priceOutOfRange()
    const cover = draft.cover!
    await this.media.assertCover(actor.accountId, cover.cardMediaId)
    await this.media.assertCover(actor.accountId, cover.heroMediaId)
    const tags = await this.repository.listTags()
    const tagIds = (draft.tagIds ?? []).filter(id => tags.some(tag => tag.id === id && (tag.scope === 'both' || tag.scope === listing.kind)))
    const snapshot = await this.#source(listing.kind).snapshot(actor.accountId, draft.sourcePackageId!)
    if (!snapshot || snapshot.moduleCount === 0) throw marketErrors.sourceInvalid()
    const id = contentId(listing.kind, snapshot.locale, snapshot.content)
    const chosen = draft.trialScope ? runnableTrialScope(draft.trialScope) : undefined
    const trialScope = hasScope(chosen) ? chosen! : recommendedTrialScope(listing.kind, snapshot.coverage)

    await this.repository.transaction(async repository => {
      const locked = await repository.listing(listing.id, { forUpdate: true })
      if (!locked || locked.status === 'removed' || locked.sellerArchivedAt) throw marketErrors.stateConflict()
      if (locked.pendingVersionId) throw marketErrors.versionPending()
      await repository.putContent({
        id, kind: listing.kind, locale: snapshot.locale, structureTag: snapshot.structureTag, moduleCount: snapshot.moduleCount,
        coverage: snapshot.coverage, byteSize: contentByteSize(snapshot.content), content: snapshot.content,
      })
      const versionNo = locked.versionSeq + 1
      const version = await repository.insertVersion({
        id: marketId('mver'),
        listingId: locked.id,
        versionNo,
        status: 'pending',
        contentId: id,
        sourcePackageId: draft.sourcePackageId!,
        originListingId: snapshot.originListingId ?? null,
        title: draft.title!.trim(),
        summary: draft.summary!.trim(),
        description: draft.description ?? '',
        coverCardMediaId: cover.cardMediaId,
        coverHeroMediaId: cover.heroMediaId,
        coverTemplate: cover.template ?? null,
        tagIds,
        trialScope,
        examples: draft.examples ?? [],
        changelog: draft.changelog ?? '',
        submittedByUserId: actor.userId,
        submittedAt: new Date(),
      })
      await repository.updateListing(locked.id, {
        versionSeq: versionNo,
        pendingVersionId: version.id,
        draft: {},
        priceCredits: draft.price!,
        visibility: draft.visibility!,
        // A listing never published waits in review; a published one keeps selling its approved version.
        ...(locked.currentVersionId ? {} : { status: 'pending', locale: snapshot.locale, title: version.title, summary: version.summary }),
      })
    })
    // The version this one follows stops being the latest; its cover goes unless it is still live.
    await releaseCovers(this.repository, this.media, listing.sellerAccountId, versionCoverIds(latest))
    return this.detail(actor, listing.id)
  }

  async withdraw(actor: AuthActor, listingId: string): Promise<MarketSellerListingDetail> {
    const listing = await this.#own(actor, listingId)
    // The withdrawn version becomes the draft again, replacing whatever was edited meanwhile.
    const replaced = await this.repository.transaction(async repository => {
      const locked = await repository.listing(listing.id, { forUpdate: true })
      if (!locked?.pendingVersionId) throw marketErrors.stateConflict()
      const withdrawn = await repository.updateVersion(locked.pendingVersionId, { status: 'withdrawn' }, 'pending')
      if (!withdrawn) throw marketErrors.stateConflict()
      await repository.updateListing(locked.id, {
        pendingVersionId: null,
        draft: draftOf(withdrawn, locked),
        ...(locked.currentVersionId ? {} : { status: 'draft' }),
      })
      return coverIds(locked.draft.cover)
    })
    await releaseCovers(this.repository, this.media, listing.sellerAccountId, replaced)
    return this.detail(actor, listing.id)
  }

  /** A price inside the range applies at once; buyers confirm the price they saw. */
  async updatePrice(actor: AuthActor, listingId: string, price: number): Promise<MarketSellerListingDetail> {
    const listing = await this.#own(actor, listingId)
    if (!isAllowedPrice(this.settings.current(), price)) throw marketErrors.priceOutOfRange()
    if (listing.status === 'removed' || listing.sellerArchivedAt) throw marketErrors.stateConflict()
    await this.repository.updateListing(listing.id, { priceCredits: price })
    return this.detail(actor, listing.id)
  }

  /** Hiding applies to later buyers; copies buyers already made of a public package stay theirs. */
  async updateVisibility(actor: AuthActor, listingId: string, visibility: MarketVisibility): Promise<MarketSellerListingDetail> {
    const listing = await this.#own(actor, listingId)
    if (listing.status === 'removed' || listing.sellerArchivedAt) throw marketErrors.stateConflict()
    await this.repository.updateListing(listing.id, { visibility })
    return this.detail(actor, listing.id)
  }

  async delist(actor: AuthActor, listingId: string): Promise<MarketSellerListingDetail> {
    const listing = await this.#own(actor, listingId)
    const updated = await this.repository.updateListing(listing.id, { status: 'delisted', delistedAt: new Date() }, sql`${marketListings.status} = 'published'`)
    if (!updated) throw marketErrors.stateConflict()
    return this.detail(actor, listing.id)
  }

  /** Content did not change, so relisting needs no review. */
  async relist(actor: AuthActor, listingId: string): Promise<MarketSellerListingDetail> {
    this.#assertOpen()
    const listing = await this.#own(actor, listingId)
    const updated = await this.repository.updateListing(listing.id, { status: 'published', delistedAt: null },
      sql`${marketListings.status} = 'delisted' and ${marketListings.currentVersionId} is not null and ${marketListings.sellerArchivedAt} is null`)
    if (!updated) throw marketErrors.stateConflict()
    return this.detail(actor, listing.id)
  }

  async listings(actor: AuthActor, cursorRaw: string | undefined, limit: number, archived = false): Promise<{ items: MarketSellerListing[]; nextCursor?: string; overview: MarketSellerOverview }> {
    const rows = await this.repository.sellerListings(actor.accountId, decodeCursor(cursorRaw), limit, archived)
    const page = rows.slice(0, limit)
    const versionIds = page.flatMap(row => [row.currentVersionId, row.pendingVersionId].filter((id): id is string => Boolean(id)))
    const versions = [...(await this.repository.versionsByIds(versionIds)).values()]
    const [items, overview] = await Promise.all([this.#views(page, versions), this.repository.sellerOverview(actor.accountId)])
    const last = page.at(-1)
    return { items, overview, ...(rows.length > limit && last ? { nextCursor: encodeCursor({ value: last.updatedAt.toISOString(), id: last.id }) } : {}) }
  }

  async orders(actor: AuthActor, cursorRaw: string | undefined, limit: number): Promise<{ items: MarketSellerOrder[]; nextCursor?: string }> {
    const rows = await this.repository.sellerOrders(actor.accountId, decodeCursor(cursorRaw), limit)
    const page = rows.slice(0, limit)
    const last = page.at(-1)?.purchase
    return {
      items: page.map(({ purchase, title }) => ({
        id: purchase.id,
        orderNo: purchase.orderNo,
        listing: { id: purchase.listingId, title },
        price: Number(purchase.price),
        commissionAmount: Number(purchase.commissionAmount),
        sellerAmount: Number(purchase.sellerAmount),
        settlementStatus: purchase.settlementStatus,
        ...(purchase.settleAt ? { settleAt: purchase.settleAt.toISOString() } : {}),
        status: purchase.status,
        createdAt: purchase.createdAt.toISOString(),
      })),
      ...(rows.length > limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}),
    }
  }

  async #views(rows: ReadonlyArray<ListingCardRow | ListingRow>, versions: readonly VersionRow[]): Promise<MarketSellerListing[]> {
    const ids = rows.map(row => row.id)
    const [drafts, latest] = await Promise.all([this.repository.sellerDraftPreviews(ids), this.repository.latestVersions(ids)])
    return rows.map(row => {
      const current = versions.find(version => version.id === row.currentVersionId)
      const pending = versions.find(version => version.id === row.pendingVersionId)
      const last = latest.get(row.id)
      const lastRejected = last?.status === 'rejected' ? last : undefined
      const draft = drafts.get(row.id)
      const draftCover = draft?.cardMediaId && draft.heroMediaId ? {
        card: `/api/media-objects/${encodeURIComponent(draft.cardMediaId)}/content`, hero: `/api/media-objects/${encodeURIComponent(draft.heroMediaId)}/content`,
      } : null
      return {
        id: row.id,
        kind: row.kind,
        locale: row.locale,
        title: row.currentVersionId ? row.title : draft?.title || pending?.title || last?.title || row.title,
        status: row.status,
        visibility: row.visibility,
        price: row.priceCredits,
        cover: listingCover(row) ?? draftCover ?? (pending || last ? versionCover((pending ?? last)!) : null),
        versionNo: current?.versionNo ?? last?.versionNo ?? 0,
        ...(pending ? { pendingVersion: versionSummary(pending) } : {}),
        ...(lastRejected && !pending ? { lastRejected: versionSummary(lastRejected) } : {}),
        hasDraft: drafts.has(row.id),
        canDelete: row.status === 'draft' && row.versionSeq === 0 && !row.pendingVersionId,
        archivedAt: row.sellerArchivedAt?.toISOString() ?? null,
        salesCount: row.salesCount,
        ratingAvg: ratingAverage(row.ratingSum, row.ratingCount),
        ratingCount: row.ratingCount,
        updatedAt: row.updatedAt.toISOString(),
      }
    })
  }

  async #own(actor: AuthActor, listingId: string, repository = this.repository, forUpdate = false): Promise<ListingRow> {
    const listing = await repository.listing(listingId, { forUpdate })
    if (!listing || listing.sellerAccountId !== actor.accountId) throw marketErrors.listingNotFound()
    return listing
  }

  async #canSell(accountId: string): Promise<boolean> {
    return this.settings.current().listingEligibility === 'all' || await this.membership.isMember(accountId)
  }

  #assertOpen(): void { if (!this.settings.current().enabled) throw marketErrors.disabled() }

  #source(kind: MarketKind): MarketPackSource {
    const source = this.sources.get(kind)
    if (!source) throw new Error(`No market pack source for ${kind}.`)
    return source
  }
}

const hasScope = (scope: MarketDraft['trialScope']): boolean => Boolean(scope && ((scope.stages?.length ?? 0) + (scope.chains?.length ?? 0) > 0))

/** The form a version was submitted from, for editing the next one. */
const draftOf = (version: VersionRow | undefined, listing: Pick<ListingRow, 'priceCredits' | 'visibility'>): MarketDraft => version ? {
  sourcePackageId: version.sourcePackageId,
  title: version.title,
  summary: version.summary,
  description: version.description,
  tagIds: version.tagIds,
  cover: { cardMediaId: version.coverCardMediaId, heroMediaId: version.coverHeroMediaId, ...(version.coverTemplate ? { template: version.coverTemplate } : {}) },
  trialScope: version.trialScope,
  examples: version.examples,
  changelog: '',
  price: listing.priceCredits,
  visibility: listing.visibility,
} : {}

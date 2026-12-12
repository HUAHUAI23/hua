/** Turns market rows into the contract's views: tag labels in the reader's language, cover routes. */
import type {
  MarketCoverUrls,
  MarketListingCard,
  MarketPublicTag,
  MarketReview,
  MarketTag,
  MarketVersionSummary,
} from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'

import type { ListingCardRow, MarketRepository, ReviewRow, TagRow, VersionRow } from './market.repository'
import { ratingAverage } from './market-policy'

const iso = (date: Date | null | undefined): string | null => date ? date.toISOString() : null

/** Covers are served by the market's own content routes, which check the listing first. */
export const listingCover = (row: { id: string; coverCardMediaId: string | null; coverHeroMediaId: string | null }): MarketCoverUrls | null =>
  row.coverCardMediaId && row.coverHeroMediaId
    ? { card: `/api/market/listings/${row.id}/cover/card?v=${row.coverCardMediaId}`, hero: `/api/market/listings/${row.id}/cover/hero?v=${row.coverHeroMediaId}` }
    : null

export const versionCover = (row: { id: string; coverCardMediaId: string; coverHeroMediaId: string }): MarketCoverUrls =>
  ({ card: `/api/market/versions/${row.id}/cover/card?v=${row.coverCardMediaId}`, hero: `/api/market/versions/${row.id}/cover/hero?v=${row.coverHeroMediaId}` })

export const tagView = (tag: TagRow): MarketTag => ({
  id: tag.id, slug: tag.slug, nameZhHans: tag.nameZhHans, nameEn: tag.nameEn, scope: tag.scope, sortOrder: tag.sortOrder, enabled: tag.enabled,
})

export const publicTag = (tag: TagRow, locale: MinaLocale): MarketPublicTag =>
  ({ id: tag.id, label: locale === 'en' ? tag.nameEn : tag.nameZhHans, scope: tag.scope })

export const versionSummary = (row: VersionRow): MarketVersionSummary => ({
  id: row.id,
  versionNo: row.versionNo,
  status: row.status,
  changelog: row.changelog,
  submittedAt: row.submittedAt.toISOString(),
  ...(row.reviewedAt ? { reviewedAt: row.reviewedAt.toISOString() } : {}),
  ...(row.rejectReason ? { rejectReason: row.rejectReason } : {}),
})

export const reviewView = (row: ReviewRow, author: string, viewerAccountId: string | undefined): MarketReview => ({
  id: row.id,
  rating: row.rating,
  body: row.body,
  author: { name: author },
  ...(row.sellerReply ? { sellerReply: row.sellerReply } : {}),
  ...(row.sellerRepliedAt ? { sellerRepliedAt: row.sellerRepliedAt.toISOString() } : {}),
  ...(row.editedAt ? { editedAt: row.editedAt.toISOString() } : {}),
  createdAt: row.createdAt.toISOString(),
  mine: row.authorAccountId === viewerAccountId,
  status: row.status,
})

/** Card views for a page of rows, with the reads they need batched. */
export async function cardViews(repository: MarketRepository, rows: readonly ListingCardRow[], options: {
  locale: MinaLocale
  viewerAccountId?: string | undefined
  tags?: TagRow[] | undefined
}): Promise<MarketListingCard[]> {
  if (!rows.length) return []
  const [names, owned, tags] = await Promise.all([
    repository.accountNames(rows.map(row => row.sellerAccountId)),
    options.viewerAccountId ? repository.ownedListingIds(options.viewerAccountId, rows.map(row => row.id)) : Promise.resolve(new Set<string>()),
    options.tags ? Promise.resolve(options.tags) : repository.listTags(),
  ])
  const byId = new Map(tags.map(tag => [tag.id, tag]))
  return rows.map(row => ({
    id: row.id,
    kind: row.kind,
    locale: row.locale ?? 'zh-Hans',
    title: row.title,
    summary: row.summary,
    cover: listingCover(row),
    tags: row.tagIds.flatMap(id => { const tag = byId.get(id); return tag?.enabled ? [publicTag(tag, options.locale)] : [] }),
    price: row.priceCredits,
    visibility: row.visibility,
    seller: { accountId: row.sellerAccountId, name: names.get(row.sellerAccountId) ?? '' },
    ratingAvg: ratingAverage(row.ratingSum, row.ratingCount),
    ratingCount: row.ratingCount,
    salesCount: row.salesCount,
    featured: row.featuredRank !== null,
    ...(row.featuredNote ? { featuredNote: row.featuredNote } : {}),
    owned: owned.has(row.id),
    lastVersionAt: iso(row.lastVersionAt),
  }))
}

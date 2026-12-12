/**
 * Persistence of the creative market. Lists read only the small listing rows through the indexes
 * declared with the tables; package prompts are read by id, one row at a time.
 */
import type { MarketContent, MarketCoverage, MarketKind, MarketListingStatus, MarketLocale, MarketReportStatus, MarketReportTarget, MarketSettlementStatus, MarketSort, MarketVersionStatus } from '@mina/contracts/modules/market'
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  accounts,
  marketContents,
  marketListingDailyStats,
  marketListings,
  marketListingVersions,
  marketModerationEvents,
  marketPurchases,
  marketReports,
  marketReviews,
  marketTags,
  marketTrialUsage,
  users,
} from '../../db/schema'
import type { KeysetCursor } from './market-policy'

export type MarketExecutor = MinaDbClient | MinaDbTransaction
export type ListingRow = typeof marketListings.$inferSelect
export type VersionRow = typeof marketListingVersions.$inferSelect
export type PurchaseRow = typeof marketPurchases.$inferSelect
export type ReviewRow = typeof marketReviews.$inferSelect
export type ReportRow = typeof marketReports.$inferSelect
export type TagRow = typeof marketTags.$inferSelect
export type ContentRow = typeof marketContents.$inferSelect

/** The listing columns every card needs: never the draft, never anything large. */
const cardColumns = {
  id: marketListings.id,
  sellerAccountId: marketListings.sellerAccountId,
  kind: marketListings.kind,
  locale: marketListings.locale,
  status: marketListings.status,
  visibility: marketListings.visibility,
  priceCredits: marketListings.priceCredits,
  title: marketListings.title,
  summary: marketListings.summary,
  coverCardMediaId: marketListings.coverCardMediaId,
  coverHeroMediaId: marketListings.coverHeroMediaId,
  tagIds: marketListings.tagIds,
  featuredRank: marketListings.featuredRank,
  featuredNote: marketListings.featuredNote,
  salesCount: marketListings.salesCount,
  popularity30d: marketListings.popularity30d,
  ratingSum: marketListings.ratingSum,
  ratingCount: marketListings.ratingCount,
  ratingScore: marketListings.ratingScore,
  firstPublishedAt: marketListings.firstPublishedAt,
  lastVersionAt: marketListings.lastVersionAt,
  currentVersionId: marketListings.currentVersionId,
  pendingVersionId: marketListings.pendingVersionId,
  versionSeq: marketListings.versionSeq,
  sellerArchivedAt: marketListings.sellerArchivedAt,
  updatedAt: marketListings.updatedAt,
}
export type ListingCardRow = { [K in keyof typeof cardColumns]: ListingRow[K] }

const sortColumn = (sort: MarketSort) => sort === 'latest' ? marketListings.lastVersionAt : sort === 'rating' ? marketListings.ratingScore : marketListings.popularity30d

/** `(column, id) < (value, id)` for a descending keyset; values are bound as text and cast. */
const before = (sort: MarketSort, cursor: KeysetCursor | undefined): SQL | undefined => {
  if (!cursor) return undefined
  const column = sortColumn(sort)
  if (cursor.value === null) return and(isNull(column), lt(marketListings.id, cursor.id))
  const value = sort === 'latest' ? sql`${String(cursor.value)}::timestamptz` : sort === 'rating' ? sql`${String(cursor.value)}::numeric` : sql`${Number(cursor.value)}::int`
  return or(sql`${column} < ${value}`, and(sql`${column} = ${value}`, lt(marketListings.id, cursor.id)), isNull(column))
}

const createdBefore = (createdAt: SQL.Aliased | typeof marketPurchases.createdAt, id: typeof marketPurchases.id, cursor: KeysetCursor | undefined): SQL | undefined =>
  cursor ? or(sql`${createdAt} < ${String(cursor.value)}::timestamptz`, and(sql`${createdAt} = ${String(cursor.value)}::timestamptz`, lt(id, cursor.id))) : undefined

const accountName = sql<string>`coalesce(${users.displayName}, ${users.username}, ${accounts.name})`

export class MarketRepository {
  constructor(readonly db: MarketExecutor) {}

  transaction<T>(work: (repository: MarketRepository, tx: MinaDbTransaction) => Promise<T>): Promise<T> {
    return (this.db as MinaDbClient).transaction(tx => work(new MarketRepository(tx), tx))
  }

  // Accounts

  async accountNames(accountIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(accountIds)]
    if (!ids.length) return new Map()
    const rows = await this.db.select({ id: accounts.id, name: accountName }).from(accounts)
      .leftJoin(users, eq(users.id, accounts.ownerUserId)).where(inArray(accounts.id, ids))
    return new Map(rows.map(row => [row.id, row.name]))
  }

  // Tags

  listTags(includeDisabled = false): Promise<TagRow[]> {
    return this.db.select().from(marketTags).where(includeDisabled ? undefined : eq(marketTags.enabled, true))
      .orderBy(asc(marketTags.sortOrder), asc(marketTags.createdAt))
  }

  async insertTag(values: typeof marketTags.$inferInsert): Promise<TagRow> {
    const [row] = await this.db.insert(marketTags).values(values).returning()
    return row!
  }

  async updateTag(id: string, values: Partial<typeof marketTags.$inferInsert>): Promise<TagRow | undefined> {
    const [row] = await this.db.update(marketTags).set({ ...values, updatedAt: new Date() }).where(eq(marketTags.id, id)).returning()
    return row
  }

  async deleteTag(id: string): Promise<TagRow | undefined> {
    const [row] = await this.db.delete(marketTags).where(eq(marketTags.id, id)).returning()
    return row
  }

  /** Submitted versions remain historical records; current listings and saved drafts lose the tag. */
  async removeTagFromListings(tagId: string): Promise<void> {
    await this.db.execute(sql`
      update market_listings set
        tag_ids = array_remove(tag_ids, ${tagId}),
        draft = case when jsonb_typeof(draft->'tagIds') = 'array'
          then jsonb_set(draft, '{tagIds}', (draft->'tagIds') - ${tagId}::text)
          else draft end,
        updated_at = now()
      where tag_ids @> ARRAY[${tagId}]::text[] or (draft->'tagIds') ? ${tagId}`)
  }

  // Contents

  async putContent(values: { id: string; kind: MarketKind; locale: MarketLocale; structureTag: string; moduleCount: number; coverage: MarketCoverage; byteSize: number; content: MarketContent }): Promise<void> {
    await this.db.insert(marketContents).values(values).onConflictDoNothing()
  }

  async content(id: string): Promise<ContentRow | undefined> {
    const [row] = await this.db.select().from(marketContents).where(eq(marketContents.id, id))
    return row
  }

  async contentMeta(ids: readonly string[]): Promise<Map<string, { coverage: MarketCoverage; structureTag: string; locale: MarketLocale }>> {
    if (!ids.length) return new Map()
    const rows = await this.db.select({ id: marketContents.id, coverage: marketContents.coverage, structureTag: marketContents.structureTag, locale: marketContents.locale })
      .from(marketContents).where(inArray(marketContents.id, [...new Set(ids)]))
    return new Map(rows.map(row => [row.id, row]))
  }

  /**
   * Contents referenced only by rejected or withdrawn versions submitted before the cutoff, together with those
   * versions: a version row cannot outlive its content. A version anything else still points at (a licence, the
   * listing's current or pending version) keeps its content.
   */
  async deleteOrphanContents(cutoff: Date, limit: number): Promise<number> {
    const before = cutoff.toISOString()
    const rows = await this.db.execute<{ id: string }>(sql`
      with doomed as (
        select c.id from market_contents c
        where c.created_at < ${before}::timestamptz
          and not exists (
            select 1 from market_listing_versions v where v.content_id = c.id and (
              v.status not in ('rejected', 'withdrawn') or v.submitted_at >= ${before}::timestamptz
              or exists (select 1 from market_purchases p where p.version_id = v.id)
              or exists (select 1 from market_listings l where l.current_version_id = v.id or l.pending_version_id = v.id)))
        limit ${limit}
        for update skip locked),
      versions as (delete from market_listing_versions v using doomed d where v.content_id = d.id returning v.id)
      delete from market_contents c using doomed d where c.id = d.id
      returning c.id`)
    return rows.length
  }

  /**
   * Which of these cover images nothing shows any more. In use means: in any listing's saved draft or
   * projection, or on a version that is live, waiting for review, or its listing's latest (an empty
   * draft reopens the latest version).
   */
  async unusedCovers(mediaIds: readonly string[]): Promise<string[]> {
    if (!mediaIds.length) return []
    const rows = await this.db.execute<{ id: string }>(sql`
      select c.id from unnest(ARRAY[${sql.join(mediaIds.map(id => sql`${id}`), sql`, `)}]::text[]) as c(id)
      where not exists (select 1 from market_listings l where l.cover_card_media_id = c.id or l.cover_hero_media_id = c.id
          or l.draft->'cover'->>'cardMediaId' = c.id or l.draft->'cover'->>'heroMediaId' = c.id)
        and not exists (select 1 from market_listing_versions v join market_listings l on l.id = v.listing_id
          where (v.cover_card_media_id = c.id or v.cover_hero_media_id = c.id)
            and (v.id = l.current_version_id or v.id = l.pending_version_id or v.version_no = l.version_seq))`)
    return rows.map(row => row.id)
  }

  // Listings

  async insertListing(values: typeof marketListings.$inferInsert): Promise<ListingRow> {
    const [row] = await this.db.insert(marketListings).values(values).returning()
    return row!
  }

  async listing(id: string, options: { forUpdate?: boolean } = {}): Promise<ListingRow | undefined> {
    const query = this.db.select().from(marketListings).where(eq(marketListings.id, id))
    const [row] = options.forUpdate ? await query.for('update') : await query
    return row
  }

  /** Small current-version probe for an authorized method shell; never selects package content. */
  async currentVersion(input: { accountId: string; listingId: string; purchaseId?: string | null; trial: boolean }) {
    const columns = { versionId: marketListings.currentVersionId, visibility: marketListings.visibility }
    const [row] = input.trial
      ? await this.db.select(columns).from(marketListings).where(and(eq(marketListings.id, input.listingId),
        eq(marketListings.status, 'published'), isNotNull(marketListings.currentVersionId))).limit(1)
      : input.purchaseId
        ? await this.db.select(columns).from(marketListings).innerJoin(marketPurchases, and(
          eq(marketPurchases.listingId, marketListings.id), eq(marketPurchases.id, input.purchaseId),
          eq(marketPurchases.buyerAccountId, input.accountId), eq(marketPurchases.status, 'active'),
        )).where(and(eq(marketListings.id, input.listingId), isNotNull(marketListings.currentVersionId))).limit(1)
        : []
    return row?.versionId ? { versionId: row.versionId, visibility: row.visibility } : undefined
  }

  async listingCard(id: string): Promise<ListingCardRow | undefined> {
    const [row] = await this.db.select(cardColumns).from(marketListings).where(eq(marketListings.id, id))
    return row
  }

  async updateListing(id: string, values: Partial<typeof marketListings.$inferInsert>, where?: SQL): Promise<ListingRow | undefined> {
    const [row] = await this.db.update(marketListings).set({ ...values, updatedAt: new Date() })
      .where(and(eq(marketListings.id, id), where)).returning()
    return row
  }

  async publicList(input: { kind: MarketKind; sort: MarketSort; tagIds?: string[] | undefined; price?: 'free' | 'paid' | undefined; cursor?: KeysetCursor | undefined; limit: number }): Promise<ListingCardRow[]> {
    const column = sortColumn(input.sort)
    return this.db.select(cardColumns).from(marketListings).where(and(
      eq(marketListings.status, 'published'),
      eq(marketListings.kind, input.kind),
      input.tagIds?.length ? sql`${marketListings.tagIds} && ARRAY[${sql.join(input.tagIds.map(tag => sql`${tag}`), sql`, `)}]::text[]` : undefined,
      input.price === 'free' ? eq(marketListings.priceCredits, 0) : input.price === 'paid' ? gt(marketListings.priceCredits, 0) : undefined,
      before(input.sort, input.cursor),
    )).orderBy(sql`${column} desc nulls last`, desc(marketListings.id)).limit(input.limit + 1)
  }

  featured(kind: MarketKind, limit = 12): Promise<ListingCardRow[]> {
    return this.db.select(cardColumns).from(marketListings).where(and(
      eq(marketListings.status, 'published'), eq(marketListings.kind, kind), isNotNull(marketListings.featuredRank),
    )).orderBy(asc(marketListings.featuredRank), asc(marketListings.id)).limit(limit)
  }

  sellerListings(sellerAccountId: string, cursor: KeysetCursor | undefined, limit: number, archived = false): Promise<ListingCardRow[]> {
    return this.db.select(cardColumns).from(marketListings).where(and(
      eq(marketListings.sellerAccountId, sellerAccountId),
      archived ? isNotNull(marketListings.sellerArchivedAt) : isNull(marketListings.sellerArchivedAt),
      cursor ? or(sql`${marketListings.updatedAt} < ${String(cursor.value)}::timestamptz`, and(sql`${marketListings.updatedAt} = ${String(cursor.value)}::timestamptz`, lt(marketListings.id, cursor.id))) : undefined,
    )).orderBy(desc(marketListings.updatedAt), desc(marketListings.id)).limit(limit + 1)
  }

  /** Only the few draft fields needed by seller cards, never descriptions or examples. */
  async sellerDraftPreviews(listingIds: readonly string[]) {
    if (!listingIds.length) return new Map<string, { title: string | null; cardMediaId: string | null; heroMediaId: string | null }>()
    const rows = await this.db.select({
      id: marketListings.id,
      title: sql<string | null>`${marketListings.draft}->>'title'`,
      cardMediaId: sql<string | null>`${marketListings.draft}->'cover'->>'cardMediaId'`,
      heroMediaId: sql<string | null>`${marketListings.draft}->'cover'->>'heroMediaId'`,
    }).from(marketListings).where(and(inArray(marketListings.id, [...listingIds]), sql`${marketListings.draft} <> '{}'::jsonb`))
    return new Map(rows.map(row => [row.id, row]))
  }

  async deleteUnsubmittedListing(id: string): Promise<boolean> {
    const rows = await this.db.delete(marketListings).where(and(
      eq(marketListings.id, id), eq(marketListings.versionSeq, 0), eq(marketListings.status, 'draft'), isNull(marketListings.pendingVersionId),
    )).returning({ id: marketListings.id })
    return rows.length > 0
  }

  adminListings(input: { status?: MarketListingStatus | undefined; kind?: MarketKind | undefined; tagId?: string | undefined; sellerAccountId?: string | undefined; featured?: boolean | undefined; q?: string | undefined; cursor?: KeysetCursor | undefined; limit: number }): Promise<ListingCardRow[]> {
    const pattern = input.q ? `%${input.q.replace(/[\\%_]/g, match => `\\${match}`)}%` : undefined
    return this.db.select(cardColumns).from(marketListings).where(and(
      input.status ? eq(marketListings.status, input.status) : sql`${marketListings.status} not in ('draft', 'removed')`,
      input.kind ? eq(marketListings.kind, input.kind) : undefined,
      input.tagId ? sql`${marketListings.tagIds} @> ARRAY[${input.tagId}]::text[]` : undefined,
      input.sellerAccountId ? eq(marketListings.sellerAccountId, input.sellerAccountId) : undefined,
      input.featured === true ? isNotNull(marketListings.featuredRank) : input.featured === false ? isNull(marketListings.featuredRank) : undefined,
      pattern ? or(ilike(marketListings.title, pattern), eq(marketListings.id, input.q!)) : undefined,
      input.cursor ? or(sql`${marketListings.updatedAt} < ${String(input.cursor.value)}::timestamptz`, and(sql`${marketListings.updatedAt} = ${String(input.cursor.value)}::timestamptz`, lt(marketListings.id, input.cursor.id))) : undefined,
    )).orderBy(desc(marketListings.updatedAt), desc(marketListings.id)).limit(input.limit + 1)
  }

  async sellerListingsBrief(sellerAccountId: string, excludeId: string): Promise<Array<{ id: string; title: string; status: MarketListingStatus }>> {
    return this.db.select({ id: marketListings.id, title: marketListings.title, status: marketListings.status }).from(marketListings)
      .where(and(eq(marketListings.sellerAccountId, sellerAccountId), sql`${marketListings.id} <> ${excludeId}`, sql`${marketListings.status} <> 'draft'`))
      .orderBy(desc(marketListings.updatedAt)).limit(20)
  }

  /** Suspends every listing of a seller still on sale; returns their ids. */
  async suspendSellerListings(sellerAccountId: string): Promise<string[]> {
    const rows = await this.db.update(marketListings).set({ status: 'suspended', suspendedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(marketListings.sellerAccountId, sellerAccountId), eq(marketListings.status, 'published'))).returning({ id: marketListings.id })
    return rows.map(row => row.id)
  }

  /** Published listings with the structure tag their current prompts were written against. */
  publishedStructureTags() {
    return this.db.select({ id: marketListings.id, kind: marketListings.kind, locale: marketContents.locale, structureTag: marketContents.structureTag })
      .from(marketListings)
      .innerJoin(marketListingVersions, eq(marketListingVersions.id, marketListings.currentVersionId))
      .innerJoin(marketContents, eq(marketContents.id, marketListingVersions.contentId))
      .where(eq(marketListings.status, 'published'))
  }

  // Versions

  async insertVersion(values: typeof marketListingVersions.$inferInsert): Promise<VersionRow> {
    const [row] = await this.db.insert(marketListingVersions).values(values).returning()
    return row!
  }

  async version(id: string, options: { forUpdate?: boolean } = {}): Promise<VersionRow | undefined> {
    const query = this.db.select().from(marketListingVersions).where(eq(marketListingVersions.id, id))
    const [row] = options.forUpdate ? await query.for('update') : await query
    return row
  }

  versions(listingId: string): Promise<VersionRow[]> {
    return this.db.select().from(marketListingVersions).where(eq(marketListingVersions.listingId, listingId))
      .orderBy(desc(marketListingVersions.versionNo)).limit(50)
  }

  async updateVersion(id: string, values: Partial<typeof marketListingVersions.$inferInsert>, expectedStatus?: MarketVersionStatus): Promise<VersionRow | undefined> {
    const [row] = await this.db.update(marketListingVersions).set({ ...values, updatedAt: new Date() })
      .where(and(eq(marketListingVersions.id, id), expectedStatus ? eq(marketListingVersions.status, expectedStatus) : undefined)).returning()
    return row
  }

  async latestVersions(listingIds: readonly string[]): Promise<Map<string, VersionRow>> {
    if (!listingIds.length) return new Map()
    const rows = await this.db.selectDistinctOn([marketListingVersions.listingId]).from(marketListingVersions)
      .where(inArray(marketListingVersions.listingId, [...listingIds]))
      .orderBy(marketListingVersions.listingId, desc(marketListingVersions.versionNo))
    return new Map(rows.map(row => [row.listingId, row]))
  }

  async versionsByIds(ids: readonly string[]): Promise<Map<string, VersionRow>> {
    if (!ids.length) return new Map()
    const rows = await this.db.select().from(marketListingVersions).where(inArray(marketListingVersions.id, [...new Set(ids)]))
    return new Map(rows.map(row => [row.id, row]))
  }

  reviewQueue(cursor: KeysetCursor | undefined, limit: number) {
    return this.db.select({ version: marketListingVersions, listing: { id: marketListings.id, kind: marketListings.kind, sellerAccountId: marketListings.sellerAccountId } })
      .from(marketListingVersions).innerJoin(marketListings, eq(marketListings.id, marketListingVersions.listingId))
      .where(and(
        eq(marketListingVersions.status, 'pending'),
        cursor ? or(sql`${marketListingVersions.submittedAt} > ${String(cursor.value)}::timestamptz`, and(sql`${marketListingVersions.submittedAt} = ${String(cursor.value)}::timestamptz`, gt(marketListingVersions.id, cursor.id))) : undefined,
      )).orderBy(asc(marketListingVersions.submittedAt), asc(marketListingVersions.id)).limit(limit + 1)
  }

  async countPendingVersions(): Promise<number> {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(marketListingVersions).where(eq(marketListingVersions.status, 'pending'))
    return row?.count ?? 0
  }

  // Purchases

  async insertPurchase(values: typeof marketPurchases.$inferInsert): Promise<PurchaseRow | undefined> {
    const [row] = await this.db.insert(marketPurchases).values(values)
      .onConflictDoNothing({ target: [marketPurchases.buyerAccountId, marketPurchases.listingId] }).returning()
    return row
  }

  async purchaseOf(buyerAccountId: string, listingId: string): Promise<PurchaseRow | undefined> {
    const [row] = await this.db.select().from(marketPurchases)
      .where(and(eq(marketPurchases.buyerAccountId, buyerAccountId), eq(marketPurchases.listingId, listingId)))
    return row
  }

  async purchase(id: string, options: { forUpdate?: boolean } = {}): Promise<PurchaseRow | undefined> {
    const query = this.db.select().from(marketPurchases).where(eq(marketPurchases.id, id))
    const [row] = options.forUpdate ? await query.for('update') : await query
    return row
  }

  async ownedListingIds(buyerAccountId: string, listingIds: readonly string[]): Promise<Set<string>> {
    if (!listingIds.length) return new Set()
    const rows = await this.db.select({ listingId: marketPurchases.listingId }).from(marketPurchases)
      .where(and(eq(marketPurchases.buyerAccountId, buyerAccountId), inArray(marketPurchases.listingId, [...listingIds]), eq(marketPurchases.status, 'active')))
    return new Set(rows.map(row => row.listingId))
  }

  buyerPurchases(buyerAccountId: string, kind: MarketKind | undefined, cursor: KeysetCursor | undefined, limit: number) {
    return this.db.select({ purchase: marketPurchases, listing: cardColumns }).from(marketPurchases)
      .innerJoin(marketListings, eq(marketListings.id, marketPurchases.listingId))
      .where(and(eq(marketPurchases.buyerAccountId, buyerAccountId), kind ? eq(marketListings.kind, kind) : undefined,
        createdBefore(marketPurchases.createdAt, marketPurchases.id, cursor)))
      .orderBy(desc(marketPurchases.createdAt), desc(marketPurchases.id)).limit(limit + 1)
  }

  sellerOrders(sellerAccountId: string, cursor: KeysetCursor | undefined, limit: number) {
    return this.db.select({ purchase: marketPurchases, title: marketListings.title }).from(marketPurchases)
      .innerJoin(marketListings, eq(marketListings.id, marketPurchases.listingId))
      .where(and(eq(marketPurchases.sellerAccountId, sellerAccountId), sql`${marketPurchases.price} > 0`,
        createdBefore(marketPurchases.createdAt, marketPurchases.id, cursor)))
      .orderBy(desc(marketPurchases.createdAt), desc(marketPurchases.id)).limit(limit + 1)
  }

  async sellerOverview(sellerAccountId: string): Promise<{ pendingIncome: number; settledIncome: number; orders: number; listings: number }> {
    const [pending] = await this.db.select({ sum: sql<string>`coalesce(sum(${marketPurchases.sellerAmount}), 0)` }).from(marketPurchases)
      .where(and(eq(marketPurchases.sellerAccountId, sellerAccountId), eq(marketPurchases.settlementStatus, 'pending')))
    // Totals come from the daily statistics, so the overview never scans a seller's whole sales history.
    const [totals] = await this.db.select({
      orders: sql<number>`coalesce(sum(${marketListingDailyStats.orders}), 0)::int`,
      income: sql<string>`coalesce(sum(${marketListingDailyStats.sellerIncome}), 0)`,
    }).from(marketListingDailyStats).where(eq(marketListingDailyStats.sellerAccountId, sellerAccountId))
    const [listings] = await this.db.select({ count: sql<number>`count(*)::int` }).from(marketListings)
      .where(and(eq(marketListings.sellerAccountId, sellerAccountId), sql`${marketListings.status} <> 'removed'`))
    const pendingIncome = Number(pending?.sum ?? 0)
    return { pendingIncome, settledIncome: Math.max(0, Number(totals?.income ?? 0) - pendingIncome), orders: totals?.orders ?? 0, listings: listings?.count ?? 0 }
  }

  adminOrders(input: { listingId?: string | undefined; settlementStatus?: MarketSettlementStatus | undefined; risky?: boolean | undefined; q?: string | undefined; cursor?: KeysetCursor | undefined; limit: number }) {
    return this.db.select({ purchase: marketPurchases, title: marketListings.title }).from(marketPurchases)
      .innerJoin(marketListings, eq(marketListings.id, marketPurchases.listingId))
      .where(and(
        input.listingId ? eq(marketPurchases.listingId, input.listingId) : undefined,
        input.settlementStatus ? eq(marketPurchases.settlementStatus, input.settlementStatus) : undefined,
        input.risky === true ? eq(marketPurchases.ranked, false) : input.risky === false ? eq(marketPurchases.ranked, true) : undefined,
        input.q ? or(eq(marketPurchases.orderNo, input.q), eq(marketPurchases.id, input.q)) : undefined,
        createdBefore(marketPurchases.createdAt, marketPurchases.id, input.cursor),
      )).orderBy(desc(marketPurchases.createdAt), desc(marketPurchases.id)).limit(input.limit + 1)
  }

  async updatePurchase(id: string, values: Partial<typeof marketPurchases.$inferInsert>, where?: SQL): Promise<PurchaseRow | undefined> {
    const [row] = await this.db.update(marketPurchases).set({ ...values, updatedAt: new Date() }).where(and(eq(marketPurchases.id, id), where)).returning()
    return row
  }

  activePurchaseIdsOf(listingId: string, limit: number, afterId?: string) {
    return this.db.select({ id: marketPurchases.id }).from(marketPurchases)
      .where(and(eq(marketPurchases.listingId, listingId), eq(marketPurchases.status, 'active'), afterId ? gt(marketPurchases.id, afterId) : undefined))
      .orderBy(asc(marketPurchases.id)).limit(limit)
  }

  /** Due settlements, claimed so replicas never settle the same sale twice. */
  claimDueSettlements(limit: number) {
    return this.db.select().from(marketPurchases)
      .where(and(eq(marketPurchases.settlementStatus, 'pending'), sql`${marketPurchases.settleAt} <= now()`))
      .orderBy(asc(marketPurchases.settleAt), asc(marketPurchases.id)).limit(limit).for('update', { skipLocked: true })
  }

  // Daily statistics

  async addDailyStats(values: { day: string; listingId: string; sellerAccountId: string; kind: MarketKind; orders?: number; rankedOrders?: number; freeClaims?: number; gross?: number; commission?: number; sellerIncome?: number; refunds?: number; refundAmount?: number; trialAccounts?: number }): Promise<void> {
    const row = {
      day: values.day, listingId: values.listingId, sellerAccountId: values.sellerAccountId, kind: values.kind,
      orders: values.orders ?? 0, rankedOrders: values.rankedOrders ?? 0, freeClaims: values.freeClaims ?? 0,
      gross: String(values.gross ?? 0), commission: String(values.commission ?? 0), sellerIncome: String(values.sellerIncome ?? 0),
      refunds: values.refunds ?? 0, refundAmount: String(values.refundAmount ?? 0), trialAccounts: values.trialAccounts ?? 0,
    }
    const t = marketListingDailyStats
    await this.db.insert(t).values(row).onConflictDoUpdate({
      target: [t.day, t.listingId],
      set: {
        orders: sql`${t.orders} + ${row.orders}`,
        rankedOrders: sql`${t.rankedOrders} + ${row.rankedOrders}`,
        freeClaims: sql`${t.freeClaims} + ${row.freeClaims}`,
        gross: sql`${t.gross} + ${row.gross}::numeric`,
        commission: sql`${t.commission} + ${row.commission}::numeric`,
        sellerIncome: sql`${t.sellerIncome} + ${row.sellerIncome}::numeric`,
        refunds: sql`${t.refunds} + ${row.refunds}`,
        refundAmount: sql`${t.refundAmount} + ${row.refundAmount}::numeric`,
        trialAccounts: sql`${t.trialAccounts} + ${row.trialAccounts}`,
      },
    })
  }

  /**
   * Ranking keys from the daily statistics, written only where they changed: the last 30 days of
   * ranked sales, lifetime sales, and the Bayesian rating score.
   */
  async refreshRankings(): Promise<number> {
    const rows = await this.db.execute<{ id: string }>(sql`
      with recent as (
        select listing_id, sum(ranked_orders)::int as popular
        from market_listing_daily_stats where day > (now() at time zone 'utc')::date - 30 group by listing_id
      ), lifetime as (
        select listing_id, sum(orders + free_claims)::int as sales from market_listing_daily_stats group by listing_id
      ), next as (
        select l.id, coalesce(r.popular, 0) as popular, coalesce(t.sales, 0) as sales,
          case when l.rating_count = 0 then 0 else round(((l.rating_sum + 4 * 5)::numeric / (l.rating_count + 5)), 4) end as score
        from market_listings l left join recent r on r.listing_id = l.id left join lifetime t on t.listing_id = l.id
        where l.status <> 'draft'
      )
      update market_listings l set popularity_30d = n.popular, sales_count = n.sales, rating_score = n.score
      from next n
      where l.id = n.id and (l.popularity_30d <> n.popular or l.sales_count <> n.sales or l.rating_score <> n.score)
      returning l.id`)
    return rows.length
  }

  // Reviews

  async review(id: string): Promise<ReviewRow | undefined> {
    const [row] = await this.db.select().from(marketReviews).where(eq(marketReviews.id, id))
    return row
  }

  async reviewOfPurchase(purchaseId: string, options: { forUpdate?: boolean } = {}): Promise<ReviewRow | undefined> {
    const query = this.db.select().from(marketReviews).where(eq(marketReviews.purchaseId, purchaseId))
    const [row] = options.forUpdate ? await query.for('update') : await query
    return row
  }

  async insertReview(values: typeof marketReviews.$inferInsert): Promise<ReviewRow> {
    const [row] = await this.db.insert(marketReviews).values(values).returning()
    return row!
  }

  async updateReview(id: string, values: Partial<typeof marketReviews.$inferInsert>): Promise<ReviewRow | undefined> {
    const [row] = await this.db.update(marketReviews).set({ ...values, updatedAt: new Date() }).where(eq(marketReviews.id, id)).returning()
    return row
  }

  listingReviews(listingId: string, cursor: KeysetCursor | undefined, limit: number) {
    return this.db.select({ review: marketReviews, author: accountName }).from(marketReviews)
      .innerJoin(accounts, eq(accounts.id, marketReviews.authorAccountId)).leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(eq(marketReviews.listingId, listingId), eq(marketReviews.status, 'visible'),
        cursor ? or(sql`${marketReviews.createdAt} < ${String(cursor.value)}::timestamptz`, and(sql`${marketReviews.createdAt} = ${String(cursor.value)}::timestamptz`, lt(marketReviews.id, cursor.id))) : undefined))
      .orderBy(desc(marketReviews.createdAt), desc(marketReviews.id)).limit(limit + 1)
  }

  async ratingDistribution(listingId: string): Promise<number[]> {
    const rows = await this.db.select({ rating: marketReviews.rating, count: sql<number>`count(*)::int` }).from(marketReviews)
      .where(and(eq(marketReviews.listingId, listingId), eq(marketReviews.counted, true))).groupBy(marketReviews.rating)
    return [1, 2, 3, 4, 5].map(rating => rows.find(row => row.rating === rating)?.count ?? 0)
  }

  /** Moves a listing's rating sum and count by a delta, in the review's own transaction. */
  async adjustRating(listingId: string, sumDelta: number, countDelta: number): Promise<void> {
    if (!sumDelta && !countDelta) return
    await this.db.update(marketListings).set({
      ratingSum: sql`${marketListings.ratingSum} + ${sumDelta}`,
      ratingCount: sql`${marketListings.ratingCount} + ${countDelta}`,
    }).where(eq(marketListings.id, listingId))
  }

  /** Reviews of revoked licences stop counting. Returns the rating delta to apply per listing. */
  async uncountReviewsOfPurchases(purchaseIds: readonly string[]): Promise<Array<{ listingId: string; rating: number }>> {
    if (!purchaseIds.length) return []
    return this.db.update(marketReviews).set({ counted: false, updatedAt: new Date() })
      .where(and(inArray(marketReviews.purchaseId, [...purchaseIds]), eq(marketReviews.counted, true)))
      .returning({ listingId: marketReviews.listingId, rating: marketReviews.rating })
  }

  // Reports

  async insertReport(values: typeof marketReports.$inferInsert): Promise<ReportRow | undefined> {
    const [row] = await this.db.insert(marketReports).values(values).onConflictDoNothing().returning()
    return row
  }

  async report(id: string, options: { forUpdate?: boolean } = {}): Promise<ReportRow | undefined> {
    const query = this.db.select().from(marketReports).where(eq(marketReports.id, id))
    const [row] = options.forUpdate ? await query.for('update') : await query
    return row
  }

  async updateReport(id: string, values: Partial<typeof marketReports.$inferInsert>): Promise<ReportRow | undefined> {
    const [row] = await this.db.update(marketReports).set({ ...values, updatedAt: new Date() }).where(eq(marketReports.id, id)).returning()
    return row
  }

  async reportsToday(reporterAccountId: string): Promise<number> {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(marketReports)
      .where(and(eq(marketReports.reporterAccountId, reporterAccountId), sql`${marketReports.createdAt} > now() - interval '1 day'`))
    return row?.count ?? 0
  }

  reporterReports(reporterAccountId: string, cursor: KeysetCursor | undefined, limit: number) {
    return this.db.select({ report: marketReports, title: marketListings.title }).from(marketReports)
      .innerJoin(marketListings, eq(marketListings.id, marketReports.listingId))
      .where(and(eq(marketReports.reporterAccountId, reporterAccountId),
        cursor ? or(sql`${marketReports.createdAt} < ${String(cursor.value)}::timestamptz`, and(sql`${marketReports.createdAt} = ${String(cursor.value)}::timestamptz`, lt(marketReports.id, cursor.id))) : undefined))
      .orderBy(desc(marketReports.createdAt), desc(marketReports.id)).limit(limit + 1)
  }

  adminReports(input: { status?: MarketReportStatus | undefined; targetType?: MarketReportTarget | undefined; cursor?: KeysetCursor | undefined; limit: number }) {
    return this.db.select({ report: marketReports, title: marketListings.title }).from(marketReports)
      .innerJoin(marketListings, eq(marketListings.id, marketReports.listingId))
      .where(and(
        input.status ? eq(marketReports.status, input.status) : undefined,
        input.targetType ? eq(marketReports.targetType, input.targetType) : undefined,
        input.cursor ? or(sql`${marketReports.createdAt} > ${String(input.cursor.value)}::timestamptz`, and(sql`${marketReports.createdAt} = ${String(input.cursor.value)}::timestamptz`, gt(marketReports.id, input.cursor.id))) : undefined,
      )).orderBy(sql`case when ${marketReports.status} = 'open' then 0 else 1 end`, asc(marketReports.createdAt), asc(marketReports.id)).limit(input.limit + 1)
  }

  async countOpenReports(): Promise<number> {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(marketReports).where(eq(marketReports.status, 'open'))
    return row?.count ?? 0
  }

  /** Closes the other open reports on the same target once one of them was acted on. */
  async closeOpenReportsOn(targetType: MarketReportTarget, targetId: string, values: { status: MarketReportStatus; action?: string | null; resolution: string; handledByUserId: string }): Promise<void> {
    await this.db.update(marketReports).set({ ...values, action: (values.action ?? null) as never, handledAt: new Date(), updatedAt: new Date() })
      .where(and(eq(marketReports.targetType, targetType), eq(marketReports.targetId, targetId), eq(marketReports.status, 'open')))
  }

  // Trials

  async trialUsage(accountId: string, listingId: string): Promise<{ turnsUsed: number; firstUsedAt: Date } | undefined> {
    const [row] = await this.db.select({ turnsUsed: marketTrialUsage.turnsUsed, firstUsedAt: marketTrialUsage.firstUsedAt }).from(marketTrialUsage)
      .where(and(eq(marketTrialUsage.accountId, accountId), eq(marketTrialUsage.listingId, listingId)))
    return row
  }

  /** One turn, if any is left: returns the turns used after it, or undefined when none was left. */
  async consumeTrialTurn(accountId: string, listingId: string, limit: number): Promise<{ turnsUsed: number; first: boolean } | undefined> {
    const rows = await this.db.execute<{ turns_used: number; first: boolean }>(sql`
      insert into market_trial_usage (account_id, listing_id, turns_used, first_used_at, last_used_at)
      values (${accountId}, ${listingId}, 1, now(), now())
      on conflict (account_id, listing_id) do update set turns_used = market_trial_usage.turns_used + 1, last_used_at = now()
        where market_trial_usage.turns_used < ${limit}
      returning turns_used, (xmax = 0) as first`)
    const row = rows[0]
    return row && row.turns_used <= limit ? { turnsUsed: row.turns_used, first: row.first } : undefined
  }

  // Moderation

  async moderationEvent(values: Omit<typeof marketModerationEvents.$inferInsert, 'id' | 'createdAt'>): Promise<void> {
    await this.db.insert(marketModerationEvents).values({ id: `mmev_${crypto.randomUUID()}`, ...values })
  }
}

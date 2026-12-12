/**
 * Buying and holding packages. A purchase is one transaction that locks only the buyer's balance:
 * the seller's income waits for its settlement date, so no transaction ever holds two accounts.
 */
import {
  type MarketContent,
  type MarketKind,
  type MarketPurchase,
  type MarketPurchaseListQuery,
  type MarketShell,
} from '@mina/contracts/modules/market'
import { sql } from 'drizzle-orm'

import type { MinaDbTransaction } from '../../db/client'
import { appLogger } from '../../lib/logger/logger'
import type { AuthActor } from '../accounts/auth-context'
import { InsufficientCreditsError } from '../billing/billing.repository'
import { mutateBalanceInTransaction } from '../billing/billing.drizzle-repository'
import type { MarketCatalogService } from './market-catalog.service'
import { marketErrors } from './market-errors'
import { decodeCursor, encodeCursor, marketId, newMarketOrderNo, splitPrice, utcDay } from './market-policy'
import type { ListingRow, MarketRepository, PurchaseRow } from './market.repository'
import type { MarketSettings } from './market-settings'
import { listingCover } from './market-views'
import type { MarketPackSource, MarketRiskReader } from './ports'

const DAY_MS = 86_400_000

/** A package row standing for a licence or a trial, as the workbenches hand it to the market. */
export interface MarketShellRef { packageId: string; listingId: string; purchaseId?: string | null; trial: boolean }

/** What a run reads from a shell: the current approved prompts, and how visible they are. */
export interface ResolvedMarketPackage {
  content: MarketContent
  visibility: 'public' | 'hidden'
  listingId: string
  versionId: string
  trialScope?: { stages?: number[] | undefined; chains?: string[] | undefined }
}

export class MarketPurchasesService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly settings: MarketSettings,
    private readonly sources: ReadonlyMap<MarketKind, MarketPackSource>,
    private readonly catalog: MarketCatalogService,
    private readonly risk: MarketRiskReader,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Buys (or claims, when free) a listing at the price the buyer saw. Repeating it returns the
   * licence already held and never charges twice.
   */
  async purchase(actor: AuthActor, listingId: string, expectedPrice: number): Promise<MarketPurchase> {
    this.catalog.assertOpen()
    const listing = await this.repository.listing(listingId)
    if (!listing || !listing.currentVersionId) throw marketErrors.listingNotFound()
    const existing = await this.repository.purchaseOf(actor.accountId, listing.id)
    if (existing) return this.#view(actor.accountId, existing, listing)
    if (listing.status !== 'published') throw marketErrors.listingUnavailable()
    if (listing.sellerAccountId === actor.accountId) throw marketErrors.selfPurchase()
    if (listing.priceCredits !== expectedPrice) throw marketErrors.priceChanged(listing.priceCredits)
    const policy = this.settings.current()
    const flags = await this.risk.flags(actor.accountId, listing.sellerAccountId)
    const price = listing.priceCredits
    const { commission, seller } = splitPrice(price, policy.commissionBps)
    const now = new Date(this.now())
    const source = this.#source(listing.kind)

    const purchase = await this.repository.transaction(async (repository, tx) => {
      // The listing is read again under a share lock: a removal or price change waits for this sale.
      const [locked] = await tx.execute<{ status: string; price_credits: number; current_version_id: string | null }>(sql`
        select status, price_credits, current_version_id from market_listings where id = ${listing.id} for share`)
      if (!locked || locked.status !== 'published' || !locked.current_version_id) throw marketErrors.listingUnavailable()
      if (locked.price_credits !== price) throw marketErrors.priceChanged(locked.price_credits)
      const inserted = await repository.insertPurchase({
        id: marketId('mpur'),
        orderNo: newMarketOrderNo(this.now()),
        listingId: listing.id,
        versionId: locked.current_version_id,
        buyerAccountId: actor.accountId,
        buyerUserId: actor.userId,
        sellerAccountId: listing.sellerAccountId,
        price: String(price),
        commissionBps: policy.commissionBps,
        commissionAmount: String(commission),
        sellerAmount: String(seller),
        settlementStatus: price === 0 ? 'free' : 'pending',
        settleAt: price === 0 ? null : new Date(now.getTime() + policy.settlementDays * DAY_MS),
        riskFlags: flags,
        ranked: flags.length === 0,
      })
      // A concurrent request bought it first: hand that licence back.
      if (!inserted) return undefined
      if (price > 0) {
        try {
          await mutateBalanceInTransaction(tx, {
            id: marketId('btx'),
            accountId: actor.accountId,
            amount: -price,
            currency: 'credit',
            description: `创意市场 · ${listing.title}`,
            idempotencyKey: `market_purchase:${inserted.id}`,
            sourceType: 'market_purchase',
            sourceId: inserted.id,
            type: 'market_purchase',
            metadata: { orderNo: inserted.orderNo, listingId: listing.id },
            timestamp: now.toISOString(),
          })
        } catch (error) {
          if (error instanceof InsufficientCreditsError) throw marketErrors.insufficientCredits()
          throw error
        }
      }
      await source.createShell(tx, { accountId: actor.accountId, listingId: listing.id, purchaseId: inserted.id, trial: false, name: listing.title, locale: listing.locale ?? 'zh-Hans' })
      await repository.addDailyStats({
        day: utcDay(now), listingId: listing.id, sellerAccountId: listing.sellerAccountId, kind: listing.kind,
        ...(price === 0 ? { freeClaims: 1 } : { orders: 1, gross: price, commission, sellerIncome: seller }),
        ...(flags.length === 0 && price > 0 ? { rankedOrders: 1 } : {}),
      })
      return inserted
    })
    const row = purchase ?? await this.repository.purchaseOf(actor.accountId, listing.id)
    if (!row) throw marketErrors.stateConflict()
    return this.#view(actor.accountId, row, listing)
  }

  async purchases(actor: AuthActor, raw: MarketPurchaseListQuery): Promise<{ items: MarketPurchase[]; nextCursor?: string }> {
    const query = raw
    const rows = await this.repository.buyerPurchases(actor.accountId, query.kind, decodeCursor(query.cursor), query.limit)
    const page = rows.slice(0, query.limit)
    const shells = new Map<string, string>()
    for (const kind of ['script', 'studio'] as const) {
      const ids = page.filter(row => row.listing.kind === kind).map(row => row.purchase.id)
      if (ids.length) for (const [purchaseId, shellId] of await this.#source(kind).liveShells(actor.accountId, ids)) shells.set(purchaseId, shellId)
    }
    const last = page.at(-1)?.purchase
    return {
      items: page.map(({ purchase, listing }) => purchaseView(purchase, listing, shells.get(purchase.id))),
      ...(rows.length > query.limit && last ? { nextCursor: encodeCursor({ value: last.createdAt.toISOString(), id: last.id }) } : {}),
    }
  }

  /** Puts a removed shell back in the package list. Removing is deleting the shell itself. */
  async restoreShell(actor: AuthActor, purchaseId: string): Promise<MarketPurchase> {
    const purchase = await this.#ownPurchase(actor, purchaseId)
    if (purchase.status !== 'active') throw marketErrors.stateConflict()
    const listing = (await this.repository.listing(purchase.listingId))!
    const source = this.#source(listing.kind)
    if (!(await source.liveShells(actor.accountId, [purchase.id])).has(purchase.id)) {
      await this.repository.transaction((_repository, tx) => source.createShell(tx, {
        accountId: actor.accountId, listingId: listing.id, purchaseId: purchase.id, trial: false, name: listing.title, locale: listing.locale ?? 'zh-Hans',
      }))
    }
    return this.#view(actor.accountId, purchase, listing)
  }

  /** A public package copied into the buyer's own, which they may then change freely. */
  async fork(actor: AuthActor, purchaseId: string, name: string): Promise<{ packageId: string; kind: MarketKind }> {
    const purchase = await this.#ownPurchase(actor, purchaseId)
    const listing = await this.repository.listing(purchase.listingId)
    if (!listing?.currentVersionId || purchase.status !== 'active') throw marketErrors.listingUnavailable()
    if (listing.visibility !== 'public') throw marketErrors.contentHidden()
    const version = (await this.repository.version(listing.currentVersionId))!
    const content = await this.catalog.contentById(version.contentId)
    const packageId = await this.#source(listing.kind).fork(actor.accountId, { name, content, listingId: listing.id, versionId: version.id })
    return { packageId, kind: listing.kind }
  }

  // Run-time resolution, for the workbenches

  /** Small current-version probe; package prompts are read only after this token changes. */
  async revision(accountId: string, ref: Pick<MarketShellRef, 'listingId' | 'purchaseId' | 'trial'>) {
    return this.repository.currentVersion({ accountId, listingId: ref.listingId, ...(ref.purchaseId !== undefined ? { purchaseId: ref.purchaseId } : {}), trial: ref.trial })
  }

  /** The prompts a shell stands for now, or undefined when the licence or trial no longer holds. */
  async resolve(accountId: string, ref: Pick<MarketShellRef, 'listingId' | 'purchaseId' | 'trial'>): Promise<ResolvedMarketPackage | undefined> {
    const current = await this.revision(accountId, ref)
    if (!current) return undefined
    const version = await this.repository.version(current.versionId)
    if (!version) return undefined
    return {
      content: await this.catalog.contentById(version.contentId),
      visibility: current.visibility,
      listingId: ref.listingId,
      versionId: version.id,
      ...(ref.trial ? { trialScope: version.trialScope } : {}),
    }
  }

  /** How a list of shells is shown in a package list: title, seller, visibility, still usable. */
  async describe(accountId: string, refs: readonly MarketShellRef[]): Promise<Map<string, MarketShell>> {
    const result = new Map<string, MarketShell>()
    if (!refs.length) return result
    const listings = new Map<string, ListingRow>()
    for (const id of new Set(refs.map(ref => ref.listingId))) {
      const listing = await this.repository.listing(id)
      if (listing) listings.set(id, listing)
    }
    const names = await this.repository.accountNames([...listings.values()].map(listing => listing.sellerAccountId))
    for (const ref of refs) {
      const listing = listings.get(ref.listingId)
      if (!listing) continue
      const purchase = ref.purchaseId ? await this.repository.purchase(ref.purchaseId) : undefined
      const usable = ref.trial ? listing.status === 'published' : Boolean(purchase && purchase.buyerAccountId === accountId && purchase.status === 'active')
      result.set(ref.packageId, {
        ...(ref.purchaseId ? { purchaseId: ref.purchaseId } : {}),
        listingId: listing.id,
        title: listing.title,
        sellerName: names.get(listing.sellerAccountId) ?? '',
        visibility: listing.visibility,
        usable: usable && Boolean(listing.currentVersionId),
        ...(ref.trial ? { trial: true } : {}),
      })
    }
    return result
  }

  // Settlement, refunds, revocation

  /** Credits due sellers, one short transaction per sale, claimed so replicas never pay twice. */
  async settleDue(limit = 100): Promise<number> {
    let settled = 0
    for (;;) {
      const batch = await this.repository.transaction(async (repository, tx) => {
        const due = await repository.claimDueSettlements(Math.min(limit, 20))
        for (const purchase of due) await this.#settle(repository, tx, purchase)
        return due.length
      })
      settled += batch
      if (batch === 0 || settled >= limit) return settled
    }
  }

  async #settle(repository: MarketRepository, tx: MinaDbTransaction, purchase: PurchaseRow): Promise<void> {
    const amount = Number(purchase.sellerAmount)
    if (amount > 0) {
      await mutateBalanceInTransaction(tx, {
        id: marketId('btx'),
        accountId: purchase.sellerAccountId,
        amount,
        currency: 'credit',
        description: `创意市场收入 · ${purchase.orderNo}`,
        idempotencyKey: `market_income:${purchase.id}`,
        sourceType: 'market_purchase',
        sourceId: purchase.id,
        type: 'market_income',
        metadata: { orderNo: purchase.orderNo, listingId: purchase.listingId },
        timestamp: new Date(this.now()).toISOString(),
      })
    }
    await repository.updatePurchase(purchase.id, { settlementStatus: 'settled', settledAt: new Date(this.now()) })
  }

  /**
   * Gives a buyer their credits back (administrators only, after a report). In the settlement
   * window the seller's income is simply cancelled; after it, the income is taken back from the
   * seller as far as their balance allows and the platform carries the rest.
   */
  async refund(purchaseId: string, options: { revoke: boolean; reason: string }): Promise<PurchaseRow> {
    const result = await this.repository.transaction(async (repository, tx) => {
      const purchase = await repository.purchase(purchaseId, { forUpdate: true })
      if (!purchase) throw marketErrors.notFound('purchase')
      const price = Number(purchase.price)
      const already = Number(purchase.refundAmount)
      const due = Math.max(0, price - already)
      const now = new Date(this.now())
      let clawback = 0
      let absorbed = 0
      if (due > 0) {
        // Both balances may move: lock them in id order so two refunds never wait on each other.
        await tx.execute(sql`select id from accounts where id in (${purchase.buyerAccountId}, ${purchase.sellerAccountId}) order by id for update`)
        if (purchase.settlementStatus === 'settled') {
          const sellerDue = Math.min(Number(purchase.sellerAmount), due)
          // Take back only what the seller still holds; a debit never makes a balance negative.
          const [seller] = await tx.execute<{ balance: string }>(sql`select credit_balance as balance from accounts where id = ${purchase.sellerAccountId}`)
          clawback = Math.min(sellerDue, Math.max(0, Number(seller?.balance ?? 0)))
          // The commission returned to the buyer is the platform's own revenue; what it carries is the seller's share it could not take back.
          absorbed = Math.round((sellerDue - clawback) * 100) / 100
          if (clawback > 0) {
            await mutateBalanceInTransaction(tx, {
              id: marketId('btx'), accountId: purchase.sellerAccountId, amount: -clawback, currency: 'credit',
              description: `创意市场退款追回 · ${purchase.orderNo}`, idempotencyKey: `market_clawback:${purchase.id}`,
              sourceType: 'market_purchase', sourceId: purchase.id, type: 'market_clawback',
              metadata: { orderNo: purchase.orderNo, reason: options.reason }, timestamp: now.toISOString(),
            })
          }
        }
        await mutateBalanceInTransaction(tx, {
          id: marketId('btx'), accountId: purchase.buyerAccountId, amount: due, currency: 'credit',
          description: `创意市场退款 · ${purchase.orderNo}`, idempotencyKey: `market_refund:${purchase.id}`,
          sourceType: 'market_purchase', sourceId: purchase.id, type: 'market_refund',
          metadata: { orderNo: purchase.orderNo, reason: options.reason }, timestamp: now.toISOString(),
        })
        const listing = await repository.listing(purchase.listingId)
        if (listing) await repository.addDailyStats({ day: utcDay(now), listingId: listing.id, sellerAccountId: listing.sellerAccountId, kind: listing.kind, refunds: 1, refundAmount: due })
      }
      const updated = await repository.updatePurchase(purchase.id, {
        refundAmount: String(already + due),
        ...(due > 0 ? { refundedAt: now } : {}),
        clawbackAmount: String(Number(purchase.clawbackAmount) + clawback),
        platformAbsorbed: String(Number(purchase.platformAbsorbed) + absorbed),
        ...(purchase.settlementStatus === 'pending' ? { settlementStatus: 'cancelled' as const } : {}),
        ...(options.revoke ? { status: 'revoked' as const, revokedAt: now, revokeReason: options.reason } : {}),
      })
      if (options.revoke) await this.#retire(repository, tx, [purchase.id], purchase.listingId)
      return updated!
    })
    return result
  }

  /** Revokes every licence of a removed listing in bounded batches, refunding when asked. */
  async revokeListing(listingId: string, options: { refund: boolean; reason: string }): Promise<number> {
    let count = 0
    let after: string | undefined
    for (;;) {
      const ids = (await this.repository.activePurchaseIdsOf(listingId, 100, after)).map(row => row.id)
      if (!ids.length) return count
      for (const id of ids) {
        if (options.refund) await this.refund(id, { revoke: true, reason: options.reason })
        else await this.repository.transaction(async (repository, tx) => {
          await repository.updatePurchase(id, { status: 'revoked', revokedAt: new Date(this.now()), revokeReason: options.reason })
          await this.#retire(repository, tx, [id], listingId)
        })
        count += 1
      }
      after = ids.at(-1)
    }
  }

  async #retire(repository: MarketRepository, tx: MinaDbTransaction, purchaseIds: string[], listingId: string): Promise<void> {
    const listing = await repository.listing(listingId)
    if (!listing) return
    await this.#source(listing.kind).retireShells(tx, purchaseIds)
    for (const review of await repository.uncountReviewsOfPurchases(purchaseIds)) await repository.adjustRating(review.listingId, -review.rating, -1)
  }

  async #ownPurchase(actor: AuthActor, purchaseId: string): Promise<PurchaseRow> {
    const purchase = await this.repository.purchase(purchaseId)
    if (!purchase || purchase.buyerAccountId !== actor.accountId) throw marketErrors.notFound('purchase')
    return purchase
  }

  async #view(accountId: string, purchase: PurchaseRow, listing: ListingRow): Promise<MarketPurchase> {
    const shells = await this.#source(listing.kind).liveShells(accountId, [purchase.id])
    return purchaseView(purchase, listing, shells.get(purchase.id))
  }

  #source(kind: MarketKind): MarketPackSource {
    const source = this.sources.get(kind)
    if (!source) {
      appLogger.error({ kind }, 'No market pack source is wired.')
      throw new Error(`No market pack source for ${kind}.`)
    }
    return source
  }
}

const purchaseView = (purchase: PurchaseRow, listing: Pick<ListingRow, 'id' | 'kind' | 'locale' | 'title' | 'visibility' | 'status' | 'coverCardMediaId' | 'coverHeroMediaId'>, shellId: string | undefined): MarketPurchase => ({
  id: purchase.id,
  orderNo: purchase.orderNo,
  listing: { id: listing.id, kind: listing.kind, locale: listing.locale ?? 'zh-Hans', title: listing.title, visibility: listing.visibility, status: listing.status, cover: listingCover(listing) },
  price: Number(purchase.price),
  status: purchase.status,
  settlementStatus: purchase.settlementStatus,
  refundAmount: Number(purchase.refundAmount),
  ...(shellId ? { shellPackageId: shellId } : {}),
  shellRemoved: purchase.status === 'active' && !shellId,
  createdAt: purchase.createdAt.toISOString(),
})

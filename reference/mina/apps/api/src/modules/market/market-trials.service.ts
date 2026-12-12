/**
 * Trying a package before buying it: a hidden trial script or conversation limited to the stages
 * or chains the seller opened, a number of turns per account, paid by the trier's own allowance.
 */
import type { MarketKind, MarketTrial } from '@mina/contracts/modules/market'

import type { AuthActor } from '../accounts/auth-context'
import type { MarketCatalogService } from './market-catalog.service'
import { marketErrors } from './market-errors'
import { runnableTrialScope, utcDay } from './market-policy'
import type { MarketRepository } from './market.repository'
import type { MarketSettings } from './market-settings'
import type { MarketPackSource, MarketTrialSessions } from './ports'

const DAY_MS = 86_400_000

export class MarketTrialsService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly settings: MarketSettings,
    private readonly catalog: MarketCatalogService,
    private readonly sources: ReadonlyMap<MarketKind, MarketPackSource>,
    private readonly sessions: MarketTrialSessions,
    private readonly now: () => number = Date.now,
  ) {}

  async start(actor: AuthActor, listingId: string): Promise<MarketTrial> {
    this.catalog.assertOpen(actor)
    const { listing, scope } = await this.#trialable(listingId)
    const policy = this.settings.current()
    const usage = await this.repository.trialUsage(actor.accountId, listing.id)
    const free = await this.#uncounted(actor.accountId, listing)
    if (!free && (usage?.turnsUsed ?? 0) >= policy.trialTurnLimit) throw marketErrors.trialExhausted()
    const title = `${listing.title}`
    let scriptId: string | undefined
    let threadId: string | undefined
    if (listing.kind === 'script') {
      const source = this.sources.get('script')!
      const shellId = await source.trialShell(actor.accountId, listing.id)
        ?? await this.repository.transaction((_repository, tx) => source.createShell(tx, {
          accountId: actor.accountId, listingId: listing.id, purchaseId: null, trial: true, name: listing.title, locale: listing.locale ?? 'zh-Hans',
        }))
      scriptId = await this.sessions.createScriptTrial({ accountId: actor.accountId, userId: actor.userId, listingId: listing.id, shellId, title, locale: listing.locale ?? 'zh-Hans' })
    } else {
      threadId = await this.sessions.createStudioTrial({ accountId: actor.accountId, userId: actor.userId, listingId: listing.id, title })
    }
    return {
      kind: listing.kind,
      ...(scriptId ? { scriptId } : {}),
      ...(threadId ? { threadId } : {}),
      turnsUsed: usage?.turnsUsed ?? 0,
      turnLimit: policy.trialTurnLimit,
      scope,
      expiresAt: new Date(this.now() + policy.trialRetentionDays * DAY_MS).toISOString(),
    }
  }

  /**
   * Called by a workbench before a trial turn runs: the target must be inside the trial and a turn
   * must be left. The seller and the package's buyers try without spending turns.
   */
  async takeTurn(accountId: string, listingId: string, target: { stage?: number; chainKey?: string }): Promise<void> {
    const { listing, scope } = await this.#trialable(listingId)
    if (target.stage !== undefined && !(scope.stages ?? []).includes(target.stage)) throw marketErrors.trialOutOfScope()
    if (target.chainKey !== undefined && !(scope.chains ?? []).includes(target.chainKey as never)) throw marketErrors.trialOutOfScope()
    if (await this.#uncounted(accountId, listing)) return
    const policy = this.settings.current()
    const taken = await this.repository.transaction(async repository => {
      const turn = await repository.consumeTrialTurn(accountId, listing.id, policy.trialTurnLimit)
      if (turn?.first) await repository.addDailyStats({ day: utcDay(new Date(this.now())), listingId: listing.id, sellerAccountId: listing.sellerAccountId, kind: listing.kind, trialAccounts: 1 })
      return turn
    })
    if (!taken) throw marketErrors.trialExhausted()
  }

  /** Whether a stage or chain is inside the listing's trial, for workbench screens. */
  async scopeOf(listingId: string): Promise<{ stages?: number[] | undefined; chains?: string[] | undefined } | undefined> {
    try {
      return (await this.#trialable(listingId)).scope
    } catch {
      return undefined
    }
  }

  /** Runs batch after batch until the backlog is gone, with a ceiling so one tick never runs long. */
  async removeExpired(): Promise<number> {
    const cutoff = new Date(this.now() - this.settings.current().trialRetentionDays * DAY_MS)
    let removed = 0
    for (let batch = 0; batch < 20; batch += 1) {
      const count = await this.sessions.removeExpired(cutoff, 50)
      removed += count
      if (count === 0) break
    }
    return removed
  }

  async #trialable(listingId: string) {
    const listing = await this.repository.listing(listingId)
    if (!listing?.currentVersionId || listing.status !== 'published' || this.settings.current().trialTurnLimit === 0) throw marketErrors.trialUnavailable()
    const version = await this.repository.version(listing.currentVersionId)
    const scope = runnableTrialScope(version?.trialScope ?? {})
    if (!((scope.stages?.length ?? 0) + (scope.chains?.length ?? 0))) throw marketErrors.trialUnavailable()
    return { listing, scope }
  }

  async #uncounted(accountId: string, listing: { id: string; sellerAccountId: string }): Promise<boolean> {
    if (listing.sellerAccountId === accountId) return true
    return (await this.repository.purchaseOf(accountId, listing.id))?.status === 'active'
  }
}

/**
 * The market's scheduler phase. Settlements run on every tick; rankings, trial clean-up, content
 * collection and the structure check run on their own slower intervals. Every step is safe to run
 * on several replicas at once.
 */
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { MarketPurchasesService } from './market-purchases.service'
import type { MarketRepository } from './market.repository'
import type { MarketTrialsService } from './market-trials.service'
import type { MarketKind } from '@mina/contracts/modules/market'
import type { MarketPackSource } from './ports'

const MINUTE = 60_000
const INTERVALS = { rankings: 10 * MINUTE, trials: 60 * MINUTE, contents: 24 * 60 * MINUTE, structure: 6 * 60 * MINUTE } as const
/** Content only rejected or withdrawn versions used is kept this long, then collected. */
const ORPHAN_CONTENT_DAYS = 30

export class MarketMaintenance {
  #next = { rankings: 0, trials: 0, contents: 0, structure: 0 }

  constructor(
    private readonly repository: MarketRepository,
    private readonly purchases: MarketPurchasesService,
    private readonly trials: MarketTrialsService,
    private readonly sources: ReadonlyMap<MarketKind, MarketPackSource>,
    private readonly options: { now?: () => number; logger?: Pick<AppLogger, 'info' | 'error'> } = {},
  ) {}

  async advance(): Promise<void> {
    const now = (this.options.now ?? Date.now)()
    await this.#step('settlements', async () => {
      const settled = await this.purchases.settleDue(200)
      if (settled) this.#logger.info({ settled }, 'Market settlements credited.')
    })
    if (now >= this.#next.rankings) {
      this.#next.rankings = now + INTERVALS.rankings
      await this.#step('rankings', () => this.repository.refreshRankings())
    }
    if (now >= this.#next.trials) {
      this.#next.trials = now + INTERVALS.trials
      await this.#step('trials', async () => {
        const removed = await this.trials.removeExpired()
        if (removed) this.#logger.info({ removed }, 'Expired market trials removed.')
      })
    }
    if (now >= this.#next.contents) {
      this.#next.contents = now + INTERVALS.contents
      await this.#step('contents', async () => {
        const removed = await this.repository.deleteOrphanContents(new Date(now - ORPHAN_CONTENT_DAYS * 24 * 60 * MINUTE), 200)
        if (removed) this.#logger.info({ removed }, 'Unused market contents removed.')
      })
    }
    if (now >= this.#next.structure) {
      this.#next.structure = now + INTERVALS.structure
      await this.#step('structure', () => this.#suspendIncompatible())
    }
  }

  /** One step failing is logged with its name and never keeps the later ones from running. */
  async #step(name: string, run: () => Promise<unknown>): Promise<void> {
    try { await run() } catch (error) { this.#logger.error({ error, step: name }, 'Market maintenance step failed.') }
  }

  /**
   * A platform release can change the structure packages are written against (the script method schema,
   * the studio chain catalogue). A listing whose prompts no longer fit stops selling until its
   * seller submits an update; buyers keep running it, and uncovered parts use the platform default.
   */
  async #suspendIncompatible(): Promise<void> {
    for (const row of await this.repository.publishedStructureTags()) {
      const current = this.sources.get(row.kind)?.currentStructureTag(row.locale)
      if (!current || current === row.structureTag) continue
      const updated = await this.repository.updateListing(row.id, { status: 'suspended', suspendedAt: new Date() })
      if (updated) {
        await this.repository.moderationEvent({ actorUserId: null, action: 'listing.structure_suspend', targetType: 'listing', targetId: row.id,
          listingId: row.id, reason: 'structure_changed', before: { structureTag: row.structureTag }, after: { structureTag: current } })
        this.#logger.info({ listingId: row.id }, 'Market listing suspended: its prompts no longer fit the platform structure.')
      }
    }
  }

  get #logger() { return this.options.logger ?? appLogger }
}

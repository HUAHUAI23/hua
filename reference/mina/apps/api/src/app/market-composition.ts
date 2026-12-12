/**
 * Composition of the creative market (docs/design/creative-market). The market and the two
 * workbenches never import each other: this file adapts each side's public services to the other's
 * ports. The workbenches are built before the market, so they receive ports that delegate to it
 * once it is attached.
 */
import { createHash } from 'node:crypto'

import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { MarketContent, MarketKind, MarketLocale, MarketSourcePackage } from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'
import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../db/client'
import { agentPromptPackages, authEvents, chatThreads, invitations, scriptPlaybooks, scripts } from '../db/schema'
import { PRIVATE_CONTENT_CACHE_CONTROL, PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS } from '../lib/http/private-content-redirect'
import type { AgentMarketPackages } from '../modules/agent/services/market-packages.port'
import type { PromptModulesRepository } from '../modules/agent/repositories/prompt-modules.repository'
import { chainRegistry } from '../modules/agent/chains'
import { purgeThreads } from '../modules/chat/chat-thread-purge.drizzle-repository'
import type { ChatMarketTrials, ChatService } from '../modules/chat/chat.service'
import { isActive } from '../modules/growth/membership-entitlement'
import { readMembership } from '../modules/growth/membership-periods'
import { MarketAdminService } from '../modules/market/market-admin.service'
import { MarketAnalyticsRepository } from '../modules/market/market-analytics.repository'
import { MarketCatalogService } from '../modules/market/market-catalog.service'
import { MarketCommunityService } from '../modules/market/market-community.service'
import { MarketContentCache } from '../modules/market/market-content-cache'
import { MarketMaintenance } from '../modules/market/market-maintenance'
import { MarketPurchasesService, type MarketShellRef } from '../modules/market/market-purchases.service'
import { MarketRepository } from '../modules/market/market.repository'
import type { MarketRouteServices } from '../modules/market/market.routes'
import { MarketSellerService } from '../modules/market/market-seller.service'
import type { MarketSettings } from '../modules/market/market-settings'
import { MarketTrialsService } from '../modules/market/market-trials.service'
import type { CreateShellInput, MarketCoverMedia, MarketMembershipReader, MarketPackSnapshot, MarketPackSource, MarketRiskReader, MarketTrialSessions } from '../modules/market/ports'
import { marketErrors } from '../modules/market/market-errors'
import type { MediaObjectService } from '../modules/media/media-object.service'
import { purgeScripts } from '../modules/screenwriting/script-purge.drizzle-repository'
import type { ScriptMarketMethods, ScriptMarketTrials } from '../modules/screenwriting/services/market-methods.port'
import type { ScriptPlaybooksService } from '../modules/screenwriting/services/script-playbooks.service'

const shortHash = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16)

// Workbench pack sources

/** Studio packages are listed one language at a time: `<packageId>@<locale>`. */
const studioSourceId = (packageId: string, locale: string) => `${packageId}@${locale}`
const parseStudioSourceId = (id: string): { packageId: string; locale: MarketLocale } | undefined => {
  const at = id.lastIndexOf('@')
  const locale = id.slice(at + 1)
  return at > 0 && (locale === 'en' || locale === 'zh-Hans') ? { packageId: id.slice(0, at), locale } : undefined
}

export class StudioPackSource implements MarketPackSource {
  readonly kind = 'studio' as const

  constructor(private readonly db: MinaDbClient, private readonly packages: PromptModulesRepository) {}

  async listSources(accountId: string): Promise<MarketSourcePackage[]> {
    const own = (await this.packages.listPackages(accountId)).filter(item => !item.isSystem && !item.marketRef && item.moduleCount > 0)
    const result: MarketSourcePackage[] = []
    for (const item of own) {
      const modules = await this.packages.listModulesForPackage({ accountId, packageId: item.id })
      for (const locale of ['zh-Hans', 'en'] as const) {
        const scoped = modules.filter(module => module.locale === locale && module.content.trim())
        if (!scoped.length) continue
        result.push({
          id: studioSourceId(item.id, locale), kind: 'studio', name: item.name, description: item.description, locale,
          moduleCount: scoped.length, updatedAt: item.updatedAt,
          ...(item.origin ? { originListingId: item.origin.listingId } : {}),
          coverage: { chains: [...new Set(scoped.map(module => module.chainKey))] },
        })
      }
    }
    return result
  }

  async snapshot(accountId: string, sourceId: string): Promise<MarketPackSnapshot | undefined> {
    const parsed = parseStudioSourceId(sourceId)
    if (!parsed) return undefined
    const item = await this.packages.findPackage({ accountId, packageId: parsed.packageId })
    if (!item || item.isSystem || item.marketRef) return undefined
    const modules = (await this.packages.listModulesForPackage({ accountId, packageId: item.id }))
      .filter(module => module.locale === parsed.locale && module.content.trim())
      .sort((left, right) => left.sortOrder - right.sortOrder)
    const chains: Record<string, Array<{ name: string; content: string; isEnabled: boolean }>> = {}
    for (const module of modules) (chains[module.chainKey] ??= []).push({ name: module.name, content: module.content, isEnabled: module.isEnabled })
    const content: MarketContent = { kind: 'studio', locale: parsed.locale, studio: { chains } }
    return {
      name: item.name, description: item.description, locale: parsed.locale, content,
      coverage: { chains: Object.keys(chains) }, moduleCount: modules.length, structureTag: this.currentStructureTag(),
      ...(item.origin ? { originListingId: item.origin.listingId } : {}),
    }
  }

  async createShell(tx: MinaDbTransaction, input: CreateShellInput): Promise<string> {
    const id = `prompt_package_${crypto.randomUUID()}`
    const now = new Date()
    await tx.insert(agentPromptPackages).values({
      id, accountId: input.accountId, name: input.name.slice(0, 120) || 'Market package', description: '', isSystem: false, isActive: false,
      marketListingId: input.listingId, marketPurchaseId: input.purchaseId, marketTrial: input.trial, createdAt: now, updatedAt: now,
    })
    return id
  }

  async liveShells(accountId: string, purchaseIds: readonly string[]): Promise<Map<string, string>> {
    if (!purchaseIds.length) return new Map()
    const rows = await this.db.select({ id: agentPromptPackages.id, purchaseId: agentPromptPackages.marketPurchaseId }).from(agentPromptPackages)
      .where(and(eq(agentPromptPackages.accountId, accountId), inArray(agentPromptPackages.marketPurchaseId, [...purchaseIds]), isNull(agentPromptPackages.deletedAt)))
    return new Map(rows.map(row => [row.purchaseId!, row.id]))
  }

  async trialShell(): Promise<string | undefined> { return undefined }

  async retireShells(tx: MinaDbTransaction, purchaseIds: readonly string[]): Promise<void> {
    if (!purchaseIds.length) return
    await tx.update(agentPromptPackages).set({ isActive: false, updatedAt: new Date() }).where(inArray(agentPromptPackages.marketPurchaseId, [...purchaseIds]))
  }

  async fork(accountId: string, input: { name: string; content: MarketContent; listingId: string; versionId: string }): Promise<string> {
    if (input.content.kind !== 'studio') throw marketErrors.stateConflict()
    const locale = input.content.locale
    const created = await this.packages.createPackageWithModules({
      accountId, description: '', id: `prompt_package_${crypto.randomUUID()}`, isActive: false, name: input.name, timestamp: new Date().toISOString(),
      origin: { listingId: input.listingId, versionId: input.versionId },
      modules: Object.entries(input.content.studio.chains).map(([chainKey, items]) => ({ chainKey: chainKey as ChainKey, locale, items })),
    })
    return created.id
  }

  currentStructureTag(): string {
    return `studio:${shortHash(chainRegistry.packChains().map(chain => chain.definition.key).sort().join(','))}`
  }
}

export class ScriptPackSource implements MarketPackSource {
  readonly kind = 'script' as const

  constructor(private readonly db: MinaDbClient, private readonly playbooks: ScriptPlaybooksService) {}

  async listSources(accountId: string): Promise<MarketSourcePackage[]> {
    const result: MarketSourcePackage[] = []
    for (const item of await this.playbooks.ownMethods(accountId)) {
      const snapshot = await this.#snapshotOf(accountId, item.id)
      if (!snapshot || snapshot.moduleCount === 0) continue
      result.push({
        id: item.id, kind: 'script', name: item.name, description: item.description, locale: snapshot.locale,
        moduleCount: snapshot.moduleCount, updatedAt: item.updatedAt, coverage: snapshot.coverage,
        ...(item.origin ? { originListingId: item.origin.listingId } : {}),
      })
    }
    return result
  }

  async snapshot(accountId: string, playbookId: string): Promise<MarketPackSnapshot | undefined> {
    return this.#snapshotOf(accountId, playbookId)
  }

  async #snapshotOf(accountId: string, playbookId: string): Promise<MarketPackSnapshot | undefined> {
    const item = (await this.playbooks.ownMethods(accountId)).find(method => method.id === playbookId)
    if (!item) return undefined
    const resolved = await this.playbooks.resolved(accountId, item.id)
    if (resolved.promptSource !== 'user') return undefined
    const stages = resolved.stages.map(({ source: _source, ...stage }) => ({ ...stage, source: 'override' as const }))
    const modules = resolved.modules.map(module => ({ ...module }))
    const written = stages.filter(stage => stage.instruction.trim() || stage.steps.some(step => step.instruction?.trim())).length
    const locale = resolved.locale as MarketLocale
    return {
      name: item.name, description: item.description, locale,
      content: { kind: 'script', locale, script: { stageOrder: stages.map(stage => stage.stage), stages, modules } },
      coverage: { stages: stages.map(stage => ({ stage: stage.stage, title: stage.title ?? '' })) },
      moduleCount: written + modules.filter(module => module.body.trim()).length,
      structureTag: this.currentStructureTag(),
      ...(item.origin ? { originListingId: item.origin.listingId } : {}),
    }
  }

  async createShell(tx: MinaDbTransaction, input: CreateShellInput): Promise<string> {
    const id = `script_playbook_${crypto.randomUUID()}`
    const now = new Date()
    await tx.insert(scriptPlaybooks).values({
      id, accountId: input.accountId, name: input.name.slice(0, 200) || 'Market method', description: '', isSystem: false, isDefault: false,
      locale: input.locale, marketListingId: input.listingId, marketPurchaseId: input.purchaseId, marketTrial: input.trial, createdAt: now, updatedAt: now,
    })
    return id
  }

  async liveShells(accountId: string, purchaseIds: readonly string[]): Promise<Map<string, string>> {
    if (!purchaseIds.length) return new Map()
    const rows = await this.db.select({ id: scriptPlaybooks.id, purchaseId: scriptPlaybooks.marketPurchaseId }).from(scriptPlaybooks)
      .where(and(eq(scriptPlaybooks.accountId, accountId), inArray(scriptPlaybooks.marketPurchaseId, [...purchaseIds]), isNull(scriptPlaybooks.deletedAt)))
    return new Map(rows.map(row => [row.purchaseId!, row.id]))
  }

  async trialShell(accountId: string, listingId: string): Promise<string | undefined> {
    const [row] = await this.db.select({ id: scriptPlaybooks.id }).from(scriptPlaybooks).where(and(
      eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.marketListingId, listingId), eq(scriptPlaybooks.marketTrial, true), isNull(scriptPlaybooks.deletedAt),
    )).limit(1)
    return row?.id
  }

  async retireShells(tx: MinaDbTransaction, purchaseIds: readonly string[]): Promise<void> {
    if (!purchaseIds.length) return
    await tx.update(scriptPlaybooks).set({ isDefault: false, updatedAt: new Date() }).where(inArray(scriptPlaybooks.marketPurchaseId, [...purchaseIds]))
  }

  async fork(accountId: string, input: { name: string; content: MarketContent; listingId: string; versionId: string }): Promise<string> {
    if (input.content.kind !== 'script') throw marketErrors.stateConflict()
    const { script, locale } = input.content
    const created = await this.playbooks.adopt(accountId, {
      name: input.name, locale, stageOrder: script.stageOrder, stages: script.stages, modules: script.modules,
      origin: { listingId: input.listingId, versionId: input.versionId },
    })
    return created.id
  }

  /** Methods are written against playbook schema 4 (stages carry their own capabilities). */
  currentStructureTag(): string { return 'script:v4' }
}

// Platform readers

export const membershipReader = (db: MinaDbClient, growth: { enabled(): boolean; requireMembership(): boolean } | undefined): MarketMembershipReader => ({
  async isMember(accountId) {
    // Without the growth module memberships do not exist: every account may sell.
    if (!growth?.enabled()) return true
    const state = await readMembership(db, accountId)
    return Boolean(state && isActive(state.current, new Date()))
  },
  membershipRequired: () => growth?.requireMembership() ?? false,
})

export const coverMedia = (media: MediaObjectService): MarketCoverMedia => ({
  async assertCover(accountId, mediaObjectId) {
    const item = await media.getMediaObject(accountId, mediaObjectId).catch(() => undefined)
    if (!item || item.kind !== 'image' || item.status !== 'ready' || item.purpose !== 'market_cover') throw marketErrors.coverInvalid()
  },
  readUrl: (ownerAccountId, mediaObjectId) => media.createReadUrl(ownerAccountId, mediaObjectId, {
    expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
    responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
  }),
  discard: (ownerAccountId, mediaObjectId) => media.discardMarketCover(ownerAccountId, mediaObjectId),
})

export const riskReader = (db: MinaDbClient): MarketRiskReader => ({
  async flags(buyerAccountId, sellerAccountId) {
    const flags: Array<'same_ip' | 'invite_relation'> = []
    const [invited] = await db.select({ id: invitations.id }).from(invitations).where(sql`
      (${invitations.inviterAccountId} = ${buyerAccountId} and ${invitations.inviteeAccountId} = ${sellerAccountId})
      or (${invitations.inviterAccountId} = ${sellerAccountId} and ${invitations.inviteeAccountId} = ${buyerAccountId})`).limit(1)
    if (invited) flags.push('invite_relation')
    // Registered from the same address: the two accounts' sign-up events share an IP.
    const [shared] = await db.execute<{ hit: number }>(sql`
      select 1 as hit from ${authEvents} b join ${authEvents} s on s.ip_address = b.ip_address
      where b.kind = 'register_success' and s.kind = 'register_success' and b.ip_address is not null
        and b.account_id = ${buyerAccountId} and s.account_id = ${sellerAccountId} limit 1`)
    if (shared) flags.push('same_ip')
    return flags
  },
})

export const trialSessions = (db: MinaDbClient, deps: { chat: () => ChatService }): MarketTrialSessions => ({
  async createScriptTrial(input) {
    const id = `script_${crypto.randomUUID()}`
    const now = new Date()
    await db.insert(scripts).values({
      id, accountId: input.accountId, createdByUserId: input.userId, title: input.title.slice(0, 300) || 'Trial', locale: input.locale as MinaLocale,
      playbookId: input.shellId, marketTrialListingId: input.listingId, createdAt: now, updatedAt: now,
    })
    return id
  },
  async createStudioTrial(input) {
    return (await deps.chat().createTrialThread(input.accountId, input.userId, input.listingId, input.title.slice(0, 200) || 'Trial')).id
  },
  async removeExpired(cutoff, limit) {
    // A trial was never the user's to keep: past its retention it goes for good, with everything its runs wrote.
    const scriptRows = await db.select({ id: scripts.id }).from(scripts)
      .where(and(isNotNull(scripts.marketTrialListingId), lt(scripts.createdAt, cutoff))).limit(limit)
    await purgeScripts(db, scriptRows.map(row => row.id))
    const threadRows = await db.select({ id: chatThreads.id }).from(chatThreads)
      .where(and(isNotNull(chatThreads.marketTrialListingId), lt(chatThreads.createdAt, cutoff))).limit(limit)
    await purgeThreads(db, threadRows.map(row => row.id))
    return scriptRows.length + threadRows.length
  },
})

// The bridge the workbenches receive before the market exists

export interface MarketBridge {
  agent: AgentMarketPackages
  scriptMethods: ScriptMarketMethods
  scriptTrials: ScriptMarketTrials
  chatTrials: () => ChatMarketTrials | undefined
  attach(market: { purchases: MarketPurchasesService; trials: MarketTrialsService }): void
}

export const createMarketBridge = (): MarketBridge => {
  let market: { purchases: MarketPurchasesService; trials: MarketTrialsService } | undefined
  const required = () => {
    if (!market) throw marketErrors.disabled()
    return market
  }
  const refOf = (ref: { listingId: string; purchaseId: string | null; trial: boolean }): Pick<MarketShellRef, 'listingId' | 'purchaseId' | 'trial'> => ref
  return {
    agent: {
      async resolve(accountId, ref) {
        const resolved = market ? await market.purchases.resolve(accountId, refOf(ref)) : undefined
        if (!resolved || resolved.content.kind !== 'studio') return undefined
        return {
          chains: resolved.content.studio.chains,
          locale: resolved.content.locale as MinaLocale,
          visibility: resolved.visibility,
          ...(resolved.trialScope?.chains ? { trialChains: resolved.trialScope.chains } : {}),
        }
      },
      describe: async (accountId, refs) => market ? market.purchases.describe(accountId, refs) : new Map(),
    },
    scriptMethods: {
      revision: async (accountId, ref) => market ? market.purchases.revision(accountId, refOf(ref)) : undefined,
      async resolve(accountId, ref) {
        const resolved = market ? await market.purchases.resolve(accountId, refOf(ref)) : undefined
        if (!resolved || resolved.content.kind !== 'script') return undefined
        const { script, locale } = resolved.content
        return { versionId: resolved.versionId, stageOrder: script.stageOrder, stages: script.stages, modules: script.modules,
          locale: locale as MinaLocale, visibility: resolved.visibility }
      },
      describe: async (accountId, refs) => market ? market.purchases.describe(accountId, refs) : new Map(),
    },
    scriptTrials: {
      takeTurn: (accountId, listingId, target) => required().trials.takeTurn(accountId, listingId, target),
      async assertStage(listingId, stage) {
        const scope = await required().trials.scopeOf(listingId)
        if (!scope) throw marketErrors.trialUnavailable()
        if (!(scope.stages ?? []).includes(stage)) throw marketErrors.trialOutOfScope()
      },
    },
    chatTrials: () => market ? { takeTurn: (accountId, listingId, target) => market!.trials.takeTurn(accountId, listingId, target) } : undefined,
    attach(value) { market = value },
  }
}

// The market itself

export interface MarketModule {
  settings: MarketSettings
  routes: MarketRouteServices
  admin: MarketAdminService
  maintenance: MarketMaintenance
  enabled(): boolean
}

export const createMarketModule = (deps: {
  db: MinaDbClient
  settings: MarketSettings
  sources: ReadonlyMap<MarketKind, MarketPackSource>
  membership: MarketMembershipReader
  media: MarketCoverMedia
  risk: MarketRiskReader
  sessions: MarketTrialSessions
}): MarketModule => {
  const repository = new MarketRepository(deps.db)
  const settings = deps.settings
  const contents = new MarketContentCache()
  const catalog = new MarketCatalogService(repository, settings, deps.sources, deps.membership, deps.media, contents)
  const seller = new MarketSellerService(repository, settings, deps.sources, deps.membership, deps.media)
  const purchases = new MarketPurchasesService(repository, settings, deps.sources, catalog, deps.risk)
  const community = new MarketCommunityService(repository, catalog)
  const trials = new MarketTrialsService(repository, settings, catalog, deps.sources, deps.sessions)
  const admin = new MarketAdminService(repository, settings, catalog, purchases, new MarketAnalyticsRepository(deps.db), deps.media)
  const maintenance = new MarketMaintenance(repository, purchases, trials, deps.sources)
  return {
    settings,
    routes: { catalog, seller, purchases, community, trials },
    admin,
    maintenance,
    enabled: () => settings.current().enabled,
  }
}

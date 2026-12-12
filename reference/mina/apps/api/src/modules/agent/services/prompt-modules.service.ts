import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type {
  AgentPromptPackage,
  CreatePromptPackageRequest,
  ImportPromptPackageRequest,
  PromptPackageExport,
  PromptPackageExportResponse,
  PromptPackageListResponse,
  PromptPackageModuleListResponse,
  PromptPackagePreviewResponse,
  PromptPackageResponse,
  UpdatePromptPackageRequest,
} from '@mina/contracts/modules/agent/prompt-package'
import type { AppendPromptModuleSuggestionRequest } from '@mina/contracts/modules/agent/prompt-module'
import {
  AgentPromptModuleSchema,
  type AgentPromptModule,
  type PromptModuleInput,
  type PromptModuleListResponse,
  type ReplacePromptModulesRequest,
} from '@mina/contracts/modules/agent/prompt-module'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../../lib/http/http-error'
import { chainRegistry } from '../chains'
import { assemblePrompt } from '../core/prompting/assemble-prompt'
import { defaultPromptModuleId, isDefaultPromptModuleId } from '../core/prompting/prompt-module-ids'
import type { PromptModulesRepository, PromptModuleScopeInput, StoredPromptPackage } from '../repositories/prompt-modules.repository'
import type { AgentMarketPackages, ResolvedStudioPackage } from './market-packages.port'
import type { PromptSource } from '@mina/contracts/modules/market'

export const SYSTEM_PROMPT_PACKAGE_ID = 'prompt_package_system'

const defaultTimestamp = '1970-01-01T00:00:00.000Z'
const nowIso = (): string => new Date().toISOString()
const packageId = () => `prompt_package_${crypto.randomUUID()}`
const supportedLocales = ['en', 'zh-Hans'] as const satisfies MinaLocale[]

const defaultPackageCopy = {
  description: 'Current canvas agent prompt configuration.',
  name: 'Default prompt package',
}

/** The platform default layered over the compiled prompt pack. */
export interface AgentPlatformDefaultReader {
  agentOverrides(): Promise<Record<string, Record<string, {
    content: string
    isEnabled: boolean
    name: string
  }[]>> | undefined>
}

export class PromptModulesService {
  constructor(
    private readonly promptModules: PromptModulesRepository,
    private readonly platformDefaults?: AgentPlatformDefaultReader,
    private readonly market?: AgentMarketPackages,
  ) {}

  /**
   * One of this account's packages, shaped for promotion to the
   * platform default: every module it holds, by locale then by chain.
   * The system package is not promotable — it is what a reset returns
   * to, so promoting it would be a no-op dressed as a change.
   */
  async promotableSnapshot(accountId: string, packageId: string) {
    const item = (await this.promptModules.listPackages(accountId))
      .find((entry) => entry.id === packageId && !entry.isSystem && !entry.marketRef)
    if (!item) {
      return undefined
    }
    const modules = await this.promptModules.listModulesForPackage({ accountId, packageId })
    const byLocale: Record<string, Record<string, Array<{ content: string; isEnabled: boolean; name: string }>>> = {}
    for (const module of [...modules].sort((left, right) => left.sortOrder - right.sortOrder)) {
      const chains = byLocale[module.locale] ??= {}
      ;(chains[module.chainKey] ??= []).push({
        content: module.content,
        isEnabled: module.isEnabled,
        name: module.name,
      })
    }
    return { byLocale, name: item.name }
  }

  async activatePackage(accountId: string, id: string): Promise<PromptPackageResponse> {
    const target = await this.requireOwnPackage(accountId, id)
    if (target.marketRef && !(await this.market?.resolve(accountId, target.marketRef))) throw this.marketUnavailable()
    const item = await this.promptModules.activatePackage({ accountId, packageId: id, timestamp: nowIso() })
    if (!item) {
      throw this.packageNotFound()
    }
    return { item }
  }

  async appendSuggestion(
    accountId: string,
    locale: MinaLocale,
    input: AppendPromptModuleSuggestionRequest,
  ): Promise<PromptPackageModuleListResponse> {
    const active = await this.activePackage(accountId)
    if (active.isSystem) throw this.readOnly()
    if (active.marketRef) throw this.shellReadOnly()
    const current = await this.listPackageModules(accountId, active.id, input.chainKey, locale)
    return this.replacePackageModules(accountId, active.id, input.chainKey, locale, {
      items: [
        ...current.items.map((item) => ({
          content: item.content,
          id: item.id,
          isEnabled: item.isEnabled,
          name: item.name,
        })),
        { content: input.content, isEnabled: true, name: input.name },
      ],
    })
  }

  async createPackage(accountId: string, input: CreatePromptPackageRequest, isAdmin = false): Promise<PromptPackageResponse> {
    const timestamp = nowIso()
    const source = isAdmin
      ? await this.packageSnapshot(accountId, SYSTEM_PROMPT_PACKAGE_ID, timestamp)
      : []
    const item = await this.promptModules.createPackageWithModules({
      accountId,
      description: input.description,
      id: packageId(),
      isActive: false,
      modules: source,
      name: input.name,
      timestamp,
    })
    return { item }
  }

  async deletePackage(accountId: string, id: string): Promise<{ deleted: boolean }> {
    // Removing a market shell only takes it off the list; the licence stays and can restore it.
    const item = await this.requireOwnPackage(accountId, id)
    if (item.isActive) {
      throw new HttpError(409, 'PROMPT_PACKAGE_ACTIVE_DELETE_DENIED', {
        fallbackMessage: 'Activate another prompt package before deleting this one.',
        messageKey: 'api_error_prompt_package_active_delete_denied',
      })
    }
    return {
      deleted: await this.promptModules.deletePackage({ accountId, packageId: id, timestamp: nowIso() }),
    }
  }

  async exportPackage(accountId: string, id: string, isAdmin = false): Promise<PromptPackageExportResponse> {
    const item = await this.requirePackage(accountId, id, isAdmin)
    // A market package is never exported; buyers of a public one copy it into their own instead.
    if (item.marketRef) throw this.shellReadOnly()
    const chains: PromptPackageExport['chains'] = []
    for (const chain of chainRegistry.packChains()) {
      const locales = Object.fromEntries(await Promise.all(supportedLocales.map(async (locale) => [
        locale,
        await this.exportModules(accountId, item.id, chain.definition.key, locale),
      ]))) as PromptPackageExport['chains'][number]['locales']
      chains.push({ chainKey: chain.definition.key, locales })
    }
    return {
      data: {
        chains,
        package: {
          description: item.description,
          name: item.name,
        },
        version: 'mina.prompt-package.v1',
      },
    }
  }

  async importPackage(accountId: string, input: ImportPromptPackageRequest): Promise<PromptPackageResponse> {
    const timestamp = nowIso()
    const modules: PromptModuleScopeInput[] = []
    for (const chain of input.data.chains) {
      chainRegistry.get(chain.chainKey)
      for (const locale of supportedLocales) {
        modules.push({
          chainKey: chain.chainKey,
          items: chain.locales[locale],
          locale,
        })
      }
    }
    const item = await this.promptModules.createPackageWithModules({
      accountId,
      description: input.data.package.description,
      id: packageId(),
      isActive: input.activate,
      modules,
      name: input.data.package.name,
      timestamp,
    })
    return { item }
  }

  async listPackages(accountId: string, isAdmin = false): Promise<PromptPackageListResponse> {
    const stored = (await this.promptModules.listPackages(accountId)).filter(item => !item.isSystem)
    const shells = stored.flatMap(item => item.marketRef ? [{ packageId: item.id, ...item.marketRef }] : [])
    const described = shells.length && this.market ? await this.market.describe(accountId, shells) : new Map()
    const packages = stored.flatMap(({ marketRef, ...item }) => {
      if (!marketRef) return [item]
      const market = described.get(item.id)
      return market ? [{ ...item, name: market.title, market }] : []
    })
    return { items: isAdmin ? [this.systemPackage(accountId, !packages.some(item => item.isActive)), ...packages] : packages }
  }

  async listActiveModules(accountId: string, chainKey: ChainKey, locale: MinaLocale): Promise<PromptModuleListResponse> {
    const active = await this.activePackage(accountId)
    return this.listPackageModules(accountId, active.id, chainKey, locale, true)
  }

  /** Capture all scopes once so switching packages during a run cannot change its provenance. */
  async captureRuntimePackage(accountId: string, options: { trialListingId?: string | null | undefined } = {}): Promise<{
    source: PromptSource
    modules: (chainKey: ChainKey, locale: MinaLocale) => AgentPromptModule[]
    /** On a trial conversation: the chains the trial allows. */
    trialChains?: string[]
  }> {
    // A trial conversation runs the listing's prompts whatever package the account has active.
    const trial = options.trialListingId && this.market
      ? await this.market.resolve(accountId, { listingId: options.trialListingId, purchaseId: null, trial: true })
      : undefined
    if (options.trialListingId && !trial) throw this.marketUnavailable()
    const active = trial ? undefined : await this.activePackage(accountId)
    const market = trial ?? (active?.marketRef && this.market ? await this.market.resolve(accountId, active.marketRef) : undefined)
    // A revoked or removed licence falls back to the platform default.
    const system = !market && (!active || active.isSystem || Boolean(active.marketRef))
    const modules = system || market ? [] : await this.promptModules.listModulesForPackage({ accountId, packageId: active!.id })
    // Read once here: the lookup handed back is synchronous, and the
    // run must see one platform default for its whole length even if an
    // admin promotes another one midway.
    const overrides = system || market ? await this.platformDefaults?.agentOverrides() : undefined
    const packageId = active?.id ?? SYSTEM_PROMPT_PACKAGE_ID
    return {
      source: market ? (market.visibility === 'hidden' ? 'market_hidden' : 'market_public') : system ? 'system' : 'user',
      modules: (chainKey: ChainKey, locale: MinaLocale) => market
        // What the package does not cover runs on the platform default.
        ? marketModules(accountId, packageId, market, chainKey, locale) ?? this.defaultModulesForAccount(accountId, packageId, chainKey, locale, defaultTimestamp, overrides)
        : system
          ? this.defaultModulesForAccount(accountId, packageId, chainKey, locale, defaultTimestamp, overrides)
          : modules.filter(module => module.chainKey === chainKey && module.locale === locale),
      ...(trial?.trialChains ? { trialChains: trial.trialChains } : {}),
    }
  }

  async deactivatePackage(accountId: string, id: string) {
    await this.requireOwnPackage(accountId, id)
    await this.promptModules.deactivatePackage({ accountId, packageId: id, timestamp: nowIso() })
    return { deleted: true }
  }

  async listPackageModules(
    accountId: string,
    id: string,
    chainKey: ChainKey,
    locale: MinaLocale,
    isAdmin = false,
  ): Promise<PromptPackageModuleListResponse> {
    chainRegistry.get(chainKey)
    const item = await this.requirePackage(accountId, id, isAdmin)
    if (item.marketRef) {
      const { marketRef, ...view } = item
      const market = await this.readableMarket(accountId, marketRef, isAdmin)
      return { items: marketModules(accountId, id, market, chainKey, locale) ?? [], package: view }
    }
    const stored = await this.promptModules.listModules({ accountId, chainKey, locale, packageId: id })
    const overrides = item.isSystem ? await this.platformDefaults?.agentOverrides() : undefined
    return {
      items: item.isSystem
        ? this.defaultModulesForAccount(accountId, id, chainKey, locale, defaultTimestamp, overrides)
        : stored,
      package: item,
    }
  }

  async previewPackage(
    accountId: string,
    id: string,
    chainKey: ChainKey,
    locale: MinaLocale,
    isAdmin = false,
  ): Promise<PromptPackagePreviewResponse> {
    const { items } = await this.listPackageModules(accountId, id, chainKey, locale, isAdmin)
    return {
      chainKey,
      packageId: id,
      prompt: isAdmin ? assemblePrompt({
        locale,
        modules: items,
        prompts: chainRegistry.get(chainKey).prompts,
      }) : items.filter(item => item.isEnabled).map(item => `### ${item.name}\n${item.content}`).join('\n\n'),
    }
  }

  async replacePackageModules(
    accountId: string,
    id: string,
    chainKey: ChainKey,
    locale: MinaLocale,
    input: ReplacePromptModulesRequest,
  ): Promise<PromptPackageModuleListResponse> {
    chainRegistry.get(chainKey)
    const item = await this.requireMutablePackage(accountId, id)
    const modules = await this.promptModules.replaceModules({
      accountId,
      chainKey,
      items: input.items.map((module) => this.storedModuleInput(module)),
      locale,
      packageId: id,
      timestamp: nowIso(),
    })
    return { items: modules, package: item }
  }

  async updatePackage(
    accountId: string,
    id: string,
    input: UpdatePromptPackageRequest,
  ): Promise<PromptPackageResponse> {
    await this.requireMutablePackage(accountId, id)
    const item = await this.promptModules.updatePackage({
      accountId,
      packageId: id,
      timestamp: nowIso(),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
    })
    if (!item) {
      throw this.packageNotFound()
    }
    return { item }
  }

  private defaultModulesForAccount(
    accountId: string,
    id: string,
    chainKey: ChainKey,
    locale: MinaLocale,
    timestamp = defaultTimestamp,
    overrides?: Record<string, Record<string, Array<{ content: string; isEnabled: boolean; name: string }>>>,
  ): AgentPromptModule[] {
    // The promoted default replaces the compiled modules for a chain it
    // covers; a chain or locale it never defined keeps the compiled
    // ones, so a partial promotion cannot leave a chain with no prompt.
    const promoted = overrides?.[locale]?.[chainKey]
    const source = promoted && promoted.length > 0
      ? promoted
      : chainRegistry.get(chainKey).prompts.defaultModules(locale)
    return source.map((module, index) => AgentPromptModuleSchema.parse({
      accountId,
      chainKey,
      locale,
      content: module.content,
      createdAt: timestamp,
      id: defaultPromptModuleId(chainKey, index),
      isEnabled: module.isEnabled,
      name: module.name,
      packageId: id,
      sortOrder: index,
      updatedAt: timestamp,
    }))
  }

  private systemPackage(accountId: string, isActive = true): AgentPromptPackage {
    return { accountId, id: SYSTEM_PROMPT_PACKAGE_ID, ...defaultPackageCopy, isActive, isSystem: true,
      moduleCount: supportedLocales.reduce((count, locale) => count + chainRegistry.packChains().reduce((sum, chain) => sum + chain.prompts.defaultModules(locale).length, 0), 0),
      createdAt: defaultTimestamp, updatedAt: defaultTimestamp }
  }

  private async activePackage(accountId: string): Promise<StoredPromptPackage> {
    const active = await this.promptModules.findActivePackage(accountId)
    return active && !active.isSystem ? active : this.systemPackage(accountId)
  }

  private async exportModules(
    accountId: string,
    id: string,
    chainKey: ChainKey,
    locale: MinaLocale,
  ): Promise<PromptPackageExport['chains'][number]['locales'][MinaLocale]> {
    const stored = await this.promptModules.listModules({ accountId, chainKey, locale, packageId: id })
    const item = await this.requirePackage(accountId, id, true)
    const overrides = item.isSystem ? await this.platformDefaults?.agentOverrides() : undefined
    const modules = item.isSystem
      ? this.defaultModulesForAccount(accountId, id, chainKey, locale, defaultTimestamp, overrides)
      : stored
    return modules.map((module) => ({
      content: module.content,
      isEnabled: module.isEnabled,
      name: module.name,
    }))
  }

  private async packageSnapshot(
    accountId: string,
    id: string,
    timestamp: string,
  ): Promise<PromptModuleScopeInput[]> {
    const scopes: PromptModuleScopeInput[] = []
    // An admin forking "the system package" should get what the system
    // package is now — the promoted default when there is one, not the
    // compiled sources it was layered over.
    const overrides = id === SYSTEM_PROMPT_PACKAGE_ID
      ? await this.platformDefaults?.agentOverrides()
      : undefined
    for (const chain of chainRegistry.packChains()) {
      for (const locale of supportedLocales) {
        const stored = await this.promptModules.listModules({
          accountId,
          chainKey: chain.definition.key,
          locale,
          packageId: id,
        })
        const modules = id === SYSTEM_PROMPT_PACKAGE_ID
          ? this.defaultModulesForAccount(accountId, id, chain.definition.key, locale, timestamp, overrides)
          : stored
        scopes.push({
          chainKey: chain.definition.key,
          items: modules.map((module) => ({
            content: module.content,
            isEnabled: module.isEnabled,
            name: module.name,
          })),
          locale,
        })
      }
    }
    return scopes
  }

  private packageNotFound(): HttpError {
    return new HttpError(404, 'PROMPT_PACKAGE_NOT_FOUND', {
      fallbackMessage: 'Prompt package not found.',
      messageKey: 'api_error_prompt_package_not_found',
    })
  }

  private async requirePackage(accountId: string, id: string, isAdmin = false): Promise<StoredPromptPackage> {
    const item = id === SYSTEM_PROMPT_PACKAGE_ID ? this.systemPackage(accountId) : await this.promptModules.findPackage({ accountId, packageId: id })
    if (!item || (item.isSystem && !isAdmin)) {
      throw this.packageNotFound()
    }
    return item
  }

  private readOnly() {
    return new HttpError(403, 'SYSTEM_PROMPT_PACKAGE_READ_ONLY', { fallbackMessage: 'System prompt packages are read only. Create a personal package first.' })
  }

  private async requireMutablePackage(accountId: string, id: string) {
    const item = await this.requireOwnPackage(accountId, id)
    if (item.marketRef) throw this.shellReadOnly()
    return item
  }

  /** The account's own package, a market shell included; never the platform's. */
  private async requireOwnPackage(accountId: string, id: string) {
    const item = await this.requirePackage(accountId, id, true)
    if (item.isSystem) throw this.readOnly()
    return item
  }

  /** A shell's prompts, for reading: only a public package's, unless an administrator asks. */
  private async readableMarket(accountId: string, ref: NonNullable<StoredPromptPackage['marketRef']>, isAdmin: boolean): Promise<ResolvedStudioPackage> {
    const market = await this.market?.resolve(accountId, ref)
    if (!market) throw this.marketUnavailable()
    if (market.visibility === 'hidden' && !isAdmin) throw new HttpError(403, 'MARKET_CONTENT_HIDDEN', { fallbackMessage: 'The seller keeps these prompts private.', messageKey: 'api_error_market_content_hidden' })
    return market
  }

  private shellReadOnly() {
    return new HttpError(403, 'MARKET_SHELL_READ_ONLY', { fallbackMessage: 'Purchased packages cannot be edited. Copy it to your own package to change it.', messageKey: 'api_error_market_shell_read_only' })
  }

  private marketUnavailable() {
    return new HttpError(409, 'MARKET_LISTING_UNAVAILABLE', { fallbackMessage: 'This package is not available right now.', messageKey: 'api_error_market_listing_unavailable' })
  }

  private storedModuleInput(module: PromptModuleInput): PromptModuleInput {
    const base = {
      content: module.content,
      isEnabled: module.isEnabled,
      name: module.name,
    }
    return module.id && !isDefaultPromptModuleId(module.id)
      ? { ...base, id: module.id }
      : base
  }
}

/** A market package's modules for one chain, or undefined when it does not cover the chain in this language. */
const marketModules = (accountId: string, packageId: string, market: ResolvedStudioPackage, chainKey: ChainKey, locale: MinaLocale): AgentPromptModule[] | undefined => {
  const modules = market.locale === locale ? market.chains[chainKey] : undefined
  if (!modules?.length) return undefined
  return modules.map((module, index) => AgentPromptModuleSchema.parse({
    accountId,
    chainKey,
    locale,
    content: module.content,
    createdAt: defaultTimestamp,
    id: `market_module_${chainKey}_${index}`,
    isEnabled: module.isEnabled,
    name: module.name,
    packageId,
    sortOrder: index,
    updatedAt: defaultTimestamp,
  }))
}
